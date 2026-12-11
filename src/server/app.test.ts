import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { createApp } from "./app";
import { EVENT_TYPES, countEvents, openDb } from "./db";

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "app-test-"));
  db = openDb(join(dir, "app.db"));
});

afterEach(() => {
  db.close(); // close before deleting: Windows refuses to delete an open file
  rmSync(dir, { recursive: true, force: true });
});

test("health answers ok", async () => {
  const res = await createApp(db, dir).request("/health");
  expect(res.status).toBe(200);
  expect(await res.text()).toBe("ok");
});

const capture = (app: ReturnType<typeof createApp>, text: unknown) =>
  app.request("/api/captures", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text }) });

test("a saved capture records one note_captured event for its note and day; an empty one records nothing", async () => {
  setSystemTime(new Date(2026, 0, 1, 12, 0));
  try {
    const app = createApp(db, dir);
    await capture(app, "   ");
    expect(countEvents(db)[EVENT_TYPES.captured]).toBe(0);
    await capture(app, "a thought");
    expect(db.query("SELECT type, note_id, local_date FROM events").all()).toEqual([
      { type: EVENT_TYPES.captured, note_id: "2026-01-01", local_date: "2026-01-01" },
    ]);
    // Typed on purpose: these are the stored names, and renaming one would orphan rows already on disk.
    expect(await (await app.request("/api/events/count")).json()).toEqual({ note_captured: 1, old_note_opened: 0 });
  } finally {
    setSystemTime();
  }
});

test("a capture that can't be written answers an error with a readable JSON message", async () => {
  const app = createApp(db, dir);
  writeFileSync(join(dir, "notes"), ""); // a file where the notes folder should be: the write fails
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const res = await capture(app, "lost?");
    expect(res.ok).toBe(false);
    const { error } = (await res.json()) as { error: unknown };
    expect(typeof error === "string" && error.length > 0).toBe(true);
    expect(countEvents(db)[EVENT_TYPES.captured]).toBe(0);
  } finally {
    logged.mockRestore();
  }
});

test("a capture still succeeds when its event can't be recorded, and the failure is logged", async () => {
  setSystemTime(new Date(2026, 0, 1, 12, 0));
  db.exec("DROP TABLE events"); // the event write fails after the note is saved
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const res = await capture(createApp(db, dir), "kept anyway");
    expect(res.status).toBe(201);
    expect(readFileSync(join(dir, "notes", "2026-01-01.md"), "utf8")).toContain("kept anyway");
    expect(logged).toHaveBeenCalled();
  } finally {
    logged.mockRestore();
    setSystemTime();
  }
});

test("a capture is saved to today's note in the data dir and shown back", async () => {
  setSystemTime(new Date(2026, 0, 1, 12, 0)); // local noon: no midnight between the requests
  try {
    const app = createApp(db, dir);
    const res = await app.request("/api/captures", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "first thought" }),
    });
    expect(res.status).toBe(201);
    const note = (await res.json()) as { date: string; content: string };
    expect(note.date).toBe("2026-01-01");
    expect(note.content).toContain("first thought");
    expect(await (await app.request("/api/today")).json()).toEqual(note);
    expect(readFileSync(join(dir, "notes", "2026-01-01.md"), "utf8")).toBe(note.content);
  } finally {
    setSystemTime();
  }
});

test("an empty or malformed capture is refused with an error", async () => {
  const app = createApp(db, dir);
  for (const body of [JSON.stringify({ text: "  " }), "{}", JSON.stringify({ text: 5 }), "not json"]) {
    const res = await app.request("/api/captures", { method: "POST", headers: { "content-type": "application/json" }, body });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: string }).error).toBeTruthy();
  }
});

