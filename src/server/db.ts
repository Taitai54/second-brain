import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

// Every event the app records, named once. The server writes them and `bun run stats` reads them,
// so both import this list instead of typing the strings. Each key is the name `bun run stats` shows;
// each value is the name stored in the events table. Every event names a note and the local date:
// - note_captured: a capture was saved into the note (a daily note's id is its date).
// - old_note_opened: the note was opened as an old note on that local date, at most once per note
//   per day (its writer, from Phase 2, keeps that rule).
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
  return db;
}

export function recordEvent(
  db: Database,
  type: EventType,
  ref: { noteId: string; localDate: string },
  at = new Date(),
): void {
  db.query("INSERT INTO events (type, at, note_id, local_date) VALUES (?, ?, ?, ?)").run(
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
