import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, spyOn, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import type { Database } from "bun:sqlite";
import { createApp } from "../server/app";
import { openDb } from "../server/db";

// The home screen wired to the real API: the capture key, the form and the note on screen.
// A DOM exists only for this file: registered in beforeAll, removed in afterAll.

let dir: string;
let db: Database;
let root: Root;
let container: HTMLElement;
// Each request the screen makes waits on this before reaching the API, so a test can hold it.
let gate: Promise<void> = Promise.resolve();
const realFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
  globalThis.fetch = realFetch;
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "app-ui-test-"));
  db = openDb(join(dir, "app.db"));
  const api = createApp(db, dir);
  gate = Promise.resolve();
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    await gate;
    return api.request(input, init);
  }) as typeof fetch;
  const { createRoot } = await import("react-dom/client");
  const { App } = await import("./App");
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => root.render(createElement(App)));
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

const input = () => document.getElementById("capture") as HTMLInputElement;

function pressKey(target: EventTarget, key: string): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

function type(value: string) {
  // React tracks the value itself; set it through the native setter so onChange fires.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(input(), value);
    input().dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// Submits the form, as the save and error handlers see it.
async function submit() {
  await act(async () => {
    input().form!.requestSubmit();
  });
}

// The user pressing Enter in the box: the keydown, then the browser's default (submitting the form) unless cancelled.
async function pressEnter() {
  if (!pressKey(input(), "Enter").defaultPrevented) await submit();
}

async function settle() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

test("n focuses the capture box without typing n; Enter saves the thought and shows it", async () => {
  const opened = pressKey(document.body, "n");
  expect(opened.defaultPrevented).toBe(true);
  expect(document.activeElement).toBe(input());

  type("first thought");
  await pressEnter();

  expect(container.querySelector("pre")?.textContent?.match(/first thought/g)).toHaveLength(1); // saved once
  expect(input().value).toBe("");
});

test("n typed inside the capture box is text, not the capture key", () => {
  expect(pressKey(input(), "n").defaultPrevented).toBe(false);
});

test("an empty capture shows the server's error and saves nothing", async () => {
  await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Nothing to save: the capture is empty.");
  expect(container.querySelector("pre")).toBeNull();
});

test("the box can't be edited while a capture saves, so the next thought saves on its own line", async () => {
  let release!: () => void;
  gate = new Promise((r) => (release = r));
  type("first thought");
  await submit();
  expect(input().readOnly).toBe(true); // test code can set a read-only value, so assert the property

  await act(async () => {
    release();
    await gate;
  });
  await settle();
  expect(input().readOnly).toBe(false);
  expect(input().value).toBe("");

  type("second thought");
  await submit();
  const lines = container.querySelector("pre")!.textContent!.split("\n").filter((l) => l.startsWith("- "));
  expect(lines.map((l) => l.slice(8))).toEqual(["first thought", "second thought"]);
});

test("a capture that can't be written shows the server's message and keeps the typed text", async () => {
  writeFileSync(join(dir, "notes"), ""); // a file where the notes folder should be: the write fails
  const logged = spyOn(console, "error").mockImplementation(() => {});
  try {
    // What the server answers for this failure; it names this test's own folder, so no fixed text can match it.
    const res = await fetch("/api/captures", { method: "POST", headers: { "content-type": "application/json" }, body: '{"text":"x"}' });
    const served = ((await res.json()) as { error: string }).error;
    expect(served).toContain(dir);

    type("keep me");
    await submit();
    const alert = container.querySelector<HTMLElement>('[role="alert"]')!;
    expect(alert.textContent).toBe(served);
    expect(alert.style.overflowWrap).toBe("anywhere"); // a long path wraps at 390px instead of widening the page
    expect(input().value).toBe("keep me");
  } finally {
    logged.mockRestore();
  }
});

test("on opening, the screen shows every thought already in today's note on disk", async () => {
  setSystemTime(new Date(2026, 0, 1, 12, 0));
  try {
    mkdirSync(join(dir, "notes"));
    writeFileSync(join(dir, "notes", "2026-01-01.md"), "# 2026-01-01\n\n- 09:00 one\n- 10:00 two\n- 11:00 three\n");
    const { createRoot } = await import("react-dom/client");
    const { App } = await import("./App");
    act(() => root.unmount()); // open the screen again, now that the note exists
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    expect(container.querySelector("h2")?.textContent).toBe("2026-01-01");
    const lines = container.querySelector("pre")!.textContent!.split("\n").filter((l) => l.startsWith("- "));
    expect(lines.map((l) => l.slice(8))).toEqual(["one", "two", "three"]);
  } finally {
    setSystemTime();
  }
});
