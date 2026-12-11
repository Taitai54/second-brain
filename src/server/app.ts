import { Hono } from "hono";
import type { Database } from "bun:sqlite";
import {
  EVENT_TYPES,
  countEvents,
  getBacklinks,
  getNoteCreatedDate,
  indexNote,
  indexNoteLinks,
  rebuildNoteIndex,
  rebuildNoteLinks,
  recordEvent,
  recordNoteCreated,
  searchNotes,
} from "./db";
import {
  appendCapture,
  appendToNote,
  extractWikiLinks,
  isOld,
  listNotes,
  localDate,
  normalizeCapture,
  noteCreatedDate,
  notePreview,
  openOrCreateTitledNote,
  pickResurfaced,
  readDailyNote,
  readNote,
  type DailyNote,
  type ResurfaceCandidate,
} from "./notes";

function resolveCreatedDate(db: Database, id: string): string | null {
  return noteCreatedDate(id) ?? getNoteCreatedDate(db, id);
}

// The API. Every route the UI calls lives under /api. /health answers once the app can serve.
// Creating it rebuilds the search and link indexes from the note files, so edits made while it was stopped are found.
export function createApp(db: Database, dataDir: string): Hono {
  const initialNotes = listNotes(dataDir);
  rebuildNoteIndex(db, initialNotes);
  rebuildNoteLinks(
    db,
    initialNotes.map((n) => ({ id: n.id, links: extractWikiLinks(n.content) })),
  );
  const app = new Hono();
  app.get("/health", (c) => c.text("ok"));
  app.get("/api/events/count", (c) => c.json(countEvents(db)));
  app.get("/api/today", (c) => c.json(readDailyNote(dataDir)));
  app.post("/api/captures", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const text = body !== null && typeof body === "object" ? (body as { text?: unknown }).text : undefined;
    const rawNoteId = body !== null && typeof body === "object" ? (body as { noteId?: unknown }).noteId : undefined;
    const targetNoteId = typeof rawNoteId === "string" && rawNoteId.trim() !== "" ? rawNoteId : null;
    const now = new Date();
    const today = localDate(now);

    if (targetNoteId !== null && targetNoteId !== today) {
      if (normalizeCapture(text) === null) return c.json({ error: "Nothing to save: the capture is empty." }, 400);
      let updated;
      try {
        updated = appendToNote(dataDir, targetNoteId, text, now);
      } catch (e) {
        console.error("capture save failed", e);
        return c.json({ error: `Could not save the capture: ${e instanceof Error ? e.message : e}` }, 500);
      }
      if (updated === null) return c.json({ error: `No note named ${targetNoteId}.` }, 404);
      try {
        recordEvent(db, EVENT_TYPES.captured, { noteId: updated.id, localDate: today }, now);
      } catch (e) {
        console.error(`${EVENT_TYPES.captured} event not recorded`, e);
      }
      try {
        indexNote(db, updated.id, updated.content);
        indexNoteLinks(db, updated.id, extractWikiLinks(updated.content));
      } catch (e) {
        console.error("search or link index not updated", e);
      }
      return c.json({ id: updated.id, date: today, content: updated.content }, 201);
    }

    let note: DailyNote | null;
    try {
      note = appendCapture(dataDir, text, now);
    } catch (e) {
      console.error("capture save failed", e);
      return c.json({ error: `Could not save the capture: ${e instanceof Error ? e.message : e}` }, 500);
    }
    if (note === null) return c.json({ error: "Nothing to save: the capture is empty." }, 400);
    // The capture is saved; a failed event must not report it as failed, or a retry would save it twice.
    try {
      recordEvent(db, EVENT_TYPES.captured, { noteId: note.date, localDate: note.date }, now);
    } catch (e) {
      console.error(`${EVENT_TYPES.captured} event not recorded`, e);
    }
    try {
      indexNote(db, note.date, note.content);
      indexNoteLinks(db, note.date, extractWikiLinks(note.content));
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
      const created = resolveCreatedDate(db, note.id);
      if (created !== null && isOld(created, today)) {
        oldNotes.push({ id: note.id, created, preview: notePreview(note.content), source: "local" });
      }
    }
    return c.json({ date: today, totalOld: oldNotes.length, notes: pickResurfaced(oldNotes, today, 3) });
  });
  // Following a [[Title]] link: opens the note, creating an empty markdown file if it doesn't exist yet.
  app.post("/api/notes/link", async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const title = body !== null && typeof body === "object" ? (body as { title?: unknown }).title : undefined;
    if (typeof title !== "string") return c.json({ error: "A link title is required." }, 400);
    let opened;
    try {
      opened = openOrCreateTitledNote(dataDir, title);
    } catch (e) {
      console.error("link note open/create failed", e);
      return c.json({ error: `Could not open linked note: ${e instanceof Error ? e.message : e}` }, 500);
    }
    if (opened === null) return c.json({ error: "That link title cannot be used as a note name." }, 400);
    const today = localDate(new Date());
    if (opened.created) {
      try {
        if (noteCreatedDate(opened.note.id) === null) recordNoteCreated(db, opened.note.id, today);
        indexNote(db, opened.note.id, opened.note.content);
        indexNoteLinks(db, opened.note.id, extractWikiLinks(opened.note.content));
      } catch (e) {
        console.error("new linked note metadata/index not recorded", e);
      }
    } else {
      const created = resolveCreatedDate(db, opened.note.id);
      if (created !== null && isOld(created, today)) {
        try {
          recordEvent(db, EVENT_TYPES.old_opened, { noteId: opened.note.id, localDate: today });
        } catch (e) {
          console.error(`${EVENT_TYPES.old_opened} event not recorded`, e);
        }
      }
    }
    return c.json({ ...opened.note, created: opened.created, backlinks: getBacklinks(db, opened.note.id) }, opened.created ? 201 : 200);
  });
  app.get("/api/notes/:id/backlinks", (c) => {
    const id = c.req.param("id");
    return c.json({ id, backlinks: getBacklinks(db, id) });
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
    const created = resolveCreatedDate(db, note.id);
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
