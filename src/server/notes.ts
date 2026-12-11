import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The only code that touches <dataDir>/notes/. It only creates files and appends to them;
// it never rewrites or deletes a note. File names come from the local date, never from input.

export type DailyNote = { date: string; content: string };

const pad = (n: number) => String(n).padStart(2, "0");

// The local calendar date, YYYY-MM-DD. Never toISOString: that is UTC.
export function localDate(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

// The local time, HH:MM.
export function localTime(d: Date): string {
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// The one rule for what a capture is: a string, folded onto one line, not empty.
export function normalizeCapture(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const text = raw.replace(/[\r\n]+/g, " ").trim();
  return text === "" ? null : text;
}

function dailyNotePath(dataDir: string, date: string): string {
  return join(dataDir, "notes", `${date}.md`);
}

export function readDailyNote(dataDir: string, at = new Date()): DailyNote {
  const date = localDate(at);
  const path = dailyNotePath(dataDir, date);
  return { date, content: existsSync(path) ? readFileSync(path, "utf8") : "" };
}

// Appends `- HH:MM <text>` to the day's note, creating it with its header first.
// Returns null, touching nothing, when the capture is empty.
export function appendCapture(dataDir: string, raw: unknown, at = new Date()): DailyNote | null {
  const text = normalizeCapture(raw);
  if (text === null) return null;
  const date = localDate(at);
  const path = dailyNotePath(dataDir, date);
  mkdirSync(join(dataDir, "notes"), { recursive: true });
  try {
    writeFileSync(path, `# ${date}\n\n`, { flag: "wx" }); // create only; never overwrite
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  appendFileSync(path, `- ${localTime(at)} ${text}\n`);
  return readDailyNote(dataDir, at);
}
