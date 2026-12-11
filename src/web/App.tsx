import { useEffect, useRef, useState, type FormEvent } from "react";
import type { DailyNote } from "../server/notes";
import { opensCapture } from "./capture-key";

async function errorFrom(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : `Request failed (${res.status}).`;
}

// The home screen: today's daily note with the capture box. Press `n` to capture, Enter to save.
export function App() {
  const [note, setNote] = useState<DailyNote | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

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
    } catch (err) {
      setError(`Could not save: ${err instanceof Error ? err.message : err}`);
    } finally {
      setSaving(false);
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
          style={{ display: "block", width: "100%", boxSizing: "border-box", padding: "0.5rem", marginTop: "0.25rem" }}
        />
      </form>
      {error && <p role="alert" style={{ color: "#b00020", overflowWrap: "anywhere" }}>{error}</p>}
      {note && (
        <section>
          <h2>{note.date}</h2>
          {note.content === "" ? (
            <p>Nothing captured today yet.</p>
          ) : (
            <pre style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", fontFamily: "inherit" }}>{note.content}</pre>
          )}
        </section>
      )}
    </main>
  );
}
