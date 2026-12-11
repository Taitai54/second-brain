import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { createApp } from "./app";
import { openDb, recordEvent } from "./db";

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

test("events are counted by type, with zeros for types not seen", async () => {
  expect(await (await createApp(db, dir).request("/api/events/count")).json()).toEqual({ opened: 0 });
  recordEvent(db, "opened");
  recordEvent(db, "opened");
  expect(await (await createApp(db, dir).request("/api/events/count")).json()).toEqual({ opened: 2 });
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

test("stats prints the same format with no database at all", () => {
  const empty = mkdtempSync(join(tmpdir(), "stats-test-"));
  try {
    const p = Bun.spawnSync(["bun", "scripts/stats.ts"], { env: { ...process.env, DATA_DIR: empty }, stdout: "pipe" });
    expect(p.stdout.toString().trim()).toBe("opened 0");
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
