import type { Database } from "bun:sqlite";
import {
  claimPendingNotionQueue,
  getNotionSyncState,
  getNotionSyncSummary,
  indexNote,
  markNotionQueueFailed,
  markNotionQueueSynced,
  setNotionSyncState,
  upsertNotionPage,
  type NotionQueueItem,
  type NotionSyncStatus,
} from "./db";
import { localDate } from "./notes";

const NOTION_API_BASE = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";

export type RemoteNotionPageSummary = {
  notionId: string;
  title: string;
  url: string;
  createdTime: string;
  lastEditedTime: string;
};

export type NotionRichText = { plain_text?: string };

export type NotionBlock = {
  type: string;
  [key: string]: unknown;
};

export interface NotionClient {
  findDatabasePageByTitle(databaseId: string, title: string): Promise<{ id: string; url: string } | null>;
  createDatabasePage(params: {
    databaseId: string;
    title: string;
    type: "Daily" | "Note";
    date: string;
    initialLine?: string;
  }): Promise<{ id: string; url: string }>;
  appendLineBlock(pageId: string, line: string): Promise<void>;
  searchSharedPages(sinceIso?: string | null): Promise<RemoteNotionPageSummary[]>;
  getPageBlocks(pageId: string): Promise<NotionBlock[]>;
}

export function richTextToPlain(items: unknown): string {
  if (!Array.isArray(items)) return "";
  return (items as NotionRichText[])
    .map((item) => (typeof item?.plain_text === "string" ? item.plain_text : ""))
    .join("");
}

