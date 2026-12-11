import { Hono } from "hono";
import type { Database } from "bun:sqlite";
import { EVENT_TYPES, countEvents, recordEvent } from "./db";
import { appendCapture, readDailyNote, type DailyNote } from "./notes";

// The API. Every route the UI calls lives under /api. /health answers once the app can serve.
export function createApp(db: Database, dataDir: string): Hono {
  const app = new Hono();
  app.get("/health", (c) => c.text("ok"));
  app.get("/api/events/count", (c) => c.json(countEvents(db)));
  app.get("/api/today", (c) => c.json(readDailyNote(dataDir)));
  app.post("/api/captures", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const text = body !== null && typeof body === "object" ? (body as { text?: unknown }).text : undefined;
    let note: DailyNote | null;
    try {
      note = appendCapture(dataDir, text);
    } catch (e) {
      console.error("capture save failed", e);
      return c.json({ error: `Could not save the capture: ${e instanceof Error ? e.message : e}` }, 500);
    }
    if (note === null) return c.json({ error: "Nothing to save: the capture is empty." }, 400);
    // The capture is saved; a failed event must not report it as failed, or a retry would save it twice.
    try {
      recordEvent(db, EVENT_TYPES.captured, { noteId: note.date, localDate: note.date });
    } catch (e) {
      console.error(`${EVENT_TYPES.captured} event not recorded`, e);
    }
    return c.json(note, 201);
  });
  return app;
}
