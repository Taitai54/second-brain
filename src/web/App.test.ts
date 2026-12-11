import { afterAll, afterEach, beforeAll, beforeEach, expect, setSystemTime, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import type { Database } from "bun:sqlite";
import { createApp } from "../server/app";
import { EVENT_TYPES, countEvents, openDb } from "../server/db";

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
// `intercept` may answer (or hold) a request before it reaches the API.
function serveFresh(intercept?: (url: string) => Promise<Response | void> | Response | void) {
  const api = createApp(db, dir);
  globalThis.fetch = (async (url: string, init?: RequestInit) => (await intercept?.(url)) ?? api.request(url, init)) as typeof fetch;
}

function writeNotes(notes: Record<string, string>) {
  mkdirSync(join(dir, "notes"), { recursive: true });
  for (const [id, content] of Object.entries(notes)) writeFileSync(join(dir, "notes", `${id}.md`), content);
}

const resultButtons = () => [...container.querySelectorAll("li button")] as HTMLButtonElement[];
const resultIds = () => resultButtons().map((b) => b.querySelector("strong")!.textContent);
const resultFor = (id: string) => resultButtons().find((b) => b.querySelector("strong")!.textContent === id)!;
const heading = () => container.querySelector("h2")?.textContent;
const alertText = () => container.querySelector('[role="alert"]')?.textContent ?? null;
const oldOpened = () => countEvents(db)[EVENT_TYPES.old_opened];

async function click(button: HTMLElement) {
  await act(async () => button.click());
  await settle();
}

async function search(value: string) {
  type(value, searchBox());
  await settle();
}

test("search lists each matching note with its line; clicking one brings it into view and counts an old note once", async () => {
  writeNotes({
    "2020-01-01": "# 2020-01-01\n\n- 09:00 a kangaroo sighting\n",
    "Research #1": "# Research #1\n\n- kangaroo facts\n",
    Budget: "- R&D budget\n",
    Other: "nothing here\n",
  });
  serveFresh();
  // Record which elements are asked to scroll into view (happy-dom does not scroll).
  const scrolled: Element[] = [];
  const realScroll = Element.prototype.scrollIntoView;
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this);
  };

  try {
    await search("R&D"); // a query that must be URL-encoded: unencoded, it would search for "R"
    expect(resultIds()).toEqual(["Budget"]);

    await search("kangaroo");
    expect(resultButtons().map((b) => b.textContent).sort()).toEqual([
      "2020-01-01 - 09:00 a kangaroo sighting",
      "Research #1 - kangaroo facts",
    ]);
    expect(oldOpened()).toBe(0); // listing results opens nothing

    await click(resultFor("2020-01-01"));
    expect(heading()).toBe("2020-01-01");
    expect(document.activeElement).toBe(container.querySelector("h2"));
    expect(scrolled).toEqual([container.querySelector("h2")!]); // brought into view above a long result list
    expect(oldOpened()).toBe(1);

    scrolled.length = 0; // the next open, with a note already open, must ask to scroll again
    await click(resultFor("Research #1")); // a name that must be URL-encoded
    expect(heading()).toBe("Research #1");
    expect(scrolled.includes(container.querySelector("h2")!)).toBe(true);
    expect(container.querySelector("pre")?.textContent).toBe("# Research #1\n\n- kangaroo facts\n");
    expect(oldOpened()).toBe(1);

    await click([...container.querySelectorAll("button")].find((b) => b.textContent === "Back to today")!);
    expect(heading()).not.toBe("Research #1");
  } finally {
    Element.prototype.scrollIntoView = realScroll;
  }
});

test("a capture closes the open note and joins the results of the search on screen", async () => {
  writeNotes({ Ideas: "about kumquats\n" });
  serveFresh();
  await search("kumquat");
  await click(resultFor("Ideas"));
  expect(heading()).toBe("Ideas");

  type("a fresh kumquat thought");
  await submit();
  await settle();
  const today = heading()!;
  expect(today).not.toBe("Ideas");
  expect(container.querySelector("pre")?.textContent).toContain("a fresh kumquat thought");
  expect(resultFor(today).textContent).toEndWith("a fresh kumquat thought");
});

