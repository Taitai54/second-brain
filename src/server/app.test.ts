import { afterEach, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
  writeFileSync(join(dir, "notes"), ""); // a file where the notes folder should be: the write fails
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    const res = await capture(createApp(db, dir), "lost?");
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
