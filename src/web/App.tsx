import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DailyNote, Note } from "../server/notes";
import { opensCapture } from "./capture-key";

async function errorFrom(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : `Request failed (${res.status}).`;
}

type SearchResult = { id: string; line: string; title?: string; source?: "local" | "notion"; url?: string };
type OpenNote = Note & { title?: string; source?: "local" | "notion"; url?: string };
type ResurfacedItem = { id: string; title?: string; created: string; preview: string; source?: "local" | "notion"; url?: string };
type ResurfacedResponse = { date: string; totalOld: number; notes: ResurfacedItem[] };
type NotionStatus = {
  configured: boolean;
  pending: number;
  synced: number;
  failed: number;
  pageCount: number;
  lastPullAt: string | null;
  lastError: string | null;
};
// The answer to one query: its results, or why the search failed.
type Found = { q: string } & ({ results: SearchResult[] } | { error: string });

const fullWidth = { display: "block", width: "100%", boxSizing: "border-box", padding: "0.5rem", marginTop: "0.25rem" } as const;
const noteText = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: "inherit" } as const;
const linkButton = {
  display: "inline",
  padding: 0,
  border: "none",
  background: "none",
  color: "#0b57d0",
  textDecoration: "underline",
  cursor: "pointer",
  font: "inherit",
} as const;

function renderWithLinks(content: string, onFollow: (title: string) => void) {
  const parts = content.split(/(\[\[[^\[\]\r\n]+\]\])/g);
  return parts.map((part, i) => {
    if (part.startsWith("[[") && part.endsWith("]]") && part.length > 4) {
      const title = part.slice(2, -2);
      return (
        <button key={i} type="button" data-wikilink={title} onClick={() => onFollow(title)} style={linkButton}>
          {part}
        </button>
      );
    }
    return part;
  });
}

