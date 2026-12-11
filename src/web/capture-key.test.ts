import { expect, test } from "bun:test";
import { opensCapture, type CaptureKeyEvent } from "./capture-key";

const press = (over: Partial<CaptureKeyEvent>): boolean =>
  opensCapture({ key: "n", ctrlKey: false, metaKey: false, altKey: false, target: { tagName: "BODY" }, ...over });

test("a bare n outside a text field opens capture", () => {
  expect(press({})).toBe(true);
  expect(press({ target: { tagName: "DIV" } })).toBe(true);
  expect(press({ target: null })).toBe(true);
});

test("n never opens capture while a text field has focus", () => {
  for (const tagName of ["INPUT", "TEXTAREA", "SELECT"]) expect(press({ target: { tagName } })).toBe(false);
  expect(press({ target: { tagName: "DIV", isContentEditable: true } })).toBe(false);
});

test("n with a modifier, or any other key, does not open capture", () => {
  expect(press({ ctrlKey: true })).toBe(false);
  expect(press({ metaKey: true })).toBe(false);
  expect(press({ altKey: true })).toBe(false);
  expect(press({ key: "N" })).toBe(false);
  expect(press({ key: "m" })).toBe(false);
});