// Converts common Notion blocks into clean readable markdown for local search and in-app rereading.
export function blocksToMarkdown(title: string, blocks: readonly NotionBlock[]): string {
  const lines: string[] = [`# ${title}`, ""];
  for (const block of blocks) {
    const payload = block[block.type] as { rich_text?: unknown; checked?: boolean; language?: string } | undefined;
    const text = richTextToPlain(payload?.rich_text).trim();
    switch (block.type) {
      case "heading_1":
        if (text) lines.push(`# ${text}`);
        break;
      case "heading_2":
        if (text) lines.push(`## ${text}`);
        break;
      case "heading_3":
        if (text) lines.push(`### ${text}`);
        break;
      case "bulleted_list_item":
        if (text) lines.push(`- ${text}`);
        break;
      case "numbered_list_item":
        if (text) lines.push(`1. ${text}`);
        break;
      case "to_do":
        if (text) lines.push(`- [${payload?.checked ? "x" : " "}] ${text}`);
        break;
      case "quote":
      case "callout":
        if (text) lines.push(`> ${text}`);
        break;
      case "code":
        if (text) lines.push(`\`\`\`${payload?.language ?? ""}\n${text}\n\`\`\``);
        break;
      case "divider":
        lines.push("---");
        break;
      default:
        if (text) lines.push(text);
        break;
    }
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

function extractPageTitle(page: Record<string, unknown>): string {
  const props = page.properties as Record<string, { type?: string; title?: unknown }> | undefined;
  if (props && typeof props === "object") {
    for (const value of Object.values(props)) {
      if (value?.type === "title") {
        const text = richTextToPlain(value.title).trim();
        if (text !== "") return text;
      }
    }
  }
  return "Untitled";
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class HttpNotionClient implements NotionClient {
  private readonly apiKey: string;
  private readonly fetchFn: typeof fetch;
  private readonly maxRetries: number;
  private readonly baseDelayMs: number;

  constructor(
    apiKey: string,
    options?: { fetchFn?: typeof fetch; maxRetries?: number; baseDelayMs?: number },
  ) {
    this.apiKey = apiKey;
    this.fetchFn = options?.fetchFn ?? globalThis.fetch;
    this.maxRetries = options?.maxRetries ?? 3;
    this.baseDelayMs = options?.baseDelayMs ?? 300;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    let lastError: Error | null = null;
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      try {
        const res = await this.fetchFn(`${NOTION_API_BASE}${path}`, {
          ...init,
          headers: {
            Authorization: `Bearer ${this.apiKey}`,
            "Notion-Version": NOTION_VERSION,
            "Content-Type": "application/json",
            ...(init.headers ?? {}),
          },
        });
        if (res.status === 429 || res.status >= 500) {
          const retryAfterHeader = res.headers.get("retry-after");
          const retryMs = retryAfterHeader ? Number(retryAfterHeader) * 1000 : this.baseDelayMs * 2 ** attempt;
          lastError = new Error(`Notion API HTTP ${res.status}`);
          if (attempt < this.maxRetries) {
            await sleep(Number.isFinite(retryMs) && retryMs > 0 ? Math.min(retryMs, 5000) : this.baseDelayMs);
            continue;
          }
          throw lastError;
        }
        if (!res.ok) {
          const detail = await res.text().catch(() => "");
          throw new Error(`Notion API HTTP ${res.status}${detail ? `: ${detail.slice(0, 200)}` : ""}`);
        }
        return (await res.json()) as T;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < this.maxRetries && !lastError.message.startsWith("Notion API HTTP 4")) {
          await sleep(this.baseDelayMs * 2 ** attempt);
          continue;
        }
        throw lastError;
      }
    }
    throw lastError ?? new Error("Notion API request failed");
  }

  async findDatabasePageByTitle(databaseId: string, title: string): Promise<{ id: string; url: string } | null> {
    const data = await this.request<{ results: { id: string; url?: string }[] }>(`/databases/${databaseId}/query`, {
      method: "POST",
      body: JSON.stringify({
        filter: { property: "Name", title: { equals: title } },
        page_size: 1,
      }),
    });
    const first = data.results[0];
    return first ? { id: first.id, url: first.url ?? `https://www.notion.so/${first.id.replace(/-/g, "")}` } : null;
  }

  async createDatabasePage(params: {
    databaseId: string;
    title: string;
    type: "Daily" | "Note";
    date: string;
    initialLine?: string;
  }): Promise<{ id: string; url: string }> {
    const children = params.initialLine
      ? [
          {
            object: "block",
            type: "bulleted_list_item",
            bulleted_list_item: { rich_text: [{ type: "text", text: { content: params.initialLine } }] },
          },
        ]
      : [];
    const baseBody = {
      parent: { database_id: params.databaseId },
      properties: {
        Name: { title: [{ text: { content: params.title } }] },
        Type: { select: { name: params.type } },
        Date: { date: { start: params.date } },
      },
      ...(children.length > 0 ? { children } : {}),
    };
    try {
      const created = await this.request<{ id: string; url?: string }>("/pages", {
        method: "POST",
        body: JSON.stringify(baseBody),
      });
      return { id: created.id, url: created.url ?? `https://www.notion.so/${created.id.replace(/-/g, "")}` };
    } catch (err) {
      // Fallback if the user's database only has the title column (`Name`) without `Type`/`Date`.
      if (err instanceof Error && err.message.includes("Notion API HTTP 400")) {
        const minimal = await this.request<{ id: string; url?: string }>("/pages", {
          method: "POST",
          body: JSON.stringify({
            parent: { database_id: params.databaseId },
            properties: { Name: { title: [{ text: { content: params.title } }] } },
            ...(children.length > 0 ? { children } : {}),
          }),
        });
        return { id: minimal.id, url: minimal.url ?? `https://www.notion.so/${minimal.id.replace(/-/g, "")}` };
      }
      throw err;
    }
  }

  async appendLineBlock(pageId: string, line: string): Promise<void> {
    await this.request(`/blocks/${pageId}/children`, {
      method: "PATCH",
      body: JSON.stringify({
        children: [
          {
            object: "block",
            type: "bulleted_list_item",
            bulleted_list_item: { rich_text: [{ type: "text", text: { content: line } }] },
          },
        ],
      }),
    });
  }

  async searchSharedPages(sinceIso?: string | null): Promise<RemoteNotionPageSummary[]> {
    const pages: RemoteNotionPageSummary[] = [];
    let cursor: string | undefined;
    for (let pageNum = 0; pageNum < 20; pageNum++) {
      const data = await this.request<{
        results: Record<string, unknown>[];
        has_more?: boolean;
        next_cursor?: string | null;
      }>("/search", {
        method: "POST",
        body: JSON.stringify({
          filter: { property: "object", value: "page" },
          sort: { direction: "descending", timestamp: "last_edited_time" },
          page_size: 100,
          ...(cursor ? { start_cursor: cursor } : {}),
        }),
      });
      let stop = false;
      for (const raw of data.results) {
        if (raw.archived === true || raw.in_trash === true) continue;
        const lastEditedTime = typeof raw.last_edited_time === "string" ? raw.last_edited_time : "";
        if (sinceIso && lastEditedTime && lastEditedTime <= sinceIso) {
          stop = true;
          break;
        }
        const notionId = typeof raw.id === "string" ? raw.id : "";
        if (!notionId) continue;
        const createdTime = typeof raw.created_time === "string" ? raw.created_time : lastEditedTime;
        const url = typeof raw.url === "string" ? raw.url : `https://www.notion.so/${notionId.replace(/-/g, "")}`;
        pages.push({ notionId, title: extractPageTitle(raw), url, createdTime, lastEditedTime });
      }
      if (stop || !data.has_more || !data.next_cursor) break;
      cursor = data.next_cursor;
    }
    return pages;
  }

  async getPageBlocks(pageId: string): Promise<NotionBlock[]> {
    const blocks: NotionBlock[] = [];
    let cursor: string | undefined;
    for (let pageNum = 0; pageNum < 10; pageNum++) {
      const qs = cursor ? `?page_size=100&start_cursor=${encodeURIComponent(cursor)}` : "?page_size=100";
      const data = await this.request<{
        results: NotionBlock[];
        has_more?: boolean;
        next_cursor?: string | null;
      }>(`/blocks/${pageId}/children${qs}`);
      blocks.push(...data.results);
      if (!data.has_more || !data.next_cursor) break;
      cursor = data.next_cursor;
    }
    return blocks;
  }
}

export type NotionSyncConfig = {
  client: NotionClient;
  databaseId: string;
};

export function createNotionConfigFromEnv(env = process.env): NotionSyncConfig | null {
  const apiKey = env.NOTION_API_KEY?.trim();
  const databaseId = env.NOTION_DATABASE_ID?.trim();
  if (!apiKey || !databaseId) return null;
  return { client: new HttpNotionClient(apiKey), databaseId };
}

function createdLocalDate(iso: string): string {
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime()) ? localDate(new Date()) : localDate(parsed);
}

