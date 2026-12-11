import { Hono } from "hono";
import type { Database } from "bun:sqlite";
import { countEvents } from "./db";
import { appendCapture, readDailyNote } from "./notes";

// The API. Every route the UI calls lives under /api. /health answers once the app can serve.
export function createApp(db: Database, dataDir: string): Hono {
  const app = new Hono();
  app.get("/health", (c) => c.text("ok"));
  app.get("/api/events/count", (c) => c.json(countEvents(db)));
  app.get("/api/today", (c) => c.json(readDailyNote(dataDir)));
  app.post("/api/captures", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const text = body !== null && typeof body === "object" ? (body as { text?: unknown }).text : undefined;
    const note = appendCapture(dataDir, text);
    if (note === null) return c.json({ error: "Nothing to save: the capture is empty." }, 400);
    return c.json(note, 201);
  });
  return app;
}
