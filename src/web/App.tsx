import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DailyNote, Note } from "../server/notes";
import { opensCapture } from "./capture-key";

async function errorFrom(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : `Request failed (${res.status}).`;
}

type SearchResult = { id: string; line: string };

const fullWidth = { display: "block", width: "100%", boxSizing: "border-box", padding: "0.5rem", marginTop: "0.25rem" } as const;
const noteText = { whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: "inherit" } as const;

// The home screen: the capture box, search, and today's daily note or the note opened from a result.
// Press `n` to capture, Enter to save.
export function App() {
  const [note, setNote] = useState<DailyNote | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SearchResult[]>([]);
  const [open, setOpen] = useState<Note | null>(null);
  // Each search and each open takes a number; only the latest one's answer reaches the screen.
  const searchSeq = useRef(0);
  const openSeq = useRef(0);

  useEffect(() => {
    fetch("/api/today")
      .then(async (res) => {
        if (!res.ok) throw new Error(await errorFrom(res));
        const loaded = (await res.json()) as DailyNote;
        setNote((current) => current ?? loaded); // a capture that answered first is newer
      })
      .catch((e: unknown) => setError(`Could not load today's note: ${e instanceof Error ? e.message : e}`));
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
    } catch (err) {
      setError(`Could not save: ${err instanceof Error ? err.message : err}`);
    } finally {
      setSaving(false);
    }
  }

  async function search(value: string) {
    setQuery(value);
    const seq = ++searchSeq.current;
    const q = value.trim();
    if (q === "") {
      setResults([]);
      return;
    }
    try {
      const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`);
      if (!res.ok) throw new Error(await errorFrom(res));
      const found = (await res.json()) as SearchResult[];
      if (seq === searchSeq.current) setResults(found);
    } catch (err) {
      if (seq === searchSeq.current) setError(`Could not search: ${err instanceof Error ? err.message : err}`);
    }
  }

  async function openNote(id: string) {
    const seq = ++openSeq.current;
    try {
      const res = await fetch(`/api/notes/${encodeURIComponent(id)}`);
      if (!res.ok) throw new Error(await errorFrom(res));
      const opened = (await res.json()) as Note;
      if (seq === openSeq.current) {
        setOpen(opened);
        setError(null);
      }
    } catch (err) {
      if (seq === openSeq.current) setError(err instanceof Error ? err.message : String(err));
    }
  }

  return (
    <main style={{ fontFamily: "system-ui, sans-serif", maxWidth: 640, margin: "2rem auto", padding: "0 1rem" }}>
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
        <input id="search" type="search" value={query} onChange={(e) => void search(e.target.value)} autoComplete="off" style={fullWidth} />
      </div>
      {error && <p role="alert" style={{ color: "#b00020", overflowWrap: "anywhere" }}>{error}</p>}
      {query.trim() !== "" &&
        (results.length === 0 ? (
          <p>No notes contain “{query.trim()}”.</p>
        ) : (
          <ul style={{ listStyle: "none", padding: 0 }}>
            {results.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => void openNote(r.id)} style={{ ...fullWidth, textAlign: "left", overflowWrap: "anywhere" }}>
                  <strong>{r.id}</strong> {r.line}
                </button>
              </li>
            ))}
          </ul>
        ))}
      {open ? (
        <section>
          <h2>{open.id}</h2>
          <pre style={noteText}>{open.content}</pre>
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
            <pre style={noteText}>{note.content}</pre>
          )}
        </section>
      )}
    </main>
  );
}
