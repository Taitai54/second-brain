import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendCapture,
  appendToNote,
  extractWikiLinks,
  isOld,
  listNoteIds,
  noteCreatedDate,
  notePreview,
  openOrCreateTitledNote,
  pickResurfaced,
  readDailyNote,
  readNote,
  sanitizeNoteTitle,
} from "./notes";

// A zone where 23:30 local on Jan 1 is already Jan 2 in UTC, so a UTC date would fail these tests.
let savedTz: string | undefined;
beforeAll(() => {
  savedTz = process.env.TZ;
  process.env.TZ = "America/New_York";
});
afterAll(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

const at = () => new Date(2026, 0, 1, 23, 30);
const file = (date: string) => join(dir, "notes", `${date}.md`);

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "notes-test-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("the first capture creates the local day's note with its header and one line", () => {
  const note = appendCapture(dir, "hello", at());
  expect(note).toEqual({ date: "2026-01-01", content: "# 2026-01-01\n\n- 23:30 hello\n" });
  expect(readFileSync(file("2026-01-01"), "utf8")).toBe("# 2026-01-01\n\n- 23:30 hello\n");
});

test("a second capture the same day appends one line; the header appears once", () => {
  appendCapture(dir, "one", at());
  appendCapture(dir, "two", new Date(2026, 0, 1, 23, 45));
  expect(readFileSync(file("2026-01-01"), "utf8")).toBe("# 2026-01-01\n\n- 23:30 one\n- 23:45 two\n");
});

test("a capture on another day goes into a new note and leaves the first alone", () => {
  appendCapture(dir, "one", at());
  appendCapture(dir, "two", new Date(2026, 0, 2, 8, 5));
  expect(readFileSync(file("2026-01-01"), "utf8")).toBe("# 2026-01-01\n\n- 23:30 one\n");
  expect(readFileSync(file("2026-01-02"), "utf8")).toBe("# 2026-01-02\n\n- 08:05 two\n");
});

test("line breaks in a capture are folded onto one line", () => {
  appendCapture(dir, "a\r\nb\nc", at());
  expect(readFileSync(file("2026-01-01"), "utf8")).toBe("# 2026-01-01\n\n- 23:30 a b c\n");
});

test("empty or non-text captures are not saved and create nothing", () => {
  for (const raw of ["", "   \n ", undefined, 42]) {
    expect(appendCapture(dir, raw, at())).toBeNull();
  }
  expect(existsSync(join(dir, "notes"))).toBe(false);
});

test("reading a day with no note returns empty content and creates nothing", () => {
  expect(readDailyNote(dir, at())).toEqual({ date: "2026-01-01", content: "" });
  expect(existsSync(join(dir, "notes"))).toBe(false);
});

test("a capture into an existing note keeps every byte already there", () => {
  const before = "# 2026-01-01\n\nmy own words\n";
  mkdirSync(join(dir, "notes"));
  writeFileSync(file("2026-01-01"), before);
  appendCapture(dir, "added", at());
  expect(readFileSync(file("2026-01-01"), "utf8")).toBe(`${before}- 23:30 added\n`);
});

test("the notes are the .md files in the notes folder, and there are none without the folder", () => {
  expect(listNoteIds(dir)).toEqual([]);
  mkdirSync(join(dir, "notes", "sub.md"), { recursive: true }); // a folder, not a note
  writeFileSync(file("2026-01-01"), "# 2026-01-01\n");
  writeFileSync(join(dir, "notes", "Ideas.md"), "x");
  writeFileSync(join(dir, "notes", "scratch.txt"), "x");
  expect(listNoteIds(dir).sort()).toEqual(["2026-01-01", "Ideas"]);
});

test("a note opens only by an id the notes folder lists, never by a path built from it", () => {
  mkdirSync(join(dir, "notes"));
  writeFileSync(file("2026-01-01"), "# 2026-01-01\n\n- 09:00 hi\n");
  writeFileSync(join(dir, "app.md"), "outside the notes folder");
  expect(readNote(dir, "2026-01-01")).toEqual({ id: "2026-01-01", content: "# 2026-01-01\n\n- 09:00 hi\n" });
  for (const id of ["../app", "..\\app", "2026-01-01.", "2026-01-01 ", "2026-01-01.md", "2026-01-01::$DATA", "C:x", "2026-01-02"]) {
    expect(readNote(dir, id)).toBeNull();
  }
  writeFileSync(join(dir, "notes", "Ideas.md"), "x");
  expect(readNote(dir, "ideas")).toBeNull(); // the same file on Windows, but not the listed id
});

