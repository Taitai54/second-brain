// `bun run stats`: the bet's signal. For the 14 local days ending today, one row per day with the
// count of each event, then the summary lines. It prints the same format with no data (zeros on a
// fresh clone, without creating a database), and it reads event names from EVENT_TYPES.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { countEventsByDay, openDb, type EventType } from "../src/server/db";
import { localDate } from "../src/server/notes";

const DAYS = 14;
const column: Record<EventType, string> = { note_captured: "captured", old_note_opened: "old_opened" };

export function renderStats(db: Database | null, today = new Date()): string {
  // Calendar steps, not 24-hour ones, so a daylight-saving change can't skip or repeat a day.
  const days = Array.from({ length: DAYS }, (_, i) =>
    localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DAYS - 1 - i))),
  );
  const counts = db ? countEventsByDay(db, days[0]!, days[DAYS - 1]!) : {};
  const per = (type: EventType) => days.map((d) => counts[d]?.[type] ?? 0);
  const captured = per("note_captured");
  const opened = per("old_note_opened");
  const total = (ns: number[]) => ns.reduce((a, b) => a + b, 0);
  const withAny = (ns: number[]) => ns.filter((n) => n > 0).length;
  return [
    `date        ${column.note_captured.padEnd(10)}${column.old_note_opened}`,
    ...days.map((d, i) => `${d}  ${String(captured[i]).padEnd(10)}${opened[i]}`),
    `${column.note_captured} total=${total(captured)} avg_per_day=${(total(captured) / DAYS).toFixed(1)} days_with_any=${withAny(captured)}/${DAYS}`,
    `${column.old_note_opened} total=${total(opened)} days_with_any=${withAny(opened)}/${DAYS}`,
  ].join("\n");
}

if (import.meta.main) {
  const path = join(process.env.DATA_DIR ?? "data", "app.db");
  const db = existsSync(path) ? openDb(path) : null;
  console.log(renderStats(db));
  db?.close();
}
