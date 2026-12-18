import { PROGRESS_FILES } from "../../../_utils/local-catalog/files";
import { isNewerFormat } from "../../../_utils/local-catalog/version";
import {
  K_GIST_ID,
  K_PROGRESS,
  K_PROGRESS_UPDATED_AT,
  K_SYNC_PAUSED,
  progressPayloadKey,
  SHARED_LIB_NAME,
  STORE_DRIFT_NOTIFIED,
  STORE_NEWER_FORMAT,
} from "../utils/constants";
import { wrapUpdateEntryWithSkip } from "../utils/progress-capture";
import { syncToken } from "../utils/token";
import type { sharedLib } from "./shared-lib";

// event.next() must not wait on the network.
export const onPostUpdateEntry = (event: $app.PostUpdateEntryEvent) => {
  const {
    createLogger,
    GistClient,
    decodeLocalId,
    handlePostUpdate,
    parseProgress,
  } = $shared.use<ReturnType<typeof sharedLib>>(SHARED_LIB_NAME);
  const log = createLogger();
  try {
    if (event.mediaId == null) {
      event.next();
      return;
    }
    const payload = $store.get<Partial<MangaProgressEntry>>(
      progressPayloadKey(event.mediaId),
    );
    if (!payload) {
      event.next();
      return;
    }
    $store.remove(progressPayloadKey(event.mediaId));

    const localId = decodeLocalId(event.mediaId);
    const now = Date.now();
    const local = parseProgress($storage.get<LocalProgress>(K_PROGRESS), log);
    const token = syncToken();
    const gistId = $storage.get<string>(K_GIST_ID) ?? "";
    const syncPaused = $storage.get<boolean>(K_SYNC_PAUSED) ?? false;
    const client =
      !syncPaused && token && gistId ? new GistClient(token, fetch) : null;
    const mediaId = event.mediaId;
    if (syncPaused && token && gistId) {
      if (!$store.get<boolean>(STORE_DRIFT_NOTIFIED)) {
        $store.set(STORE_DRIFT_NOTIFIED, true);
        log.warn(
          "catalog drift pending — saved locally only. Resolve in tray.",
        );
      }
    }

    handlePostUpdate({
      mediaId,
      localId,
      payload,
      now,
      local,
      client,
      gistId,
      files: PROGRESS_FILES,
      applyToSeanime: (entry: MangaProgressEntry) => {
        wrapUpdateEntryWithSkip(mediaId, () => {
          $anilist.updateEntry(
            mediaId,
            entry.status,
            entry.score,
            entry.progress,
            undefined,
            undefined,
          );
        });
      },
      persistLocal: (doc: LocalProgress, updatedAt: number) => {
        $storage.set(K_PROGRESS, doc);
        $storage.set(K_PROGRESS_UPDATED_AT, updatedAt);
      },
    }).catch((e: unknown) => {
      // The tray shows it; a hook can't toast.
      if (isNewerFormat(e)) $store.set(STORE_NEWER_FORMAT, true);
      log.warn("post-update-entry sync failed:", e);
    });
  } catch (e) {
    log.error("post-update-entry error:", e);
  }
  event.next();
};
