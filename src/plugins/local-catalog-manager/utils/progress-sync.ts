import {
  decodeExtId,
  isCustomSourceId,
} from "../../../_utils/custom-source-id";
import type { GistClient } from "../../../_utils/gist/client";
import { readGistFile } from "../../../_utils/local-catalog/files";
import {
  mergeProgress,
  parseProgress,
  serializeProgress,
} from "../../../_utils/local-catalog/progress";
import {
  assertWritable,
  PROGRESS_VERSION,
} from "../../../_utils/local-catalog/version";
import { createLogger } from "../../../_utils/logger";

const log = createLogger();

export interface ApplyDeps {
  updateEntry: (
    mediaId: number,
    status: $app.AL_MediaListStatus | undefined,
    scoreRaw: number | undefined,
    progress: number | undefined,
    startedAt?: { year?: number; month?: number; day?: number } | undefined,
    completedAt?: { year?: number; month?: number; day?: number } | undefined,
  ) => void;
  mediaIdByLocalId: Map<number, number>;
  // Unset when the caller can't tell: then no status-less entry is applied.
  inCollection?: (localId: number) => boolean;
}

export function applyRemote(
  merged: LocalProgress,
  local: LocalProgress,
  deps: ApplyDeps,
): { applied: number; skipped: number } {
  let applied = 0;
  let skipped = 0;
  for (const [localIdStr, entry] of Object.entries(merged.manga)) {
    if (!isLocalKey(localIdStr)) continue;
    // seanime's updateEntry creates a missing custom-source entry, listed as
    // Planning when it has no status.
    const known = deps.inCollection?.(Number(localIdStr)) ?? false;
    if (!canAddToSeanime(entry) && !known) continue;
    const before = local.manga[localIdStr];
    if (before && (before.updatedAt ?? 0) >= (entry.updatedAt ?? 0)) continue;
    const mediaId = deps.mediaIdByLocalId.get(Number(localIdStr));
    if (mediaId == null) {
      skipped++;
      log.warn(`orphan progress for localId ${localIdStr} (not in collection)`);
      continue;
    }
    // A created entry saves an unset score/progress as nil, which crashes
    // seanime's NewCollection; addMediaToCollection uses 0 too.
    deps.updateEntry(
      mediaId,
      entry.status,
      // updateEntry's scoreRaw takes the raw POINT_100 score we store.
      known ? entry.score : (entry.score ?? 0),
      known ? entry.progress : (entry.progress ?? 0),
      undefined,
      undefined,
    );
    applied++;
  }
  return { applied, skipped };
}

// Prefer `extId`: seanime omits siteUrl on some collection responses, so the
// siteUrl-prefix fallback misses those entries.
export function buildMediaIdLookup(
  collection: $app.Manga_Collection,
  prefix: string,
  decodeLocalId: (mediaId: number) => number,
  opts: { extId?: number } = {},
): Map<number, number> {
  const map = new Map<number, number>();
  const lists = collection.lists ?? [];
  for (const l of lists) {
    const entries = l.entries ?? [];
    for (const e of entries) {
      const mediaId = e.media?.id;
      if (typeof mediaId !== "number") continue;
      if (opts.extId != null) {
        if (!isCustomSourceId(mediaId)) continue;
        if (decodeExtId(mediaId) !== opts.extId) continue;
      } else {
        const siteUrl = e.media?.siteUrl;
        if (!siteUrl || siteUrl.indexOf(prefix) !== 0) continue;
      }
      map.set(decodeLocalId(mediaId), mediaId);
    }
  }
  return map;
}

export function detectOrphans(
  local: LocalProgress,
  catalogIds: Set<number>,
): number[] {
  const out: number[] = [];
  for (const key of Object.keys(local.manga)) {
    const n = Number(key);
    if (!Number.isFinite(n)) continue;
    if (!catalogIds.has(n)) out.push(n);
  }
  return out;
}

export function pruneOrphans(
  local: LocalProgress,
  orphans: number[],
  now: number,
): LocalProgress {
  const orphanSet = new Set(orphans.map(String));
  const cleaned: LocalProgress = {
    version: 1,
    updatedAt: now,
    manga: {},
    anime: local.anime ?? {},
  };
  for (const [k, v] of Object.entries(local.manga)) {
    // Copied so callers can mutate cleaned.manga without touching the input.
    if (!orphanSet.has(k)) cleaned.manga[k] = { ...v };
  }
  return cleaned;
}

// `<source>:<id>` keys belong to another app sharing the gist; they never map
// to a seanime entry, so the extension only carries them along.
export function isLocalKey(key: string): boolean {
  return Number.isFinite(Number(key));
}

// seanime's library needs a status, and another app may save an entry before
// it has one; adding it would make the hooks write a default status back.
export function canAddToSeanime(entry: MangaProgressEntry): boolean {
  return entry.status != null && String(entry.status) !== "";
}

