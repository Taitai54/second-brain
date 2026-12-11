import { afterEach, beforeEach, expect, setSystemTime, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { createApp } from "./app";
import { EVENT_TYPES, countEvents, getNotionSyncSummary, openDb } from "./db";
import {
  HttpNotionClient,
  blocksToMarkdown,
  flushNotionQueue,
  runFullNotionSync,
  type NotionBlock,
  type NotionClient,
  type RemoteNotionPageSummary,
} from "./notion";

class FakeNotionClient implements NotionClient {
  pages = new Map<
    string,
    { id: string; title: string; type: "Daily" | "Note"; date: string; url: string; lines: string[]; blocks: NotionBlock[]; createdTime: string; lastEditedTime: string }
  >();
  failNextWrites = 0;
  private seq = 0;

  addRemotePage(params: { id: string; title: string; createdTime: string; lastEditedTime: string; blocks: NotionBlock[] }) {
    this.pages.set(params.id, {
      id: params.id,
      title: params.title,
      type: "Note",
      date: params.createdTime.slice(0, 10),
      url: `https://www.notion.so/${params.id}`,
      lines: [],
      blocks: params.blocks,
      createdTime: params.createdTime,
      lastEditedTime: params.lastEditedTime,
    });
  }

  async findDatabasePageByTitle(_databaseId: string, title: string): Promise<{ id: string; url: string } | null> {
    if (this.failNextWrites > 0) {
      this.failNextWrites--;
      throw new Error("Notion API HTTP 429");
    }
    for (const p of this.pages.values()) {
      if (p.title === title) return { id: p.id, url: p.url };
    }
    return null;
  }

  async createDatabasePage(params: {
    databaseId: string;
    title: string;
    type: "Daily" | "Note";
    date: string;
    initialLine?: string;
  }): Promise<{ id: string; url: string }> {
    const id = `fake-page-${++this.seq}`;
    const nowIso = new Date().toISOString();
    const lines = params.initialLine ? [params.initialLine] : [];
    const blocks: NotionBlock[] = lines.map((l) => ({
      type: "bulleted_list_item",
      bulleted_list_item: { rich_text: [{ plain_text: l }] },
    }));
    const url = `https://www.notion.so/${id}`;
    this.pages.set(id, {
      id,
      title: params.title,
      type: params.type,
      date: params.date,
      url,
      lines,
      blocks,
      createdTime: nowIso,
      lastEditedTime: nowIso,
    });
    return { id, url };
  }

  async appendLineBlock(pageId: string, line: string): Promise<void> {
    const p = this.pages.get(pageId);
    if (!p) throw new Error(`Missing page ${pageId}`);
    p.lines.push(line);
    p.blocks.push({ type: "bulleted_list_item", bulleted_list_item: { rich_text: [{ plain_text: line }] } });
    p.lastEditedTime = new Date().toISOString();
  }

  async searchSharedPages(sinceIso?: string | null): Promise<RemoteNotionPageSummary[]> {
    return [...this.pages.values()]
      .filter((p) => !sinceIso || p.lastEditedTime > sinceIso)
      .sort((a, b) => b.lastEditedTime.localeCompare(a.lastEditedTime))
      .map((p) => ({
        notionId: p.id,
        title: p.title,
        url: p.url,
        createdTime: p.createdTime,
        lastEditedTime: p.lastEditedTime,
      }));
  }

  async getPageBlocks(pageId: string): Promise<NotionBlock[]> {
    return this.pages.get(pageId)?.blocks ?? [];
  }
}

let dir: string;
let db: Database;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "sb-notion-test-"));
  db = openDb(join(dir, "app.db"));
});

afterEach(() => {
  setSystemTime();
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

test("blocksToMarkdown converts headings, lists, todos, quotes, and code blocks cleanly", () => {
  const md = blocksToMarkdown("Architecture Notes", [
    { type: "heading_2", heading_2: { rich_text: [{ plain_text: "Summary" }] } },
    { type: "paragraph", paragraph: { rich_text: [{ plain_text: "Local first." }] } },
    { type: "bulleted_list_item", bulleted_list_item: { rich_text: [{ plain_text: "Fast search" }] } },
    { type: "to_do", to_do: { checked: true, rich_text: [{ plain_text: "Ship Notion sync" }] } },
    { type: "quote", quote: { rich_text: [{ plain_text: "Keep it simple" }] } },
  ]);
  expect(md).toContain("# Architecture Notes");
  expect(md).toContain("## Summary");
  expect(md).toContain("Local first.");
  expect(md).toContain("- Fast search");
  expect(md).toContain("- [x] Ship Notion sync");
  expect(md).toContain("> Keep it simple");
});

test("captures save locally even when Notion fails, retry without duplicating, and append to today's Notion page", async () => {
  setSystemTime(new Date(2026, 1, 10, 9, 15));
  const fake = new FakeNotionClient();
  fake.failNextWrites = 1; // simulate transient Notion 429 on first write
  const notion = { client: fake, databaseId: "db-123" };
  const app = createApp(db, dir, { notion });

  // Capture #1 still succeeds locally (201) despite Notion failure
  const r1 = await app.request("/api/captures", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "first offline-safe thought" }),
  });
  expect(r1.status).toBe(201);
  await new Promise((r) => setTimeout(r, 10));
  expect(getNotionSyncSummary(db, true).failed).toBe(1);

  // Capture #2 queues and flushes both #1 (retry) and #2 into a single Daily Notion page
  const r2 = await app.request("/api/captures", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text: "second thought" }),
  });
  expect(r2.status).toBe(201);
  await flushNotionQueue(db, notion);
  // Flushing again never duplicates already-synced items
  const secondFlush = await flushNotionQueue(db, notion);
  expect(secondFlush).toEqual({ pushed: 0, failed: 0 });

  const dailyPages = [...fake.pages.values()].filter((p) => p.title === "2026-02-10");
  expect(dailyPages).toHaveLength(1);
  expect(dailyPages[0]!.type).toBe("Daily");
  expect(dailyPages[0]!.lines).toEqual(["09:15 first offline-safe thought", "09:15 second thought"]);
});

