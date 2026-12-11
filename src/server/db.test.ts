import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EVENT_TYPES, indexNote, openDb, rebuildNoteIndex, recordEvent, searchNotes } from "./db";

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "db-test-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test("a database from the first schema gains note_id and local_date and keeps its rows", () => {
  const path = join(dir, "app.db");
  const old = new Database(path, { create: true });
  old.exec("CREATE TABLE events (id INTEGER PRIMARY KEY AUTOINCREMENT, type TEXT NOT NULL, at TEXT NOT NULL)");
  old.exec("INSERT INTO events (id, type, at) VALUES (7, 'opened', '2026-01-01T00:00:00.000Z')");
  old.close();

  const db = openDb(path);
  try {
    expect(db.query("SELECT id, type, at, note_id, local_date FROM events").all()).toEqual([
      { id: 7, type: "opened", at: "2026-01-01T00:00:00.000Z", note_id: null, local_date: null },
    ]);
    indexNote(db, "2026-01-01", "a line"); // and gains the search index
    expect(searchNotes(db, "line")).toEqual([{ id: "2026-01-01", line: "a line" }]);
  } finally {
    db.close();
  }
});

test("an event stores its note id and local date", () => {
  const db = openDb(join(dir, "app.db"));
  try {
    recordEvent(db, EVENT_TYPES.old_opened, { noteId: "2025-11-03", localDate: "2026-01-01" }, new Date("2026-01-02T07:30:00Z"));
    expect(db.query("SELECT type, at, note_id, local_date FROM events").all()).toEqual([
      { type: EVENT_TYPES.old_opened, at: "2026-01-02T07:30:00.000Z", note_id: "2025-11-03", local_date: "2026-01-01" },
    ]);
  } finally {
    db.close();
  }
});

const rows = (db: Database, type: string) => (db.query("SELECT COUNT(*) AS n FROM events WHERE type = ?").get(type) as { n: number }).n;

test("old_note_opened is stored once per note per day, for any writer; captures are never folded", () => {
  const db = openDb(join(dir, "app.db"));
  try {
    const opened = (noteId: string, localDate: string) => recordEvent(db, EVENT_TYPES.old_opened, { noteId, localDate });
    opened("2025-11-03", "2026-01-01");
    opened("2025-11-03", "2026-01-01");
    expect(rows(db, EVENT_TYPES.old_opened)).toBe(1);
    opened("2025-11-03", "2026-01-02"); // another day
    opened("2025-11-04", "2026-01-02"); // another note
    expect(rows(db, EVENT_TYPES.old_opened)).toBe(3);
    recordEvent(db, EVENT_TYPES.captured, { noteId: "2026-01-01", localDate: "2026-01-01" });
    recordEvent(db, EVENT_TYPES.captured, { noteId: "2026-01-01", localDate: "2026-01-01" });
    expect(rows(db, EVENT_TYPES.captured)).toBe(2);
  } finally {
    db.close();
  }
});

test("search finds text inside words, ignoring case, and shows each note's first matching line", () => {
  const db = openDb(":memory:");
  try {
    rebuildNoteIndex(db, [
      { id: "2026-01-01", content: "# 2026-01-01\n\n- 09:00 nothing here\n- 10:00 Transformers are neat\n- 11:00 more transformers\n" },
      { id: "2026-01-02", content: "# 2026-01-02\n\n- 09:00 a reTRANSFORMed idea\n" },
      { id: "Ideas", content: "unrelated\n" },
    ]);
    expect(searchNotes(db, "  transform ")).toEqual([
      { id: "2026-01-02", line: "- 09:00 a reTRANSFORMed idea" },
      { id: "2026-01-01", line: "- 10:00 Transformers are neat" },
    ]);
    expect(searchNotes(db, "")).toEqual([]);
    expect(searchNotes(db, "   ")).toEqual([]);
  } finally {
    db.close();
  }
});

test("%, _ and \\ in a query match only themselves", () => {
  const db = openDb(":memory:");
  try {
    rebuildNoteIndex(db, [
      { id: "a", content: "50% done" },
      { id: "b", content: "snake_case" },
      { id: "c", content: "C:\\path" },
      { id: "d", content: "plain words" },
    ]);
    expect(searchNotes(db, "%").map((r) => r.id)).toEqual(["a"]);
    expect(searchNotes(db, "_").map((r) => r.id)).toEqual(["b"]);
    expect(searchNotes(db, "\\").map((r) => r.id)).toEqual(["c"]);
  } finally {
    db.close();
  }
});

test("indexing a note replaces its lines, drops a CRLF's \\r, and a rebuild leaves events alone", () => {
  const db = openDb(":memory:");
  try {
    indexNote(db, "n", "old words\n");
    indexNote(db, "n", "new words\r\n\r\nmore\r\n");
    expect(db.query("SELECT line_no, text FROM note_lines WHERE note_id = 'n' ORDER BY line_no").all()).toEqual([
      { line_no: 0, text: "new words" },
      { line_no: 2, text: "more" },
    ]);
    recordEvent(db, EVENT_TYPES.captured, { noteId: "n", localDate: "2026-01-01" });
    rebuildNoteIndex(db, []);
    expect(searchNotes(db, "words")).toEqual([]);
    expect(rows(db, EVENT_TYPES.captured)).toBe(1);
  } finally {
    db.close();
  }
});