test("stats prints 14 zero rows and zero totals with no database, and creates none", () => {
  const empty = mkdtempSync(join(tmpdir(), "stats-test-"));
  try {
    const p = Bun.spawnSync(["bun", "run", "--silent", "stats"], { env: { ...process.env, DATA_DIR: empty }, stdout: "pipe" });
    expect(p.exitCode).toBe(0);
    const lines = p.stdout.toString().trim().split(/\r?\n/);
    expect(lines).toHaveLength(17);
    expect(lines[0]).toBe("date        captured  old_opened");
    for (const row of lines.slice(1, 15)) expect(row).toMatch(/^\d{4}-\d{2}-\d{2}  0         0$/);
    expect(lines[15]).toBe("captured total=0 avg_per_day=0.0 days_with_any=0/14");
    expect(lines[16]).toBe("old_opened total=0 days_with_any=0/14");
    expect(existsSync(join(empty, "app.db"))).toBe(false);
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

const writeNote = (id: string, content: string) => {
  mkdirSync(join(dir, "notes"), { recursive: true });
  writeFileSync(join(dir, "notes", `${id}.md`), content);
};
const search = async (app: ReturnType<typeof createApp>, q: string) =>
  (await app.request(`/api/search?q=${encodeURIComponent(q)}`)).json();
const oldOpened = () => countEvents(db)[EVENT_TYPES.old_opened];

test("search answers only the notes that contain the word, each with its matching line", async () => {
  writeNote("2026-01-01", "# 2026-01-01\n\n- 09:00 read about embeddings\n");
  writeNote("2026-01-02", "# 2026-01-02\n\n- 09:00 nothing to see\n");
  writeNote("Ideas", "Embeddings again\n");
  const app = createApp(db, dir);
  expect(await search(app, "embedding")).toEqual([
    { id: "Ideas", line: "Embeddings again" },
    { id: "2026-01-01", line: "- 09:00 read about embeddings" },
  ]);
});

test("a capture is found by search straight away", async () => {
  setSystemTime(new Date(2026, 0, 1, 12, 0));
  try {
    const app = createApp(db, dir);
    await capture(app, "a quokka thought");
    expect(await search(app, "quokka")).toEqual([{ id: "2026-01-01", line: "- 12:00 a quokka thought" }]);
  } finally {
    setSystemTime();
  }
});

test(
  "with 1,000 notes, a search answers only the notes containing the word within half a second",
  async () => {
    const expected: string[] = [];
    for (let i = 0; i < 1000; i++) {
      const id = `note-${String(i).padStart(4, "0")}`;
      const lines = Array.from({ length: 20 }, (_, j) => `- 09:${String(j).padStart(2, "0")} filler line ${i} ${j}`);
      if (i % 37 === 0) {
        lines[5] = `- 09:05 the needle is here ${i}`;
        expected.push(id);
      }
      writeNote(id, `# ${id}\n\n${lines.join("\n")}\n`);
    }
    const app = createApp(db, dir);
    const started = performance.now();
    const res = await app.request("/api/search?q=needle");
    const found = (await res.json()) as { id: string; line: string }[];
    expect(performance.now() - started).toBeLessThan(500);
    expect(found.map((r) => r.id)).toEqual(expected.reverse());
    expect(found[0]!.line).toBe("- 09:05 the needle is here 999");
  },
  60_000,
);

test("a note opens by its id; a missing id or a path is refused with a readable error", async () => {
  writeNote("2026-01-01", "# 2026-01-01\n\n- 09:00 hi\n");
  const app = createApp(db, dir);
  const res = await app.request("/api/notes/2026-01-01");
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ id: "2026-01-01", content: "# 2026-01-01\n\n- 09:00 hi\n" });
  for (const path of ["/api/notes/2026-01-09", "/api/notes/..%2Fapp.db", "/api/notes/..%5Capp"]) {
    const refused = await app.request(path);
    expect(refused.ok).toBe(false);
    expect(((await refused.json()) as { error: string }).error).toBeTruthy();
  }
});

test("opening a note older than 7 days counts it on that day; newer, undated and today's notes don't count", async () => {
  setSystemTime(new Date(2026, 0, 10, 12, 0));
  try {
    for (const id of ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-10", "Ideas"]) writeNote(id, `# ${id}\n`);
    const app = createApp(db, dir);
    await app.request("/api/notes/2026-01-01");
    expect(db.query("SELECT note_id, local_date FROM events WHERE type = ?").all(EVENT_TYPES.old_opened)).toEqual([
      { note_id: "2026-01-01", local_date: "2026-01-10" },
    ]);
    await app.request("/api/notes/2026-01-02"); // 8 days: old
    expect(oldOpened()).toBe(2);
    for (const path of ["/api/notes/2026-01-03", "/api/notes/Ideas", "/api/notes/2026-01-10", "/api/today", "/api/search?q=2026"]) {
      expect((await app.request(path)).status).toBe(200);
    }
    expect(oldOpened()).toBe(2);
  } finally {
    setSystemTime();
  }
});

test("an old note opened either side of local midnight counts once on each local day", async () => {
  const savedTz = process.env.TZ;
  process.env.TZ = "America/Los_Angeles"; // where both opens below fall on the same UTC day
  try {
    writeNote("2026-01-01", "# 2026-01-01\n");
    const app = createApp(db, dir);
    setSystemTime(new Date(2026, 0, 10, 23, 30));
    await app.request("/api/notes/2026-01-01");
    setSystemTime(new Date(2026, 0, 11, 0, 30));
    await app.request("/api/notes/2026-01-01");
    expect(db.query("SELECT local_date FROM events WHERE type = ? ORDER BY id").all(EVENT_TYPES.old_opened)).toEqual([
      { local_date: "2026-01-10" },
      { local_date: "2026-01-11" },
    ]);
  } finally {
    setSystemTime();
    if (savedTz === undefined) delete process.env.TZ;
    else process.env.TZ = savedTz;
  }
});

test("an old note still opens when its event can't be recorded, and the failure is logged", async () => {
  setSystemTime(new Date(2026, 0, 10, 12, 0));
  writeNote("2026-01-01", "# 2026-01-01\n");
  const app = createApp(db, dir);
  db.exec("DROP TABLE events");
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const res = await app.request("/api/notes/2026-01-01");
    expect(res.status).toBe(200);
    expect(logged).toHaveBeenCalled();
  } finally {
    logged.mockRestore();
    setSystemTime();
  }
});

test("a capture still succeeds when the search index can't be updated, and the failure is logged", async () => {
  setSystemTime(new Date(2026, 0, 1, 12, 0));
  const app = createApp(db, dir);
  db.exec("DROP TABLE note_lines");
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const res = await capture(app, "kept anyway");
    expect(res.status).toBe(201);
    expect(readFileSync(join(dir, "notes", "2026-01-01.md"), "utf8")).toContain("kept anyway");
    expect(countEvents(db)[EVENT_TYPES.captured]).toBe(1);
    expect(logged).toHaveBeenCalled();
  } finally {
    logged.mockRestore();
    setSystemTime();
  }
});