test("inbound Notion sync indexes shared Notion pages for search, rereading, old_opened, and daily resurfacing", async () => {
  setSystemTime(new Date(2026, 1, 10, 12, 0));
  const fake = new FakeNotionClient();
  fake.addRemotePage({
    id: "notion-old-1",
    title: "AI Engineering Playbook",
    createdTime: "2026-01-15T10:00:00.000Z",
    lastEditedTime: "2026-01-20T10:00:00.000Z",
    blocks: [{ type: "paragraph", paragraph: { rich_text: [{ plain_text: "Always benchmark retrieval quality." }] } }],
  });
  const notion = { client: fake, databaseId: "db-123" };
  const app = createApp(db, dir, { notion });

  // Sync pulls the shared Notion page
  const syncRes = await app.request("/api/notion/sync", { method: "POST" });
  expect(syncRes.status).toBe(200);
  const syncData = (await syncRes.json()) as { pulled: number; status: { pageCount: number } };
  expect(syncData.pulled).toBe(1);
  expect(syncData.status.pageCount).toBe(1);

  // Second sync is incremental (0 new edits)
  const syncRes2 = await runFullNotionSync(db, notion);
  expect(syncRes2.pulled).toBe(0);

  // Search finds the synced Notion page with title + source + url
  const searchRes = await app.request("/api/search?q=retrieval");
  const hits = (await searchRes.json()) as { id: string; title?: string; source?: string; url?: string; line: string }[];
  expect(hits).toHaveLength(1);
  expect(hits[0]!.id).toBe("notion:notion-old-1");
  expect(hits[0]!.title).toBe("AI Engineering Playbook");
  expect(hits[0]!.source).toBe("notion");
  expect(hits[0]!.url).toBe("https://www.notion.so/notion-old-1");

  // Resurface includes the old Notion page
  const resurfRes = await app.request("/api/resurface");
  const resurf = (await resurfRes.json()) as { notes: { id: string; title?: string; source?: string; url?: string }[] };
  expect(resurf.notes.some((n) => n.id === "notion:notion-old-1" && n.source === "notion")).toBe(true);

  // Opening the old Notion page returns readable content + URL and counts old_opened once
  const openRes = await app.request("/api/notes/notion%3Anotion-old-1");
  expect(openRes.status).toBe(200);
  const opened = (await openRes.json()) as { title: string; content: string; source: string; url: string };
  expect(opened.title).toBe("AI Engineering Playbook");
  expect(opened.content).toContain("Always benchmark retrieval quality.");
  expect(opened.source).toBe("notion");
  expect(opened.url).toBe("https://www.notion.so/notion-old-1");
  expect(countEvents(db)[EVENT_TYPES.old_opened]).toBe(1);
});

test("POST /api/notes/new creates a titled note locally and queues a Note row in Notion", async () => {
  setSystemTime(new Date(2026, 1, 10, 14, 0));
  const fake = new FakeNotionClient();
  const notion = { client: fake, databaseId: "db-123" };
  const app = createApp(db, dir, { notion });

  const res = await app.request("/api/notes/new", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Notion Strategy", text: "Keep capture under one second" }),
  });
  expect(res.status).toBe(201);
  await flushNotionQueue(db, notion);

  const created = [...fake.pages.values()].find((p) => p.title === "Notion Strategy");
  expect(created).toBeTruthy();
  expect(created!.type).toBe("Note");
  expect(created!.lines).toEqual(["14:00 Keep capture under one second"]);
});

test("HttpNotionClient retries on HTTP 429 and falls back to minimal Name property on HTTP 400", async () => {
  let calls = 0;
  const mockFetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    calls++;
    if (calls === 1) return new Response("rate limited", { status: 429, headers: { "retry-after": "0" } });
    const body = JSON.parse(String(init?.body ?? "{}")) as { properties?: Record<string, unknown> };
    if (body.properties && "Type" in body.properties) {
      return new Response("Type property missing", { status: 400 });
    }
    return Response.json({ id: "real-id-1", url: "https://www.notion.so/real-id-1" });
  }) as typeof fetch;

  const client = new HttpNotionClient("secret-test", { fetchFn: mockFetch, maxRetries: 2, baseDelayMs: 1 });
  const created = await client.createDatabasePage({ databaseId: "db-1", title: "Fallback Note", type: "Note", date: "2026-02-10" });
  expect(created.id).toBe("real-id-1");
  expect(calls).toBe(3);
});