// A drift resolved as "Local" still keeps another app's entries, newest copy
// wins: seanime never edits them, so the device's copy has no claim.
export function keepOtherAppsEntries(
  local: LocalProgress,
  remote: LocalProgress,
): LocalProgress {
  const manga = { ...local.manga };
  for (const [k, v] of Object.entries(remote.manga)) {
    if (isLocalKey(k)) continue;
    const mine = manga[k];
    if (!mine || (v.updatedAt ?? 0) > (mine.updatedAt ?? 0))
      manga[k] = { ...v };
  }
  return { ...local, manga };
}

// Throws when the gist can't be read: treating that as an empty file made the
// next PATCH drop every entry this device hadn't seen.
async function readRemote(
  client: GistClient,
  gistId: string,
  files: readonly string[],
): Promise<{ name: string; remote: LocalProgress; content: string }> {
  const { name, content } = await readGistFile(client, gistId, files);
  return { name, remote: parseProgress(content, log), content };
}

export async function pushProgress(
  client: GistClient,
  gistId: string,
  files: readonly string[],
  local: LocalProgress,
  now: number,
): Promise<LocalProgress> {
  const { name, remote, content } = await readRemote(client, gistId, files);
  assertWritable(content, PROGRESS_VERSION);
  const merged = mergeProgress(local, remote, now);
  await client.updateGistFile(gistId, name, serializeProgress(merged));
  return merged;
}

export async function pullProgress(
  client: GistClient,
  gistId: string,
  files: readonly string[],
  local: LocalProgress,
  now: number,
): Promise<LocalProgress> {
  const { remote } = await readRemote(client, gistId, files);
  return mergeProgress(local, remote, now);
}

export type PostUpdateAction =
  | "push"
  | "restore"
  | "push-new"
  | "persist-local-only";

export interface PostUpdateContext {
  mediaId: number;
  localId: number;
  payload: Partial<MangaProgressEntry>;
  now: number;
  local: LocalProgress;
  client: GistClient | null; // null = no gist mode
  gistId: string;
  files: readonly string[];
  // The caller sets a skip flag around it so the recursive hook fire is ignored.
  applyToSeanime: (entry: MangaProgressEntry) => void;
  persistLocal: (doc: LocalProgress, updatedAt: number) => void;
}

// The gist is the source of truth; $storage is a write-through cache. An entry
// this device never touched is checked against the gist first: another
// device's progress would otherwise be clobbered (e.g. "Add to List" defaults).
export async function handlePostUpdate(
  ctx: PostUpdateContext,
): Promise<PostUpdateAction> {
  const {
    localId,
    payload,
    now,
    local,
    client,
    gistId,
    files,
    applyToSeanime,
    persistLocal,
  } = ctx;
  const key = String(localId);

  // Merge, not replace: the pre-hook captures only the fields this event set
  // (a chapter-only update has no status/score).
  const merge = (prev: MangaProgressEntry | undefined): MangaProgressEntry =>
    ({ ...prev, ...payload, updatedAt: now }) as MangaProgressEntry;

  if (!client) {
    local.manga[key] = merge(local.manga[key]);
    local.updatedAt = now;
    persistLocal(local, now);
    return "persist-local-only";
  }

  let remote: LocalProgress;
  let name: string;
  let content: string;
  try {
    ({ name, remote, content } = await readRemote(client, gistId, files));
  } catch (e) {
    // Without a cached entry the gist may hold another device's: keep nothing
    // local, so the next sync restores it instead of overwriting it.
    if (local.manga[key]) {
      local.manga[key] = merge(local.manga[key]);
      local.updatedAt = now;
      persistLocal(local, now);
    }
    throw e;
  }
  const remoteEntry = remote.manga[key];

  if (local.manga[key]) {
    // From the gist's copy when it's newer: the other app may have changed
    // fields seanime doesn't carry (customLists) since this device's last pull.
    const l = local.manga[key];
    const newer =
      remoteEntry && (remoteEntry.updatedAt ?? 0) > (l.updatedAt ?? 0)
        ? remoteEntry
        : l;
    local.manga[key] = merge(newer);
    local.updatedAt = now;
    persistLocal(local, now);
    // The gist's fields seanime lacks (another device's status) go in too.
    if (newer !== l) applyToSeanime(local.manga[key]);
    assertWritable(content, PROGRESS_VERSION);
    const merged = mergeProgress(local, remote, now);
    await client.updateGistFile(gistId, name, serializeProgress(merged));
    return "push";
  }

  if (remoteEntry) {
    const restored: MangaProgressEntry = { ...remoteEntry };
    local.manga[key] = restored;
    local.updatedAt = now;
    persistLocal(local, now);
    applyToSeanime(restored);
    return "restore";
  }

  local.manga[key] = merge(undefined);
  local.updatedAt = now;
  persistLocal(local, now);
  assertWritable(content, PROGRESS_VERSION);
  const merged = mergeProgress(local, remote, now);
  await client.updateGistFile(gistId, name, serializeProgress(merged));
  return "push-new";
}
