// `bun run stats`: the bet's signal. For the 14 local days ending today, one row per day with the
// count of each event, then one summary line per event. It prints the same format with no data
// (zeros on a fresh clone, without creating a database), and it reads event names from EVENT_TYPES.
import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { EVENT_TYPES, countEventsByDay, openDb } from "../src/server/db";
import { localDate } from "../src/server/notes";

const DAYS = 14;
const columns = Object.entries(EVENT_TYPES);

export function renderStats(db: Database | null, today = new Date()): string {
  // Calendar steps, not 24-hour ones, so a daylight-saving change can't skip or repeat a day.
  const days = Array.from({ length: DAYS }, (_, i) =>
    localDate(new Date(today.getFullYear(), today.getMonth(), today.getDate() - (DAYS - 1 - i))),
  );
  const counts = db ? countEventsByDay(db, days[0]!, days[DAYS - 1]!) : {};
  const perDay = columns.map(([, type]) => days.map((d) => counts[d]?.[type] ?? 0));
  const cell = (s: string | number, i: number) => (i < columns.length - 1 ? String(s).padEnd(8) : String(s));
  return [
    ["date      ", ...columns.map(([label], i) => cell(label, i))].join("  "),
    ...days.map((d, row) => [d, ...perDay.map((ns, i) => cell(ns[row]!, i))].join("  ")),
    ...columns.map(([label, type], i) => {
      const total = perDay[i]!.reduce((a, b) => a + b, 0);
      // The bet's threshold is a daily average of captures; for old notes it is days with any.
      const avg = type === EVENT_TYPES.captured ? ` avg_per_day=${(total / DAYS).toFixed(1)}` : "";
      return `${label} total=${total}${avg} days_with_any=${perDay[i]!.filter((n) => n > 0).length}/${DAYS}`;
    }),
  ].join("\n");
}

if (import.meta.main) {
  const path = join(process.env.DATA_DIR ?? "data", "app.db");
  const db = existsSync(path) ? openDb(path) : null;
  console.log(renderStats(db));
  db?.close();
}
