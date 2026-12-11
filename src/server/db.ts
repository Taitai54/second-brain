import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Every event the app records, named once. The server writes them and `bun run stats` reads them,
// so both import this list instead of typing the strings. Each key is the name `bun run stats` shows;
// each value is the name stored in the events table. Every event names a note and the local date:
// - note_captured: a capture was saved into the note (a daily note's id is its date).
// - old_note_opened: the note was opened as an old note on that local date, at most once per note
//   per day (the schema keeps that rule: see openDb).
export const EVENT_TYPES = { captured: "note_captured", old_opened: "old_note_opened" } as const;
export type EventType = (typeof EVENT_TYPES)[keyof typeof EVENT_TYPES];
const ALL_EVENT_TYPES: readonly string[] = Object.values(EVENT_TYPES);

// One SQLite file holds the app's data. Tables are created here, and schema changes
// are additive: add a table or a column, never drop or rename one.
export function openDb(path: string): Database {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path, { create: true });
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(`CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,
    at TEXT NOT NULL
  );`);
  // Added after the first schema: a file made before them gains them here, keeping its rows.
  const columns = (db.query("PRAGMA table_info(events)").all() as { name: string }[]).map((c) => c.name);
  for (const column of ["note_id", "local_date"]) {
    if (!columns.includes(column)) db.exec(`ALTER TABLE events ADD COLUMN ${column} TEXT`);
  }
  // At most one old_note_opened per note per local day, for every writer; recordEvent ignores a repeat.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS events_old_opened_once ON events(note_id, local_date)
    WHERE type = '${EVENT_TYPES.old_opened}';`);
  // The search index: one row per non-blank line of each note. Derived from the markdown files and
  // rebuilt from them on each start, so it is never the source of truth.
  db.exec(`CREATE TABLE IF NOT EXISTS note_lines (
    note_id TEXT NOT NULL,
    line_no INTEGER NOT NULL,
    text TEXT NOT NULL
  );`);
  db.exec("CREATE INDEX IF NOT EXISTS note_lines_note ON note_lines(note_id);");
  // First-created local date for titled notes (daily notes derive theirs from their filename).
  db.exec(`CREATE TABLE IF NOT EXISTS note_meta (
    note_id TEXT PRIMARY KEY,
    created_date TEXT NOT NULL
  );`);
  // Derived [[link]] graph rebuilt from markdown files on start and updated on writes.
  db.exec(`CREATE TABLE IF NOT EXISTS note_links (
    from_id TEXT NOT NULL,
    to_id TEXT NOT NULL,
    PRIMARY KEY (from_id, to_id)
  );`);
  db.exec("CREATE INDEX IF NOT EXISTS note_links_to ON note_links(to_id);");
  return db;
}

export function recordEvent(
  db: Database,
  type: EventType,
  ref: { noteId: string; localDate: string },
  at = new Date(),
): void {
  db.query("INSERT OR IGNORE INTO events (type, at, note_id, local_date) VALUES (?, ?, ?, ?)").run(
    type,
    at.toISOString(),
    ref.noteId,
    ref.localDate,
  );
}

const zeros = () => Object.fromEntries(ALL_EVENT_TYPES.map((t) => [t, 0])) as Record<EventType, number>;
const isEventType = (type: string): type is EventType => ALL_EVENT_TYPES.includes(type);

/** How many events of each type were recorded. Types with none still appear, with 0. */
export function countEvents(db: Database): Record<EventType, number> {
  const counts = zeros();
  const rows = db.query("SELECT type, COUNT(*) AS n FROM events GROUP BY type").all() as { type: string; n: number }[];
  for (const row of rows) if (isEventType(row.type)) counts[row.type] = row.n;
  return counts;
}

/** Events of each type per local date (YYYY-MM-DD) from `from` to `to`, inclusive. Dates with none are absent. */
export function countEventsByDay(db: Database, from: string, to: string): Record<string, Record<EventType, number>> {
  const byDay: Record<string, Record<EventType, number>> = {};
  const rows = db
    .query("SELECT local_date AS day, type, COUNT(*) AS n FROM events WHERE local_date BETWEEN ? AND ? GROUP BY local_date, type")
    .all(from, to) as { day: string; type: string; n: number }[];
  for (const row of rows) if (isEventType(row.type)) (byDay[row.day] ??= zeros())[row.type] = row.n;
  return byDay;
}

// Replaces a note's lines in the search index with those of `content`.
export function indexNote(db: Database, id: string, content: string): void {
  const insert = db.query("INSERT INTO note_lines (note_id, line_no, text) VALUES (?, ?, ?)");
  db.transaction(() => {
    db.query("DELETE FROM note_lines WHERE note_id = ?").run(id);
    content.split("\n").forEach((raw, lineNo) => {
      const text = raw.replace(/\r$/, "");
      if (text.trim() !== "") insert.run(id, lineNo, text);
    });
  })();
}

// Rebuilds the whole search index from these notes. Events are untouched.
export function rebuildNoteIndex(db: Database, notes: { id: string; content: string }[]): void {
  db.transaction(() => {
    db.exec("DELETE FROM note_lines");
    for (const note of notes) indexNote(db, note.id, note.content);
  })();
}

// The one rule for what matches: every note with a line containing the query (ASCII case-insensitive),
// newest id first, each with its first matching line.
export function searchNotes(db: Database, query: string): { id: string; line: string }[] {
  const q = query.trim();
  if (q === "") return [];
  const pattern = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  // SQLite takes a bare column from the row that MIN picks, so `line` is the first matching line.
  return db
    .query(
      "SELECT note_id AS id, text AS line, MIN(line_no) AS first FROM note_lines WHERE text LIKE ? ESCAPE '\\' GROUP BY note_id ORDER BY note_id DESC",
    )
    .all(pattern)
    .map((r) => {
      const { id, line } = r as { id: string; line: string };
      return { id, line };
    });
}

export function recordNoteCreated(db: Database, noteId: string, createdDate: string): void {
  db.query("INSERT OR IGNORE INTO note_meta (note_id, created_date) VALUES (?, ?)").run(noteId, createdDate);
}

export function getNoteCreatedDate(db: Database, noteId: string): string | null {
  const row = db.query("SELECT created_date FROM note_meta WHERE note_id = ?").get(noteId) as { created_date: string } | null;
  return row?.created_date ?? null;
}

export function indexNoteLinks(db: Database, fromId: string, targets: readonly string[]): void {
  const insert = db.query("INSERT OR IGNORE INTO note_links (from_id, to_id) VALUES (?, ?)");
  db.transaction(() => {
    db.query("DELETE FROM note_links WHERE from_id = ?").run(fromId);
    for (const toId of targets) {
      if (toId !== fromId) insert.run(fromId, toId);
    }
  })();
}

export function rebuildNoteLinks(db: Database, entries: readonly { id: string; links: readonly string[] }[]): void {
  db.transaction(() => {
    db.exec("DELETE FROM note_links");
    for (const entry of entries) indexNoteLinks(db, entry.id, entry.links);
  })();
}

export function getBacklinks(db: Database, noteId: string): string[] {
  return (
    db.query("SELECT from_id FROM note_links WHERE to_id = ? ORDER BY from_id DESC").all(noteId) as { from_id: string }[]
  ).map((r) => r.from_id);
}
