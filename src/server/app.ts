import { Hono } from "hono";
import type { Database } from "bun:sqlite";
import { EVENT_TYPES, countEvents, indexNote, rebuildNoteIndex, recordEvent, searchNotes } from "./db";
import {
  appendCapture,
  isOld,
  listNotes,
  localDate,
  noteCreatedDate,
  notePreview,
  pickResurfaced,
  readDailyNote,
  readNote,
  type DailyNote,
  type ResurfaceCandidate,
} from "./notes";

// The API. Every route the UI calls lives under /api. /health answers once the app can serve.
// Creating it rebuilds the search index from the note files, so edits made while it was stopped are found.
export function createApp(db: Database, dataDir: string): Hono {
  rebuildNoteIndex(db, listNotes(dataDir));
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
    try {
      indexNote(db, note.date, note.content);
    } catch (e) {
      console.error("search index not updated", e);
    }
    return c.json(note, 201);
  });
  app.get("/api/search", (c) => c.json(searchNotes(db, c.req.query("q") ?? "")));
  app.get("/api/resurface", (c) => {
    const today = localDate(new Date());
    const oldNotes: ResurfaceCandidate[] = [];
    for (const note of listNotes(dataDir)) {
      const created = noteCreatedDate(note.id);
      if (created !== null && isOld(created, today)) {
        oldNotes.push({ id: note.id, created, preview: notePreview(note.content), source: "local" });
      }
    }
    return c.json({ date: today, totalOld: oldNotes.length, notes: pickResurfaced(oldNotes, today, 3) });
  });
  // Opening a note. The only route that records an open: opening an old note counts toward old_opened.
  app.get("/api/notes/:id", (c) => {
    const id = c.req.param("id");
    let note;
    try {
      note = readNote(dataDir, id);
    } catch (e) {
      console.error("note read failed", e);
      return c.json({ error: `Could not open the note: ${e instanceof Error ? e.message : e}` }, 500);
    }
    if (note === null) return c.json({ error: `No note named ${id}.` }, 404);
    const today = localDate(new Date());
    const created = noteCreatedDate(note.id);
    if (created !== null && isOld(created, today)) {
      try {
        recordEvent(db, EVENT_TYPES.old_opened, { noteId: note.id, localDate: today });
      } catch (e) {
        console.error(`${EVENT_TYPES.old_opened} event not recorded`, e);
      }
    }
    return c.json(note);
  });
  return app;
}
