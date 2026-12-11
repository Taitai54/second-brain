import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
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
const searchBox = () => document.getElementById("search") as HTMLInputElement;

function pressKey(target: EventTarget, key: string): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  act(() => {
    target.dispatchEvent(e);
  });
  return e;
}

function type(value: string, field = input()) {
  // React tracks the value itself; set it through the native setter so onChange fires.
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  act(() => {
    setter.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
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

test("a capture that can't be saved shows the server's message and keeps the typed text", async () => {
  // The server's side of this failure is in app.test.ts; here the screen gets its JSON error.
  const message = "Distinctive failure: the notes folder is not writable.";
  const api = globalThis.fetch; // beforeEach installs a fresh one for the next test
  globalThis.fetch = (async (input: string, init?: RequestInit) =>
    init?.method === "POST" ? Response.json({ error: message }, { status: 500 }) : api(input, init)) as typeof fetch;

  type("keep me");
  await submit();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(message);
  expect(input().value).toBe("keep me");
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

// Serves the screen from an API created now, so notes written since beforeEach are indexed.
function serveFresh() {
  const api = createApp(db, dir);
  globalThis.fetch = (async (input: string, init?: RequestInit) => api.request(input, init)) as typeof fetch;
}

const resultButtons = () => [...container.querySelectorAll("li button")] as HTMLButtonElement[];

test("typing in search lists each matching note with its line; opening one shows it, and Back returns to today", async () => {
  mkdirSync(join(dir, "notes"));
  writeFileSync(join(dir, "notes", "Ideas.md"), "# Ideas\n\n- learn about kangaroos\n");
  serveFresh();

  type("kangaroo", searchBox());
  await settle();
  expect(resultButtons().map((b) => b.textContent)).toEqual(["Ideas - learn about kangaroos"]);

  await act(async () => resultButtons()[0]!.click());
  await settle();
  expect(container.querySelector("h2")?.textContent).toBe("Ideas");
  expect(container.querySelector("pre")?.textContent).toBe("# Ideas\n\n- learn about kangaroos\n");

  const back = [...container.querySelectorAll("button")].find((b) => b.textContent === "Back to today")!;
  act(() => back.click());
  expect(container.querySelector("h2")?.textContent).not.toBe("Ideas");

  await act(async () => resultButtons()[0]!.click());
  await settle();
  type("a capture while Ideas is open");
  await submit();
  expect(container.querySelector("h2")?.textContent).not.toBe("Ideas"); // today's note, where the thought went
  expect(container.querySelector("pre")?.textContent).toContain("a capture while Ideas is open");
});

test("the screen ends on the note clicked last, whatever order the opens answer in", async () => {
  mkdirSync(join(dir, "notes"));
  writeFileSync(join(dir, "notes", "A.md"), "apple\n");
  writeFileSync(join(dir, "notes", "B.md"), "apricot\n");
  const api = createApp(db, dir);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input === "/api/notes/A") await held; // the first open answers last
    return api.request(input, init);
  }) as typeof fetch;

  type("ap", searchBox());
  await settle();
  const [b, a] = resultButtons(); // newest id first: B, then A
  await act(async () => a!.click());
  await act(async () => b!.click());
  await settle();
  expect(container.querySelector("h2")?.textContent).toBe("B");
  await act(async () => {
    release();
    await held;
  });
  await settle();
  expect(container.querySelector("h2")?.textContent).toBe("B");
});

test("a search with no match says so", async () => {
  type("nothing-matches-this", searchBox());
  await settle();
  expect(resultButtons()).toHaveLength(0);
  expect(container.textContent).toContain("No notes contain “nothing-matches-this”.");
});

test("n typed inside the search box is text, not the capture key", () => {
  expect(pressKey(searchBox(), "n").defaultPrevented).toBe(false);
});

test("the screen ends on the latest query's results, whatever order the answers arrive in", async () => {
  mkdirSync(join(dir, "notes"));
  writeFileSync(join(dir, "notes", "A.md"), "apple\n");
  writeFileSync(join(dir, "notes", "B.md"), "apricot\n");
  const api = createApp(db, dir);
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  globalThis.fetch = (async (input: string, init?: RequestInit) => {
    if (input.endsWith("q=app")) await held; // the first query answers last
    return api.request(input, init);
  }) as typeof fetch;

  type("app", searchBox());
  type("apr", searchBox());
  await settle();
  expect(resultButtons().map((b) => b.textContent)).toEqual(["B apricot"]);
  await act(async () => {
    release();
    await held;
  });
  await settle();
  expect(resultButtons().map((b) => b.textContent)).toEqual(["B apricot"]);
});

test("a note that can't be opened shows the server's error", async () => {
  mkdirSync(join(dir, "notes"));
  writeFileSync(join(dir, "notes", "Ideas.md"), "gone soon\n");
  serveFresh();
  type("gone", searchBox());
  await settle();
  rmSync(join(dir, "notes", "Ideas.md")); // removed in an editor after the search answered
  await act(async () => resultButtons()[0]!.click());
  await settle();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("No note named Ideas.");
});
