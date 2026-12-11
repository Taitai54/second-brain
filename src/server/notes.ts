import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The only code that touches <dataDir>/notes/. It only creates files and appends to them;
// it never rewrites or deletes a note. A file name it writes comes from the local date, and a file
// it reads by id must be one it listed itself, so a path is never built from browser input.

export type DailyNote = { date: string; content: string };
export type Note = { id: string; content: string };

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

// Every note's id: the name of each .md file directly in notes/, without `.md`. None when there is no folder.
export function listNoteIds(dataDir: string): string[] {
  const dir = join(dataDir, "notes");
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".md"))
    .map((e) => e.name.slice(0, -".md".length));
}

// Every note with its text. A file that can't be read throws: the caller decides how loud that is.
export function listNotes(dataDir: string): Note[] {
  return listNoteIds(dataDir).map((id) => ({ id, content: readFileSync(join(dataDir, "notes", `${id}.md`), "utf8") }));
}

// The note with exactly this id, or null when no listed note has it. Matching the listing exactly
// refuses `..`, separators, drive letters, case variants and Windows aliases such as a trailing dot.
export function readNote(dataDir: string, id: string): Note | null {
  if (!listNoteIds(dataDir).includes(id)) return null;
  return { id, content: readFileSync(join(dataDir, "notes", `${id}.md`), "utf8") };
}

// A note's created date, YYYY-MM-DD: a daily note's is the real date in its name. Any other note has
// none (so it is never old) until Phase 4 records titled notes' created dates in SQLite and extends this.
export function noteCreatedDate(id: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(id);
  if (!m) return null;
  return localDate(new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))) === id ? id : null;
}

// "Old": created more than 7 calendar days before `today` (both YYYY-MM-DD). Calendar steps, not
// 24-hour ones, so a daylight-saving change can't move the line.
export function isOld(created: string, today: string): boolean {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return created < localDate(new Date(y, m - 1, d - 7));
}
