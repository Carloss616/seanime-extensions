// The manual-match panel shows either "Current mapping: <id>" or
// "No manual match"; its nested confirm dialog is separate.

/** `null` = still loading / not the main panel body yet. */
export function mappingSigFromHtml(html: string): string | null {
  const h = html.toLowerCase();
  if (h.includes("no manual match")) return "none";
  const m = /current mapping:\s*<span[^>]*>([^<]*)<\/span>/i.exec(html);
  if (m) {
    const id = m[1].trim();
    return id || "empty";
  }
  if (h.includes("current mapping:")) return "present";
  return null;
}

/** Nested "Are you sure…" confirm — not the mapping-status panel. */
export function isManualMatchConfirmDialog(html: string): boolean {
  const h = html.toLowerCase();
  return h.includes("are you sure") && !h.includes("current mapping:");
}
