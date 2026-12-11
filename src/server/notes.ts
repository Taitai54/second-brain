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

const RESERVED_WINDOWS = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

// Maps a human [[Title]] into a file-safe note id across Windows, macOS, and Linux.
// Invalid filename characters become `-`; returns null if nothing usable remains.
export function sanitizeNoteTitle(raw: string): string | null {
  const trimmed = raw.replace(/[\r\n]+/g, " ").trim();
  if (trimmed === "") return null;
  const cleaned = trimmed
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "-")
    .replace(/\.+$/g, "")
    .trim();
  if (cleaned === "" || cleaned === "." || cleaned === "..") return null;
  if (RESERVED_WINDOWS.test(cleaned)) return `${cleaned}-note`;
  return cleaned;
}

// Unique sanitized note ids linked via [[Title]] in markdown text.
export function extractWikiLinks(content: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const re = /\[\[([^\[\]\r\n]+)\]\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(content)) !== null) {
    const target = sanitizeNoteTitle(m[1]!);
    if (target !== null && !seen.has(target)) {
      seen.add(target);
      out.push(target);
    }
  }
  return out;
}

// Opens a titled note by [[Title]], creating `<id>.md` with `# <title>\n\n` if it doesn't exist yet.
// Uses create-only `wx`, so an existing note is never overwritten.
export function openOrCreateTitledNote(dataDir: string, rawTitle: string): { note: Note; created: boolean } | null {
  const id = sanitizeNoteTitle(rawTitle);
  if (id === null) return null;
  const headingTitle = rawTitle.replace(/[\r\n]+/g, " ").trim();
  const dir = join(dataDir, "notes");
  mkdirSync(dir, { recursive: true });
  const existing = readNote(dataDir, id);
  if (existing !== null) return { note: existing, created: false };
  const path = join(dir, `${id}.md`);
  let created = false;
  try {
    writeFileSync(path, `# ${headingTitle}\n\n`, { flag: "wx" });
    created = true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
  }
  return { note: { id, content: readFileSync(path, "utf8") }, created };
}

// Appends `- HH:MM <text>` to an existing listed note. Refuses unknown/unsafe ids.
export function appendToNote(dataDir: string, id: string, raw: unknown, at = new Date()): Note | null {
  const text = normalizeCapture(raw);
  if (text === null) return null;
  if (!listNoteIds(dataDir).includes(id)) return null;
  const path = join(dataDir, "notes", `${id}.md`);
  appendFileSync(path, `- ${localTime(at)} ${text}\n`);
  return { id, content: readFileSync(path, "utf8") };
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

export type ResurfaceCandidate = {
  id: string;
  created: string;
  preview: string;
  source?: "local" | "notion";
  url?: string;
};

// First meaningful line of a note for resurfaced cards (skips the top `# Title` heading when body exists).
export function notePreview(content: string): string {
  const lines = content
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l !== "");
  const body = lines.find((l) => !l.startsWith("# "));
  return body ?? lines[0] ?? "";
}

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function seededShuffle<T>(items: readonly T[], seedText: string): T[] {
  const arr = [...items];
  let state = hashSeed(seedText) || 1;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [arr[i], arr[j]] = [arr[j]!, arr[i]!];
  }
  return arr;
}

function calendarDayNumber(date: string): number {
  const [y, m, d] = date.split("-").map(Number) as [number, number, number];
  return Math.floor(Date.UTC(y, m - 1, d) / 86_400_000);
}

function sameIdSet(a: readonly { id: string }[], b: readonly { id: string }[]): boolean {
  if (a.length !== b.length) return false;
  const ids = new Set(a.map((x) => x.id));
  return b.every((x) => ids.has(x.id));
}

// Deterministic daily resurfacing: picks up to `count` old notes seeded by `today` (YYYY-MM-DD).
// Stable all day across restarts, and guaranteed to change on consecutive days when >= 2*count old notes exist.
export function pickResurfaced<T extends { id: string }>(candidates: readonly T[], today: string, count = 3): T[] {
  const sorted = [...candidates].sort((a, b) => a.id.localeCompare(b.id));
  if (sorted.length <= count) return sorted;
  if (sorted.length < count * 2) return seededShuffle(sorted, `resurface:${today}`).slice(0, count);

  const dayNum = calendarDayNumber(today);
  const pair = Math.floor(dayNum / 2);
  const perm = seededShuffle(sorted, `resurface-pair:${pair}`);
  if (dayNum % 2 === 1) {
    // Disjoint second window of the same pair's permutation -> guaranteed different from yesterday (even day).
    return perm.slice(count, count * 2);
  }
  const pick = perm.slice(0, count);
  // Guard the rare case where a new pair's first window matches the previous pair's second window.
  const prevPerm = seededShuffle(sorted, `resurface-pair:${pair - 1}`);
  const prevPick = prevPerm.slice(count, count * 2);
  return sameIdSet(pick, prevPick) ? perm.slice(1, count + 1) : pick;
}
