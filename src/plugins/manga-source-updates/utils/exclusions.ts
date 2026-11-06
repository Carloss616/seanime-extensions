import type { ExcludedRecord, PinRecord } from "./types";

export type ExcludedMap = Record<string, Record<string, ExcludedRecord>>;
export type PinnedMap = Record<string, Record<string, PinRecord>>;

// Tombstones, not deletes, so the clear propagates to other instances. Pins go
// too, or a pinned source would stay immune to the rediscovery's auto-exclude.
// Omit mediaId to clear every manga.
export function clearedExclusions(
  excluded: ExcludedMap,
  pinned: PinnedMap,
  mediaId: number | undefined,
  now: number,
): { excluded: ExcludedMap; pinned: PinnedMap } {
  const scopeKeys = mediaId == null ? Object.keys(excluded) : [String(mediaId)];
  const pinScopeKeys =
    mediaId == null ? Object.keys(pinned) : [String(mediaId)];

  const nextExcluded = { ...excluded };
  for (const key of scopeKeys) {
    const providers = nextExcluded[key];
    if (!providers) continue;
    const nextProviders: Record<string, ExcludedRecord> = { ...providers };
    for (const [pid, rec] of Object.entries(providers)) {
      if (rec.deletedAt == null) {
        nextProviders[pid] = { ...rec, updatedAt: now, deletedAt: now };
      }
    }
    nextExcluded[key] = nextProviders;
  }

  const nextPinned = { ...pinned };
  for (const key of pinScopeKeys) {
    const providers = nextPinned[key];
    if (!providers) continue;
    const nextProviders: Record<string, PinRecord> = { ...providers };
    for (const [pid, rec] of Object.entries(providers)) {
      if (rec.deletedAt == null) {
        nextProviders[pid] = { ...rec, updatedAt: now, deletedAt: now };
      }
    }
    nextPinned[key] = nextProviders;
  }

  return { excluded: nextExcluded, pinned: nextPinned };
}
