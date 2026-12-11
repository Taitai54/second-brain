import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, recordEvent } from "./db";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "db-test-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a database from the first schema gains note_id and local_date and keeps its rows", () => {
  const path = join(dir, "app.db");
  const old = new Database(path, { create: true });
  old.exec("CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, at TEXT NOT NULL)");
  old.exec("INSERT INTO events (type, at) VALUES ('opened', '2026-01-01T00:00:00.000Z')");
  old.close();

  const db = openDb(path);
  try {
    expect(db.query("SELECT type, at, note_id, local_date FROM events").all()).toEqual([
      { type: "opened", at: "2026-01-01T00:00:00.000Z", note_id: null, local_date: null },
    ]);
  } finally {
    db.close();
  }
});

test("an event stores its note id and local date", () => {
  const db = openDb(join(dir, "app.db"));
  try {
    recordEvent(db, "note_captured", { noteId: "2026-01-01", localDate: "2026-01-01" }, new Date("2026-01-02T07:30:00Z"));
    expect(db.query("SELECT type, at, note_id, local_date FROM events").all()).toEqual([
      { type: "note_captured", at: "2026-01-02T07:30:00.000Z", note_id: "2026-01-01", local_date: "2026-01-01" },
    ]);
  } finally {
    db.close();
  }
});
