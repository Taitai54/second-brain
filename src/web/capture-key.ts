// When the capture key opens capture: a bare `n`, and never while a text field has focus.
// A structural check on the event, so it runs under bun test with no DOM.
export type CaptureKeyEvent = {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  target: { tagName?: string; isContentEditable?: boolean } | null;
};

const TEXT_FIELDS = ["INPUT", "TEXTAREA", "SELECT"];

export function opensCapture(e: CaptureKeyEvent): boolean {
  if (e.key !== "n" || e.ctrlKey || e.metaKey || e.altKey) return false;
  const t = e.target;
  if (t === null) return true;
  return !t.isContentEditable && !TEXT_FIELDS.includes(t.tagName ?? "");
}
