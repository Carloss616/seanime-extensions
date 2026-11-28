export type AutoBadKind = "not-matched" | "error-found" | "outdated";

export type ResultKind = AutoBadKind | "new" | "up-to-date" | "all-excluded";

export type ExcludeReason = AutoBadKind | "bad-numbering" | "other";

// Epoch ms. A tombstone (`deletedAt`) is kept so the delete propagates across
// instances; live means `deletedAt == null` ($storage turns undefined to null).
export interface TimestampMeta {
  updatedAt: number;
  deletedAt?: number;
}

export interface ExcludedRecord extends TimestampMeta {
  reason: ExcludeReason;
}

// Presence = pinned.
export type PinRecord = TimestampMeta;

// The instance-invariant half of a digest row, the only part synced (see
// DIGEST_WIRE_FIELDS in sync.ts).
export interface DigestWire extends TimestampMeta {
  title: string;
  cover?: string;
}

// Everything past DigestWire is per-device (derived from this instance's
// providers + probes + exclusions) and never synced; reconcileInactiveProviders
// recomputes it from the synced `probes`.
export interface StoredResult extends DigestWire {
  // Not synced: AniList already syncs progress, and it changes on every read.
  read: number;
  latest: number;
  sources: number; // matched, non-excluded
  newSources?: number; // of those, with unread chapters: the M in "+N · M"
  kind: ResultKind;
  // Kept off the wire: it bumps every scan, `updatedAt` only on synced edits.
  lastScannedAt?: number;
}

export type ResultRowMedia = Pick<StoredResult, "title" | "cover">;

export interface MangaResult extends StoredResult {
  mediaId: number;
  isNew: boolean;
  fromCache: boolean;
}

export interface ProviderProbe extends TimestampMeta {
  provider: string;
  providerName: string;
  latest: number;
  count: number;
  matched: boolean; // returned chapters
  errored: boolean; // fetch threw, vs. simply no match
  // Device-local like the errored probe itself, so it never reaches the gist.
  error?: string;
}

export type ProbeMap = Record<string, ProviderProbe>;
