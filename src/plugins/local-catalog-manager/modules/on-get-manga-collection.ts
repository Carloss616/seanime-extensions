import { PROGRESS_FILES } from "../../../_utils/local-catalog/files";
import {
  K_EXT_ID,
  K_GIST_ID,
  K_PROGRESS,
  K_PROGRESS_UPDATED_AT,
  K_SYNC_PAUSED,
  SHARED_LIB_NAME,
  SILENT_SYNC_COOLDOWN_MS,
  STORE_NEWER_FORMAT,
  STORE_SILENT_SYNC_AT,
} from "../utils/constants";
import { wrapUpdateEntryWithSkip } from "../utils/progress-capture";
import {
  buildEncodedMediaIdLookup,
  collectionLocalIds,
  entriesWithUnsetFields,
  syncProgressRoundTrip,
} from "../utils/progress-roundtrip";
import { syncToken } from "../utils/token";
import type { sharedLib } from "./shared-lib";

// Fires on every collection fetch (library load, refresh/reload sources),
// which makes it the silent cross-device sync trigger.
export const onGetMangaCollection = (event: $app.GetMangaCollectionEvent) => {
  const collection = event.mangaCollection;
  void (async () => {
    const { createLogger, GistClient, parseProgress } =
      $shared.use<ReturnType<typeof sharedLib>>(SHARED_LIB_NAME);
    const log = createLogger();
    const extId = $storage.get<number>(K_EXT_ID);
    try {
      let fixed = 0;
      for (const b of entriesWithUnsetFields(collection)) {
        try {
          wrapUpdateEntryWithSkip(b.mediaId, () => {
            $anilist.updateEntry(
              b.mediaId,
              undefined,
              b.score,
              b.progress,
              undefined,
              undefined,
            );
          });
          fixed++;
        } catch (e) {
          log.warn(`couldn't fill score/progress of ${b.mediaId}:`, e);
        }
      }
      if (fixed > 0) {
        log.warn(`filled unset score/progress on ${fixed} entries`);
        $anilist.refreshMangaCollection();
        $app.invalidateClientQuery(["MANGA-get-manga-collection"]);
      }
    } catch (e) {
      log.warn("unset score/progress repair failed:", e);
    }
    try {
      const lastAt = $store.get<number>(STORE_SILENT_SYNC_AT) ?? 0;
      const now = Date.now();
      if (now - lastAt < SILENT_SYNC_COOLDOWN_MS) return;
      $store.set(STORE_SILENT_SYNC_AT, now);
      const token = syncToken();
      const gistId = $storage.get<string>(K_GIST_ID) ?? "";
      if (!token || !gistId) return;
      if ($storage.get<boolean>(K_SYNC_PAUSED)) return;
      const client = new GistClient(token, fetch);
      const local = parseProgress($storage.get<LocalProgress>(K_PROGRESS), log);
      const inCollection =
        extId != null ? collectionLocalIds(collection, extId) : new Set();
      const result = await syncProgressRoundTrip({
        client,
        gistId,
        files: PROGRESS_FILES,
        local,
        now,
        log,
        skipApply: extId == null,
        ...(extId != null
          ? {
              mediaIdByLocalId: (merged: LocalProgress) =>
                buildEncodedMediaIdLookup(merged, extId),
              inCollection: (localId: number) => inCollection.has(localId),
              updateEntry: (
                mediaId: number,
                status: $app.AL_MediaListStatus | undefined,
                scoreRaw: number | undefined,
                progress: number | undefined,
              ) => {
                wrapUpdateEntryWithSkip(mediaId, () => {
                  $anilist.updateEntry(
                    mediaId,
                    status,
                    scoreRaw,
                    progress,
                    undefined,
                    undefined,
                  );
                });
              },
            }
          : {}),
      });
      $storage.set(K_PROGRESS, result.merged);
      $storage.set(K_PROGRESS_UPDATED_AT, now);
      // The tray shows it; a hook can't toast.
      if (result.newerFormat) $store.set(STORE_NEWER_FORMAT, true);
      if (result.applied > 0) {
        try {
          $anilist.refreshMangaCollection();
        } catch (e) {
          log.warn("refreshMangaCollection failed:", e);
        }
        try {
          $app.invalidateClientQuery([
            "MANGA-get-manga-collection",
            "MANGA-get-anilist-manga-collection",
            "MANGA-get-manga-entry",
          ]);
        } catch (e) {
          log.warn("invalidateClientQuery failed:", e);
        }
      }
    } catch (e) {
      log.warn("on-get-manga-collection sync failed:", e);
    }
  })();
  event.next();
};