const activeFlushes = new WeakMap<Database, Promise<{ pushed: number; failed: number }>>();

// Flushes pending/failed outbound queue items to Notion, serialized per database so two concurrent
// captures or a manual Sync now never push the same queued item twice.
export function flushNotionQueue(db: Database, config: NotionSyncConfig): Promise<{ pushed: number; failed: number }> {
  const prev = activeFlushes.get(db) ?? Promise.resolve({ pushed: 0, failed: 0 });
  const run = prev
    .catch(() => ({ pushed: 0, failed: 0 }))
    .then(async () => {
      const pending = claimPendingNotionQueue(db);
      let pushed = 0;
      let failed = 0;
      for (const item of pending) {
        try {
          await pushQueueItem(config, item);
          markNotionQueueSynced(db, item.id);
          pushed++;
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          markNotionQueueFailed(db, item.id, msg);
          setNotionSyncState(db, "last_error", msg);
          failed++;
        }
      }
      if (failed === 0 && pushed > 0) setNotionSyncState(db, "last_error", "");
      return { pushed, failed };
    });
  activeFlushes.set(db, run);
  return run;
}

async function pushQueueItem(config: NotionSyncConfig, item: NotionQueueItem): Promise<void> {
  const existing = await config.client.findDatabasePageByTitle(config.databaseId, item.title);
  if (item.kind === "create_note") {
    if (!existing) {
      await config.client.createDatabasePage({
        databaseId: config.databaseId,
        title: item.title,
        type: "Note",
        date: item.note_date,
        ...(item.text ? { initialLine: item.text } : {}),
      });
    } else if (item.text) {
      await config.client.appendLineBlock(existing.id, item.text);
    }
    return;
  }

  const pageType: "Daily" | "Note" = item.kind === "append_daily" ? "Daily" : "Note";
  if (!existing) {
    await config.client.createDatabasePage({
      databaseId: config.databaseId,
      title: item.title,
      type: pageType,
      date: item.note_date,
      initialLine: item.text,
    });
  } else {
    await config.client.appendLineBlock(existing.id, item.text);
  }
}

// Pulls all newly updated Notion pages shared with the integration into SQLite + the search index.
export async function pullNotionPages(db: Database, config: NotionSyncConfig): Promise<{ pulled: number }> {
  const since = getNotionSyncState(db, "last_pulled_cursor");
  const summaries = await config.client.searchSharedPages(since);
  let newestEdited = since ?? "";
  let pulled = 0;
  for (const summary of summaries) {
    const blocks = await config.client.getPageBlocks(summary.notionId);
    const content = blocksToMarkdown(summary.title, blocks);
    const noteId = `notion:${summary.notionId}`;
    upsertNotionPage(db, {
      notionId: summary.notionId,
      noteId,
      title: summary.title,
      url: summary.url,
      createdDate: createdLocalDate(summary.createdTime),
      lastEditedTime: summary.lastEditedTime,
      content,
    });
    indexNote(db, noteId, content);
    if (summary.lastEditedTime > newestEdited) newestEdited = summary.lastEditedTime;
    pulled++;
  }
  const nowIso = new Date().toISOString();
  setNotionSyncState(db, "last_pull_at", nowIso);
  if (newestEdited) setNotionSyncState(db, "last_pulled_cursor", newestEdited);
  setNotionSyncState(db, "last_error", "");
  return { pulled };
}

export async function runFullNotionSync(
  db: Database,
  config: NotionSyncConfig,
): Promise<{ pushed: number; failed: number; pulled: number; status: NotionSyncStatus }> {
  const out = await flushNotionQueue(db, config);
  let pulled = 0;
  try {
    pulled = (await pullNotionPages(db, config)).pulled;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setNotionSyncState(db, "last_error", msg);
  }
  return { pushed: out.pushed, failed: out.failed, pulled, status: getNotionSyncSummary(db, true) };
}
