import {
  decodeExtId,
  decodeLocalId,
  encodeMediaId,
  isCustomSourceId,
} from "../../../_utils/custom-source-id";
import type { GistClient } from "../../../_utils/gist/client";
import { parseCatalog } from "../../../_utils/local-catalog/catalog";
import { CATALOG_FILES, pickFile } from "../../../_utils/local-catalog/files";
import {
  mergeProgress,
  parseProgress,
  progressMangaEquals,
  serializeProgress,
} from "../../../_utils/local-catalog/progress";
import {
  fileVersion,
  PROGRESS_VERSION,
} from "../../../_utils/local-catalog/version";
import type { createLogger } from "../../../_utils/logger";
import { type ApplyDeps, applyRemote, isLocalKey } from "./progress-sync";

export interface ProgressRoundTripResult {
  merged: LocalProgress;
  remote: LocalProgress;
  applied: number;
  skipped: number;
  pushed: boolean;
  /** The gist's file is a newer app's format: read, not written. */
  newerFormat: boolean;
}

export async function syncProgressRoundTrip(deps: {
  client: GistClient;
  gistId: string;
  files: readonly string[];
  local: LocalProgress;
  now: number;
  log: ReturnType<typeof createLogger>;
  mediaIdByLocalId?:
    | Map<number, number>
    | ((merged: LocalProgress) => Map<number, number>);
  updateEntry?: ApplyDeps["updateEntry"];
  inCollection?: ApplyDeps["inCollection"];
  /** When true, merge + push only — no applyRemote (e.g. extId not cached yet). */
  skipApply?: boolean;
}): Promise<ProgressRoundTripResult> {
  // No catch: a failed read taken as an empty file would push this device's
  // doc alone and drop the entries other devices or apps added.
  const files = await deps.client.getGistFiles(deps.gistId, [
    ...deps.files,
    ...CATALOG_FILES,
  ]);
  const { name, content } = pickFile(files, deps.files);
  const catalog = parseCatalog(
    pickFile(files, CATALOG_FILES).content,
    deps.log,
  );
  // The gist's catalog, not this device's: one that's behind would drop the
  // progress of entries another device just added.
  const ids = new Set(catalog.manga.map((e) => String(e.id)));
  // shortcut: an empty or unreadable catalog keeps every key, so a broken
  // file can't wipe progress; stale keys then wait for the next sync.
  const inCatalog = (doc: LocalProgress): LocalProgress => {
    if (ids.size === 0) return doc;
    const manga: LocalProgress["manga"] = {};
    for (const k of Object.keys(doc.manga)) {
      // Another app's keys aren't local ids: they stay.
      if (ids.has(k) || !isLocalKey(k)) manga[k] = doc.manga[k];
    }
    return { ...doc, manga };
  };
  const remote = parseProgress(content, deps.log);
  const merged = mergeProgress(
    inCatalog(deps.local),
    inCatalog(remote),
    deps.now,
  );
  const res =
    deps.skipApply || !deps.updateEntry
      ? { applied: 0, skipped: 0 }
      : (() => {
          const lookup =
            typeof deps.mediaIdByLocalId === "function"
              ? deps.mediaIdByLocalId(merged)
              : (deps.mediaIdByLocalId ?? new Map<number, number>());
          return applyRemote(merged, deps.local, {
            updateEntry: deps.updateEntry,
            mediaIdByLocalId: lookup,
            inCollection: deps.inCollection,
          });
        })();
  // A newer app's format is still read and applied, never written over.
  const newerFormat = fileVersion(content) > PROGRESS_VERSION;
  const pushed =
    !newerFormat && !progressMangaEquals(merged.manga, remote.manga);
  if (pushed) {
    await deps.client.updateGistFile(
      deps.gistId,
      name,
      serializeProgress(merged),
    );
  }
  return {
    merged,
    remote,
    applied: res.applied,
    skipped: res.skipped,
    pushed,
    newerFormat,
  };
}

export function buildEncodedMediaIdLookup(
  merged: LocalProgress,
  extId: number,
): Map<number, number> {
  const map = new Map<number, number>();
  for (const key of Object.keys(merged.manga)) {
    const localId = Number(key);
    if (Number.isFinite(localId)) {
      map.set(localId, encodeMediaId(extId, localId));
    }
  }
  return map;
}

function* customSourceEntries(
  collection: $app.AL_MangaCollection | undefined,
  extId?: number,
): Generator<{ mediaId: number; score: unknown; progress: unknown }> {
  for (const l of collection?.MediaListCollection?.lists ?? []) {
    for (const e of l.entries ?? []) {
      const mediaId = Number(e.media?.id ?? e.id);
      if (!isCustomSourceId(mediaId)) continue;
      if (extId !== undefined && decodeExtId(mediaId) !== extId) {
        continue;
      }
      yield { mediaId, score: e.score, progress: e.progress };
    }
  }
}

export function collectionLocalIds(
  collection: $app.AL_MangaCollection | undefined,
  extId: number,
): Set<number> {
  const ids = new Set<number>();
  for (const e of customSourceEntries(collection, extId)) {
    ids.add(decodeLocalId(e.mediaId));
  }
  return ids;
}

// Any custom-source's, not just ours (a stale K_EXT_ID would miss them):
// seanime's NewCollection dereferences both, so one nil breaks the library.
export function entriesWithUnsetFields(
  collection: $app.AL_MangaCollection | undefined,
): { mediaId: number; score?: number; progress?: number }[] {
  const out: { mediaId: number; score?: number; progress?: number }[] = [];
  for (const e of customSourceEntries(collection)) {
    if (e.score != null && e.progress != null) continue;
    out.push({
      mediaId: e.mediaId,
      score: e.score == null ? 0 : undefined,
      progress: e.progress == null ? 0 : undefined,
    });
  }
  return out;
}