test("the screen ends on the note clicked last, whatever order the opens answer in", async () => {
  writeNotes({ A: "apple\n", B: "apricot\n" });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  serveFresh(async (url) => {
    if (url === "/api/notes/A") await held; // the first open answers last
  });

  await search("ap");
  await act(async () => resultFor("A").click());
  await click(resultFor("B"));
  expect(heading()).toBe("B");
  await act(async () => {
    release();
    await held;
  });
  await settle();
  expect(heading()).toBe("B");
});

test("a search with no match clears the previous results and says so", async () => {
  writeNotes({ A: "apple\n" });
  serveFresh();
  await search("apple");
  expect(resultIds()).toEqual(["A"]);
  await search("zzz-nothing");
  expect(resultButtons()).toHaveLength(0);
  expect(container.textContent).toContain("zzz-nothing");
});

test("n typed inside the search box is text, not the capture key", () => {
  expect(pressKey(searchBox(), "n").defaultPrevented).toBe(false);
});

test("the screen ends on the latest query's results, whatever order the answers arrive in", async () => {
  writeNotes({ A: "apple\n", B: "apricot\n" });
  let release!: () => void;
  const held = new Promise<void>((r) => (release = r));
  serveFresh(async (url) => {
    if (url.endsWith("q=app")) await held; // the first query answers last
  });

  await search("apricot");
  expect(resultIds()).toEqual(["B"]);
  await search("app"); // held: until it answers, the screen shows no results that belong to another query
  expect(resultButtons()).toHaveLength(0);
  await search("apr");
  expect(resultIds()).toEqual(["B"]);
  await act(async () => {
    release();
    await held;
  });
  await settle();
  expect(resultIds()).toEqual(["B"]);
});

test("a failed search replaces the previous results with its error; the next good search clears it", async () => {
  writeNotes({ A: "apple\n", B: "apricot\n" });
  const message = "Distinctive search failure.";
  serveFresh((url) => (url.endsWith("q=broken") ? Response.json({ error: message }, { status: 500 }) : undefined));

  await search("apple");
  expect(resultIds()).toEqual(["A"]);
  await search("broken");
  expect(resultButtons()).toHaveLength(0);
  expect(alertText()).toContain(message);
  await search("apricot");
  expect(resultIds()).toEqual(["B"]);
  expect(alertText()).toBeNull();
});

test("a note that can't be opened shows the server's error", async () => {
  writeNotes({ Ideas: "an idea\n" });
  const message = "Distinctive open failure.";
  serveFresh((url) => (url.startsWith("/api/notes/") ? Response.json({ error: message }, { status: 404 }) : undefined));
  await search("idea");
  await click(resultFor("Ideas"));
  expect(alertText()).toBe(message);
});

test(
  "with 1,000 notes, typing a word shows every note containing it, with its line, within half a second",
  async () => {
    const expected: string[] = [];
    const notes: Record<string, string> = {};
    for (let i = 0; i < 1000; i++) {
      const id = `note-${String(i).padStart(4, "0")}`;
      const lines = Array.from({ length: 20 }, (_, j) => `- 09:${String(j).padStart(2, "0")} filler ${i} ${j}`);
      if (i % 37 === 0) {
        lines[5] = `- 09:05 the needle ${i}`;
        expected.push(`${id} - 09:05 the needle ${i}`);
      }
      notes[id] = `# ${id}\n\n${lines.join("\n")}\n`;
    }
    writeNotes(notes);
    serveFresh();

    const started = performance.now();
    type("needle", searchBox());
    while (resultButtons().length === 0 && performance.now() - started < 2000) await settle();
    expect(performance.now() - started).toBeLessThan(500);
    expect(resultButtons().map((b) => b.textContent).sort()).toEqual(expected.sort());

    await search("no-note-has-this");
    expect(resultButtons()).toHaveLength(0);
  },
  60_000,
);