test("resurface returns 3 old notes seeded by local date, stable across restarts and changing next day with 6+ old notes", async () => {
  for (let d = 1; d <= 6; d++) {
    const id = `2026-01-0${d}`;
    writeNote(id, `# ${id}\n\n- 09:00 old note ${d}\n`);
  }
  writeNote("2026-02-09", "# 2026-02-09\n\n- 09:00 too recent\n");

  setSystemTime(new Date(2026, 1, 10, 12, 0));
  try {
    const app1 = createApp(db, dir);
    const r1 = (await (await app1.request("/api/resurface")).json()) as { date: string; totalOld: number; notes: { id: string }[] };
    expect(r1.date).toBe("2026-02-10");
    expect(r1.totalOld).toBe(6);
    expect(r1.notes).toHaveLength(3);
    expect(r1.notes.every((n) => n.id !== "2026-02-09")).toBe(true);

    const app2 = createApp(db, dir);
    const r2 = (await (await app2.request("/api/resurface")).json()) as { notes: { id: string }[] };
    expect(r2.notes.map((n) => n.id)).toEqual(r1.notes.map((n) => n.id));

    setSystemTime(new Date(2026, 1, 11, 12, 0));
    const r3 = (await (await app2.request("/api/resurface")).json()) as { notes: { id: string }[] };
    expect(r3.notes).toHaveLength(3);
    expect(r3.notes.map((n) => n.id).sort()).not.toEqual(r1.notes.map((n) => n.id).sort());
  } finally {
    setSystemTime();
  }
});

test("following a [[Title]] link creates an empty note, records backlinks, tracks created date, and supports capturing into an open note", async () => {
  setSystemTime(new Date(2026, 0, 1, 10, 0));
  try {
    const app = createApp(db, dir);
    expect((await capture(app, "Read about [[RAG Systems]]")).status).toBe(201);

    const linkRes = await app.request("/api/notes/link", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "RAG Systems" }),
    });
    expect(linkRes.status).toBe(201);
    const linked = (await linkRes.json()) as { id: string; content: string; created: boolean; backlinks: string[] };
    expect(linked.id).toBe("RAG Systems");
    expect(linked.created).toBe(true);
    expect(linked.content).toBe("# RAG Systems\n\n");
    expect(linked.backlinks).toEqual(["2026-01-01"]);

    // Capture directly into the open titled note
    const capInto = await app.request("/api/captures", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hybrid search beats vector alone", noteId: "RAG Systems" }),
    });
    expect(capInto.status).toBe(201);
    expect(((await capInto.json()) as { content: string }).content).toContain("hybrid search beats vector alone");
    expect(countEvents(db)[EVENT_TYPES.captured]).toBe(2);

    // 10 days later, opening that titled note counts as old_opened
    setSystemTime(new Date(2026, 0, 11, 10, 0));
    expect((await app.request("/api/notes/RAG%20Systems")).status).toBe(200);
    expect(oldOpened()).toBe(1);
  } finally {
    setSystemTime();
  }
});
