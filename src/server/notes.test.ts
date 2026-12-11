import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendCapture, readDailyNote } from "./notes";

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