test("home screen shows 3 resurfaced old notes, says so when fewer exist, and opening one counts old_opened", async () => {
  setSystemTime(new Date(2026, 1, 10, 12, 0));
  try {
    writeNotes({
      "2026-01-01": "# 2026-01-01\n\n- 09:00 alpha memory\n",
      "2026-01-02": "# 2026-01-02\n\n- 09:00 beta memory\n",
    });
    serveFresh();
    const { createRoot } = await import("react-dom/client");
    const { App } = await import("./App");
    act(() => root.unmount());
    root = createRoot(container);
    await act(async () => root.render(createElement(App)));
    await settle();

    const section = container.querySelector('[aria-label="Resurfaced notes"]')!;
    expect(section.textContent).toContain("Showing 2 of 3");
    const btns = [...section.querySelectorAll("button")] as HTMLButtonElement[];
    expect(btns).toHaveLength(2);

    await click(btns[0]!);
    expect(oldOpened()).toBe(1);
    expect(heading()).toBe(btns[0]!.getAttribute("data-resurfaced-id") ?? undefined);
  } finally {
    setSystemTime();
  }
});

test("[[Some Title]] renders as a clickable link that creates and opens the note with backlinks, and allows capturing into it", async () => {
  type("Check out [[Vector Search]] today");
  await pressEnter();
  await settle();

  const linkBtn = container.querySelector('[data-wikilink="Vector Search"]') as HTMLButtonElement;
  expect(linkBtn).toBeTruthy();
  await click(linkBtn);

  expect(heading()).toBe("Vector Search");
  const backlinksEl = container.querySelector('[aria-label="Backlinks"]');
  expect(backlinksEl?.textContent).toContain("Backlinks");
  const backlinkBtn = container.querySelector("[data-backlink-id]") as HTMLButtonElement;
  expect(backlinkBtn).toBeTruthy();

  const noteInput = document.getElementById("note-capture") as HTMLInputElement;
  expect(noteInput).toBeTruthy();
  type("sqlite-vec is fast", noteInput);
  await act(async () => {
    noteInput.form!.requestSubmit();
  });
  await settle();
  expect(container.querySelector("pre")?.textContent).toContain("sqlite-vec is fast");
});

test("when Notion is configured, Sync now pulls Notion pages and opening one shows Open in Notion link", async () => {
  const { createApp: makeApp } = await import("../server/app");
  const fakeNotion = {
    client: {
      findDatabasePageByTitle: async () => null,
      createDatabasePage: async () => ({ id: "p-1", url: "https://www.notion.so/p-1" }),
      appendLineBlock: async () => {},
      searchSharedPages: async () => [
        {
          notionId: "n-abc",
          title: "Product Notes",
          url: "https://www.notion.so/n-abc",
          createdTime: "2025-01-01T10:00:00.000Z",
          lastEditedTime: "2025-01-02T10:00:00.000Z",
        },
      ],
      getPageBlocks: async () => [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "Synced from Notion workspace" }] } }],
    },
    databaseId: "db-test",
  };
  const api = makeApp(db, dir, { notion: fakeNotion });
  globalThis.fetch = (async (url: string, init?: RequestInit) => api.request(url, init)) as typeof fetch;

  const { createRoot } = await import("react-dom/client");
  const { App } = await import("./App");
  act(() => root.unmount());
  root = createRoot(container);
  await act(async () => root.render(createElement(App)));
  await settle();

  const bar = container.querySelector('[aria-label="Notion sync"]')!;
  expect(bar.textContent).toContain("Notion:");
  const syncBtn = bar.querySelector("button") as HTMLButtonElement;
  await click(syncBtn);
  expect(bar.textContent).toContain("Synced (1 page)");

  await search("Synced from Notion");
  expect(resultButtons()).toHaveLength(1);
  expect(resultButtons()[0]!.textContent).toContain("Product Notes");
  expect(resultButtons()[0]!.textContent).toContain("[Notion]");

  await click(resultButtons()[0]!);
  expect(heading()).toBe("Product Notes");
  const link = container.querySelector('a[href="https://www.notion.so/n-abc"]');
  expect(link?.textContent).toContain("Open in Notion");
});
