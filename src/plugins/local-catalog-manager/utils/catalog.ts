// Write side only; the shared reader is src/_utils/local-catalog/catalog.ts.

import { LOCAL_ID_RANGE } from "../../../_utils/custom-source-id";

// Random, not max+1: another app adds random ids up to 2^40, so max+1 could
// leave the range the source packs into seanime's mediaId.
export function randomLocalId(
  taken: Set<number>,
  rand: () => number = Math.random,
): number {
  for (;;) {
    const id = 1 + Math.floor(rand() * (LOCAL_ID_RANGE - 1));
    if (!taken.has(id)) return id;
  }
}

export function upsertEntry(
  entries: MangaCatalogEntry[],
  entry: MangaCatalogEntry,
): MangaCatalogEntry[] {
  const out = entries.filter((e) => e.id !== entry.id);
  out.push(entry);
  out.sort((a, b) => a.id - b.id);
  return out;
}

export function removeEntry(
  entries: MangaCatalogEntry[],
  id: number,
): MangaCatalogEntry[] {
  return entries.filter((e) => e.id !== id);
}

export function validateEntry(entry: MangaCatalogEntry): string | null {
  if (
    !Number.isInteger(entry.id) ||
    entry.id < 1 ||
    entry.id >= LOCAL_ID_RANGE
  ) {
    return "id must be a positive integer below 2^40";
  }
  const t = entry.title;
  const titleStr =
    t?.userPreferred || t?.english || t?.romaji || t?.native || "";
  if (titleStr.trim().length === 0) {
    return "title is required";
  }
  return null;
}