test("a daily note's created date is the real date in its name; any other note has none", () => {
  expect(noteCreatedDate("2026-01-01")).toBe("2026-01-01");
  expect(noteCreatedDate("2026-13-45")).toBeNull();
  expect(noteCreatedDate("2026-02-30")).toBeNull();
  expect(noteCreatedDate("Some Title")).toBeNull();
});

test("a note is old when created more than 7 calendar days before the day it is opened", () => {
  expect(isOld("2026-01-01", "2026-01-09")).toBe(true); // 8 days
  expect(isOld("2026-01-02", "2026-01-09")).toBe(false); // 7 days
  expect(isOld("2026-01-09", "2026-01-09")).toBe(false);
  expect(isOld("2025-12-31", "2026-01-08")).toBe(true); // across a year
  expect(isOld("2026-01-01", "2026-01-08")).toBe(false);
  expect(isOld("2026-01-31", "2026-02-08")).toBe(true); // across a month
  expect(isOld("2026-02-01", "2026-02-08")).toBe(false);
  // Across the spring-forward change in this zone (2026-03-08 has 23 hours).
  expect(isOld("2026-03-08", "2026-03-16")).toBe(true);
  expect(isOld("2026-03-09", "2026-03-16")).toBe(false);
  // And the fall-back one (2026-11-01 has 25 hours).
  expect(isOld("2026-10-31", "2026-11-08")).toBe(true);
  expect(isOld("2026-11-01", "2026-11-08")).toBe(false);
});

test("pickResurfaced returns up to 3 notes, stays identical on the same day, and changes next day with >= 6 notes", () => {
  const six = ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04", "2026-01-05", "2026-01-06"].map((id) => ({ id }));
  const day1a = pickResurfaced(six, "2026-02-01", 3).map((x) => x.id);
  const day1b = pickResurfaced([...six].reverse(), "2026-02-01", 3).map((x) => x.id);
  expect(day1a).toHaveLength(3);
  expect(day1a).toEqual(day1b);

  for (let d = 1; d <= 20; d++) {
    const today = `2026-02-${String(d).padStart(2, "0")}`;
    const tomorrow = `2026-02-${String(d + 1).padStart(2, "0")}`;
    const a = pickResurfaced(six, today, 3).map((x) => x.id).sort();
    const b = pickResurfaced(six, tomorrow, 3).map((x) => x.id).sort();
    expect(a).not.toEqual(b);
  }

  expect(pickResurfaced(six.slice(0, 2), "2026-02-01", 3)).toHaveLength(2);
  expect(pickResurfaced([], "2026-02-01", 3)).toEqual([]);
  expect(notePreview("# 2026-01-01\n\n- 09:00 first thought\n- 10:00 second\n")).toBe("- 09:00 first thought");
  expect(notePreview("# Empty Note\n")).toBe("# Empty Note");
});

test("sanitizeNoteTitle, extractWikiLinks, openOrCreateTitledNote, and appendToNote handle cross-platform links safely", () => {
  expect(sanitizeNoteTitle("Some Title")).toBe("Some Title");
  expect(sanitizeNoteTitle('A/B: C? "D"')).toBe("A-B- C- -D-");
  expect(sanitizeNoteTitle("...")).toBeNull();
  expect(sanitizeNoteTitle("CON")).toBe("CON-note");
  expect(extractWikiLinks("See [[Alpha]] and [[Beta/Gamma]] and [[Alpha]]")).toEqual(["Alpha", "Beta-Gamma"]);

  const first = openOrCreateTitledNote(dir, "Some Title")!;
  expect(first.created).toBe(true);
  expect(first.note).toEqual({ id: "Some Title", content: "# Some Title\n\n" });

  const appended = appendToNote(dir, "Some Title", "a linked thought", new Date(2026, 0, 5, 14, 30))!;
  expect(appended.content).toBe("# Some Title\n\n- 14:30 a linked thought\n");

  const second = openOrCreateTitledNote(dir, "Some Title")!;
  expect(second.created).toBe(false);
  expect(second.note.content).toBe("# Some Title\n\n- 14:30 a linked thought\n"); // never overwritten

  expect(appendToNote(dir, "../escape", "bad")).toBeNull();
});
