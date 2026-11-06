import {
  decodeExtId,
  isCustomSourceId,
} from "../../../_utils/custom-source-id";
import type { GistClient } from "../../../_utils/gist/client";
import {
  mergeProgress,
  parseProgress,
  serializeProgress,
} from "../../../_utils/local-catalog/progress";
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
}

export function applyRemote(
  merged: LocalProgress,
  local: LocalProgress,
  deps: ApplyDeps,
): { applied: number; skipped: number } {
  let applied = 0;
  let skipped = 0;
  for (const [localIdStr, entry] of Object.entries(merged.manga)) {
    const before = local.manga[localIdStr];
    if (before && (before.updatedAt ?? 0) >= (entry.updatedAt ?? 0)) continue;
    const mediaId = deps.mediaIdByLocalId.get(Number(localIdStr));
    if (mediaId == null) {
      skipped++;
      log.warn(`orphan progress for localId ${localIdStr} (not in collection)`);
      continue;
    }
    deps.updateEntry(
      mediaId,
      entry.status,
      // updateEntry's scoreRaw takes the raw POINT_100 score we store.
      entry.score,
      entry.progress,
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

export async function pushProgress(
  client: GistClient,
  gistId: string,
  filename: string,
  local: LocalProgress,
  now: number,
): Promise<LocalProgress> {
  let remoteStr = "";
  try {
    remoteStr = await client.getGistFile(gistId, filename);
  } catch (_) {
    remoteStr = "";
  }
  const remote = parseProgress(remoteStr, log);
  const merged = mergeProgress(local, remote, now);
  await client.updateGistFile(gistId, filename, serializeProgress(merged));
  return merged;
}

export async function pullProgress(
  client: GistClient,
  gistId: string,
  filename: string,
  local: LocalProgress,
  now: number,
): Promise<LocalProgress> {
  let remoteStr = "";
  try {
    remoteStr = await client.getGistFile(gistId, filename);
  } catch (_) {
    remoteStr = "";
  }
  const remote = parseProgress(remoteStr, log);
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
  filename: string;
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
    filename,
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

  if (local.manga[key]) {
    local.manga[key] = merge(local.manga[key]);
    local.updatedAt = now;
    persistLocal(local, now);
    await pushProgress(client, gistId, filename, local, now);
    return "push";
  }

  let remoteStr = "";
  try {
    remoteStr = await client.getGistFile(gistId, filename);
  } catch (_) {
    remoteStr = "";
  }
  const remote = parseProgress(remoteStr, log);
  const remoteEntry = remote.manga[key];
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
  await pushProgress(client, gistId, filename, local, now);
  return "push-new";
}
