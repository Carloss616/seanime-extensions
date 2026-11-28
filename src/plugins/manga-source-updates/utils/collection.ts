export function readingEntries(
  col: $app.Manga_Collection,
): $app.Manga_CollectionEntry[] {
  const out: $app.Manga_CollectionEntry[] = [];
  for (const list of col.lists ?? []) {
    if (String(list.status) !== "CURRENT") continue;
    for (const e of list.entries ?? []) {
      if (e?.media) out.push(e);
    }
  }
  return out;
}

export function stalestFirst<T>(
  entries: T[],
  scannedAt: (e: T) => number,
): T[] {
  return [...entries].sort((a, b) => scannedAt(a) - scannedAt(b));
}
