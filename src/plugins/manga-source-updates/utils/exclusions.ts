import { classify, isBadKind } from "./classify";
import { AUTO_RECHECK_DAYS } from "./constants";
import { isLive } from "./store";
import type { ExcludedRecord, PinRecord, ProviderProbe } from "./types";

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

const DAY_MS = 86_400_000;

const recheckDue = (rec: ExcludedRecord, now: number) =>
  now - rec.updatedAt >= AUTO_RECHECK_DAYS * DAY_MS;

// One manga's maps, read fresh by the caller: a snapshot from the scan's start
// would clobber exclusions made while it ran, or synced in meanwhile.
export function judgeProbe(
  excluded: Record<string, ExcludedRecord>,
  pinned: Record<string, PinRecord>,
  probe: ProviderProbe,
  prev: ProviderProbe | undefined,
  read: number,
  gap: number,
  now: number,
): ExcludedRecord | undefined {
  const pid = probe.provider;
  if (isLive(pinned[pid])) return undefined;
  const kind = classify(read, probe.latest, probe.count, probe.errored, gap);
  const rec = excluded[pid];
  if (isLive(rec)) {
    if (!recheckDue(rec, now)) return undefined;
    return isBadKind(kind)
      ? { reason: kind, updatedAt: now }
      : { ...rec, updatedAt: now, deletedAt: now };
  }
  if (!isBadKind(kind)) return undefined;
  // One failure may be the network; only a repeat says the source is broken.
  if (kind === "error-found" && !prev?.errored) return undefined;
  return { reason: kind, updatedAt: now };
}

export function expiredAutoExclusions(
  excluded: Record<string, ExcludedRecord>,
  pinned: Record<string, PinRecord>,
  now: number,
): string[] {
  return Object.entries(excluded)
    .filter(
      ([pid, rec]) =>
        isLive(rec) && !isLive(pinned[pid]) && recheckDue(rec, now),
    )
    .map(([pid]) => pid)
    .sort();
}