// The home screen: the capture box, search, and today's daily note or the note opened from a result.
// Press `n` to capture, Enter to save.
export function App() {
  const [note, setNote] = useState<DailyNote | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found | null>(null);
  const [open, setOpen] = useState<OpenNote | null>(null);
  const [backlinks, setBacklinks] = useState<string[]>([]);
  const [noteCapture, setNoteCapture] = useState("");
  const [noteSaving, setNoteSaving] = useState(false);
  const [showNewNote, setShowNewNote] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [resurfaced, setResurfaced] = useState<ResurfacedResponse | null>(null);
  const [notionStatus, setNotionStatus] = useState<NotionStatus | null>(null);
  const [syncingNotion, setSyncingNotion] = useState(false);
  const [syncVersion, setSyncVersion] = useState(0);
  const openHeading = useRef<HTMLHeadingElement>(null);
  // Each open takes a number; only the latest one's answer reaches the screen.
  const openSeq = useRef(0);

  async function refreshNotionStatus() {
    try {
      const res = await fetch("/api/notion/status");
      if (res.ok) setNotionStatus((await res.json()) as NotionStatus);
    } catch {
      // ignore transient status poll failures
    }
  }

  async function refreshResurfaced() {
    try {
      const res = await fetch("/api/resurface");
      if (!res.ok) throw new Error(await errorFrom(res));
      setResurfaced((await res.json()) as ResurfacedResponse);
    } catch (e: unknown) {
      setError(`Could not load resurfaced notes: ${e instanceof Error ? e.message : e}`);
    }
  }

  useEffect(() => {
    fetch("/api/today")
      .then(async (res) => {
        if (!res.ok) throw new Error(await errorFrom(res));
        const loaded = (await res.json()) as DailyNote;
        setNote((current) => current ?? loaded); // a capture that answered first is newer
      })
      .catch((e: unknown) => setError(`Could not load today's note: ${e instanceof Error ? e.message : e}`));
    void refreshResurfaced();
    void refreshNotionStatus();
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (opensCapture({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, target: e.target as HTMLElement | null })) {
        e.preventDefault(); // don't type the `n` that opened capture
        inputRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const res = await fetch("/api/captures", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text }),
      });
      if (!res.ok) {
        setError(await errorFrom(res));
        return;
      }
      setNote((await res.json()) as DailyNote);
      setText("");
      setError(null);
      openSeq.current++;
      setOpen(null); // show today's note, where the thought went
      if (notionStatus?.configured) void refreshNotionStatus();
    } catch (err) {
      setError(`Could not save: ${err instanceof Error ? err.message : err}`);
    } finally {
      setSaving(false);
    }
  }

  // Search runs for each query, and again when today's note changes, so a capture that matches
  // shows up in the results. Only the latest run's answer is kept.
  useEffect(() => {
    const q = query.trim();
    if (q === "") return;
    let latest = true;
    fetch(`/api/search?q=${encodeURIComponent(q)}`)
      .then(async (res) => {
        if (!res.ok) throw new Error(await errorFrom(res));
        const results = (await res.json()) as SearchResult[];
        if (latest) setFound({ q, results });
      })
      .catch((e: unknown) => {
        if (latest) setFound({ q, error: `Could not search: ${e instanceof Error ? e.message : e}` });
      });
    return () => {
      latest = false;
    };
  }, [query, note, syncVersion]);

  // An opened note can be far below a long result list: bring it to the top of the view, with focus.
  useEffect(() => {
    if (!open) return;
    openHeading.current?.focus({ preventScroll: true });
    openHeading.current?.scrollIntoView({ block: "start" });
  }, [open]);

  // Load backlinks whenever the visible note (open note or today's note) changes.
  const activeNoteId = open?.id ?? note?.date ?? null;
  useEffect(() => {
    if (!activeNoteId) {
      setBacklinks([]);
      return;
    }
    let latest = true;
    fetch(`/api/notes/${encodeURIComponent(activeNoteId)}/backlinks`)
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as { backlinks: string[] };
        if (latest) setBacklinks(data.backlinks);
      })
      .catch(() => {});
    return () => {
      latest = false;
    };
  }, [activeNoteId, note, open]);

  async function openNote(id: string) {
    const seq = ++openSeq.current;
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(await errorFrom(res));
      const opened = (await res.json()) as OpenNote;
      if (seq === openSeq.current) {
        setOpen(opened);
        setNoteCapture("");
        setError(null);
      }
    } catch (err) {
      if (seq === openSeq.current) setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function syncNotionNow() {
    if (syncingNotion) return;
    setSyncingNotion(true);
    try {
      const res = await fetch("/api/notion/sync", { method: "POST" });
      if (!res.ok) {
        setError(await errorFrom(res));
        return;
      }
      const data = (await res.json()) as { status: NotionStatus };
      setNotionStatus(data.status);
      setError(null);
      setSyncVersion((v) => v + 1);
      await refreshResurfaced();
    } catch (err) {
      setError(`Could not sync Notion: ${err instanceof Error ? err.message : err}`);
    } finally {
      setSyncingNotion(false);
    }
  }

  async function createNewNote(e: FormEvent) {
    e.preventDefault();
    if (noteSaving) return;
    setNoteSaving(true);
    try {
      const res = await fetch("/api/notes/new", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: newTitle, text: newBody }),
      });
      if (!res.ok) {
        setError(await errorFrom(res));
        return;
      }
      const created = (await res.json()) as OpenNote & { backlinks: string[] };
      openSeq.current++;
      setOpen({ id: created.id, content: created.content });
      setBacklinks(created.backlinks);
      setNewTitle("");
      setNewBody("");
      setShowNewNote(false);
      setError(null);
      setSyncVersion((v) => v + 1);
      if (notionStatus?.configured) void refreshNotionStatus();
    } catch (err) {
      setError(`Could not create note: ${err instanceof Error ? err.message : err}`);
    } finally {
      setNoteSaving(false);
    }
  }

  async function followLink(title: string) {
    const seq = ++openSeq.current;
    try {
      const res = await fetch("/api/notes/link", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (!res.ok) throw new Error(await errorFrom(res));
      const data = (await res.json()) as Note & { backlinks: string[] };
      if (seq === openSeq.current) {
        setOpen({ id: data.id, content: data.content });
        setBacklinks(data.backlinks);
        setNoteCapture("");
        setError(null);
      }
    } catch (err) {
      if (seq === openSeq.current) setError(err instanceof Error ? err.message : String(err));
    }
  }

  async function submitToOpenNote(e: FormEvent) {
    e.preventDefault();
    if (!open || noteSaving) return;
    setNoteSaving(true);
    try {
      const res = await fetch("/api/captures", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: noteCapture, noteId: open.id }),
      });
      if (!res.ok) {
        setError(await errorFrom(res));
        return;
      }
      const saved = (await res.json()) as { id?: string; date: string; content: string };
      const savedId = saved.id ?? saved.date;
      setOpen({ id: savedId, content: saved.content });
      if (note && savedId === note.date) setNote({ date: note.date, content: saved.content });
      setNoteCapture("");
      setError(null);
    } catch (err) {
      setError(`Could not save: ${err instanceof Error ? err.message : err}`);
    } finally {
      setNoteSaving(false);
    }
  }

  // Only the current query's own answer is shown; until it arrives, nothing is.
  const shown = found !== null && found.q === query.trim() ? found : null;

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 640, margin: "2rem auto", padding: "0 1rem" }}>
      {notionStatus?.configured && (
        <div
          aria-label="Notion sync"
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            justifyContent: "space-between",
            gap: "0.5rem",
            padding: "0.5rem 0.75rem",
            marginBottom: "1rem",
            background: "#f6f8fa",
            border: "1px solid #ddd",
            borderRadius: 6,
            fontSize: "0.9rem",
          }}
        >
          <span>
            <strong>Notion:</strong>{" "}
            {syncingNotion
              ? "Syncing…"
              : notionStatus.failed > 0 || notionStatus.lastError
                ? `Error (${notionStatus.failed} failed)`
                : notionStatus.pending > 0
                  ? `${notionStatus.pending} pending`
                  : `Synced (${notionStatus.pageCount} ${notionStatus.pageCount === 1 ? "page" : "pages"})`}
          </span>
          <button type="button" onClick={() => void syncNotionNow()} disabled={syncingNotion}>
            {syncingNotion ? "Syncing…" : "Sync now"}
          </button>
        </div>
      )}
      <form onSubmit={submit}>
        <label htmlFor="capture">Capture</label>
        <input
          id="capture"
          ref={inputRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          readOnly={saving} // one thought per save: nothing typed mid-save can join the submitted text
          placeholder="Press n to capture, Enter to save"
          autoComplete="off"
          style={fullWidth}
        />
      </form>
      <div style={{ marginTop: "1rem" }}>
        <label htmlFor="search">Search</label>
        <input id="search" type="search" value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" style={fullWidth} />
      </div>
      <div style={{ marginTop: "0.75rem" }}>
        <button type="button" onClick={() => setShowNewNote((v) => !v)}>
          {showNewNote ? "Cancel new note" : "+ New note"}
        </button>
        {showNewNote && (
          <form onSubmit={createNewNote} style={{ marginTop: "0.5rem", padding: "0.75rem", border: "1px solid #ddd", borderRadius: 6 }}>
            <label htmlFor="new-note-title">Note title</label>
            <input
              id="new-note-title"
              value={newTitle}
              onChange={(e) => setNewTitle(e.target.value)}
              placeholder="Title (syncs to Notion when configured)"
              autoComplete="off"
              style={fullWidth}
            />
            <label htmlFor="new-note-body" style={{ display: "block", marginTop: "0.5rem" }}>
              First thought (optional)
            </label>
            <input
              id="new-note-body"
              value={newBody}
              onChange={(e) => setNewBody(e.target.value)}
              placeholder="Optional first line"
              autoComplete="off"
              style={fullWidth}
            />
            <button type="submit" disabled={noteSaving} style={{ marginTop: "0.5rem" }}>
              Create note
            </button>
          </form>
        )}
      </div>
      {error && <p role="alert" style={{ color: "#b00020", overflowWrap: "anywhere" }}>{error}</p>}
      {shown &&
        ("error" in shown ? (
          <p role="alert" style={{ color: "#b00020", overflowWrap: "anywhere" }}>{shown.error}</p>
        ) : shown.results.length === 0 ? (
          <p>No notes contain “{shown.q}”.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0 }}>
            {shown.results.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => void openNote(r.id)} style={{ ...fullWidth, textAlign: "left", overflowWrap: "anywhere" }}>
                  <strong>{r.title ?? r.id}</strong>
                  {r.source === "notion" ? " [Notion]" : ""} {r.line}
                </button>
              </li>
            ))}
          </ul>
        ))}
      {open ? (
        <section>
          <h2 ref={openHeading} tabIndex={-1}>
            {open.title ?? open.id}
          </h2>
          {open.source === "notion" && open.url && (
            <p style={{ marginTop: "0.25rem" }}>
              <span>[Notion] </span>
              <a href={open.url} target="_blank" rel="noopener noreferrer">
                Open in Notion ↗
              </a>
            </p>
          )}
          <pre style={noteText}>{renderWithLinks(open.content, (t) => void followLink(t))}</pre>
          {open.source !== "notion" && (
            <form onSubmit={submitToOpenNote} style={{ marginTop: "0.75rem", marginBottom: "0.75rem" }}>
              <label htmlFor="note-capture">Add to {open.id}</label>
              <input
                id="note-capture"
                value={noteCapture}
                onChange={(e) => setNoteCapture(e.target.value)}
                readOnly={noteSaving}
                placeholder={`Append a line to ${open.id}, Enter to save`}
                autoComplete="off"
                style={fullWidth}
              />
            </form>
          )}
          {backlinks.length > 0 && (
            <div aria-label="Backlinks" style={{ marginTop: "1rem", marginBottom: "1rem" }}>
              <h3>Backlinks</h3>
              <div role="list" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                {backlinks.map((fromId) => (
                  <div key={fromId} role="listitem">
                    <button
                      type="button"
                      data-backlink-id={fromId}
                      onClick={() => void openNote(fromId)}
                      style={{ ...fullWidth, textAlign: "left" }}
                    >
                      {fromId}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => {
              openSeq.current++;
              setOpen(null);
            }}
          >
            Back to today
          </button>
        </section>
      ) : note && (
        <section>
          <h2>{note.date}</h2>
          {note.content === "" ? (
            <p>Nothing captured today yet.</p>
          ) : (
            <pre style={noteText}>{renderWithLinks(note.content, (t) => void followLink(t))}</pre>
          )}
          {backlinks.length > 0 && (
            <div aria-label="Backlinks" style={{ marginTop: "1rem" }}>
              <h3>Backlinks</h3>
              <div role="list" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                {backlinks.map((fromId) => (
                  <div key={fromId} role="listitem">
                    <button
                      type="button"
                      data-backlink-id={fromId}
                      onClick={() => void openNote(fromId)}
                      style={{ ...fullWidth, textAlign: "left" }}
                    >
                      {fromId}
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      )}
      {!open && resurfaced && (
        <section aria-label="Resurfaced notes" style={{ marginTop: "1.5rem", borderTop: "1px solid #ddd", paddingTop: "1rem" }}>
          <h2>Resurfaced</h2>
          {resurfaced.notes.length === 0 ? (
            <p>No notes older than 7 days to resurface yet.</p>
          ) : (
            <>
              {resurfaced.notes.length < 3 && (
                <p>
                  Showing {resurfaced.notes.length} of 3 ({resurfaced.totalOld} {resurfaced.totalOld === 1 ? "note" : "notes"} older than 7 days so far).
                </p>
              )}
              <div role="list" style={{ display: "flex", flexDirection: "column", gap: "0.25rem" }}>
                {resurfaced.notes.map((r) => (
                  <div key={r.id} role="listitem">
                    <button
                      type="button"
                      data-resurfaced-id={r.id}
                      onClick={() => void openNote(r.id)}
                      style={{ ...fullWidth, textAlign: "left", overflowWrap: "anywhere" }}
                    >
                      <strong>{r.title ?? r.id}</strong>
                      {r.source === "notion" ? " [Notion]" : ""} {r.preview}
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </section>
      )}
    </main>
  );
}
