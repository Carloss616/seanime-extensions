// src/plugins/local-catalog-manager/modules/on-get-manga-collection.ts
var onGetMangaCollection = (...args) => {
  var CATALOG_FILES = ["local-catalog.json", "seanime-local-catalog.json"];
  var PROGRESS_FILES = [
    "local-catalog-progress.json",
    "seanime-local-progress.json",
  ];
  function pickFile(files, names) {
    for (const name of names) {
      if (files[name]) return { name, content: files[name] };
    }
    return { name: names[0], content: "" };
  }
  var SHARED_LIB_NAME = "local-catalog-manager";
  var K_GIST_ID = "gistId";
  var K_PROGRESS = "progress";
  var K_PROGRESS_UPDATED_AT = "progressUpdatedAt";
  var K_SYNC_PAUSED = "syncPaused";
  var K_EXT_ID = "extId";
  var K_OAUTH_TOKEN = "oauthToken";
  var STORE_SILENT_SYNC_AT = "silentSyncAt";
  var STORE_NEWER_FORMAT = "newerFormat";
  var SILENT_SYNC_COOLDOWN_MS = 1e4;
  function progressSkipKey(mediaId) {
    return `progress:skip:${mediaId}`;
  }
  function wrapUpdateEntryWithSkip(mediaId, fn) {
    $store.set(progressSkipKey(mediaId), true);
    try {
      fn();
    } finally {
      $store.remove(progressSkipKey(mediaId));
    }
  }
  var EXT_ID_OFFSET = 2147483648;
  var LOCAL_ID_RANGE = 1099511627776;
  function isCustomSourceId(mediaId) {
    return mediaId >= EXT_ID_OFFSET;
  }
  function decodeLocalId(mediaId) {
    return (mediaId - EXT_ID_OFFSET) % LOCAL_ID_RANGE;
  }
  function decodeExtId(mediaId) {
    return Math.floor((mediaId - EXT_ID_OFFSET) / LOCAL_ID_RANGE);
  }
  function encodeMediaId(extId, localId) {
    return EXT_ID_OFFSET + extId * LOCAL_ID_RANGE + localId;
  }
  function resolveUserPreferred(title) {
    if (typeof title === "string") {
      return title.trim() || undefined;
    }
    if (title && typeof title === "object") {
      const t = title;
      const v = t.userPreferred || t.english || t.romaji || t.native;
      return v?.trim() || undefined;
    }
    return;
  }
  function coerceTitle(title) {
    if (typeof title === "string") {
      const t = title.trim();
      return { userPreferred: t, english: t };
    }
    if (title && typeof title === "object") {
      const t = title;
      const up = t.userPreferred || t.english || t.romaji || t.native;
      return { ...t, userPreferred: up };
    }
    return {};
  }
  var PURGE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;
  var tombstoneOf = (item) => {
    const e = item;
    const id = Number(e?.id);
    if (!e || !Number.isInteger(id) || id < 1) return;
    if (typeof e.deletedAt !== "number" || !Number.isFinite(e.deletedAt))
      return;
    const updatedAt =
      typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt)
        ? e.updatedAt
        : e.deletedAt;
    return { id, updatedAt, deletedAt: e.deletedAt };
  };
  function parseNamespace(list, log2) {
    const byId = new Map();
    for (const item of list) {
      const entry = item;
      if (!entry || typeof entry !== "object") continue;
      const id = Number(entry.id);
      if (tombstoneOf(item)) {
        byId.delete(id);
        continue;
      }
      if (!Number.isInteger(id) || id < 1) {
        log2.warn("skipping entry with invalid id");
        continue;
      }
      if (!resolveUserPreferred(entry.title)) {
        log2.warn(`skipping entry ${id} with no title`);
        continue;
      }
      if (byId.has(id)) {
        log2.warn(`duplicate id ${id}, last wins`);
      }
      const out = {
        ...entry,
        id,
        title: coerceTitle(entry.title),
      };
      byId.set(id, out);
    }
    return Array.from(byId.values());
  }
  function parseCatalog(raw, log2) {
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return { manga: [], anime: [] };
      }
    }
    if (Array.isArray(data)) {
      return { manga: parseNamespace(data, log2), anime: [] };
    }
    if (data && typeof data === "object") {
      const doc = data;
      return {
        manga: Array.isArray(doc.manga) ? parseNamespace(doc.manga, log2) : [],
        anime: Array.isArray(doc.anime) ? parseNamespace(doc.anime, log2) : [],
      };
    }
    return { manga: [], anime: [] };
  }
  function emptyDoc() {
    return { version: 1, updatedAt: 0, manga: {}, anime: {} };
  }
  function parseEntries(src, log2, label) {
    const out = {};
    if (!src || typeof src !== "object") return out;
    for (const [k, v] of Object.entries(src)) {
      if (!v || typeof v !== "object") continue;
      const updatedAt = typeof v.updatedAt === "number" ? v.updatedAt : 0;
      if (typeof v.updatedAt !== "number") {
        log2.warn(`${label} entry ${k} missing updatedAt, treating as 0`);
      }
      const { scoreRaw, ...rest } = v;
      if (scoreRaw != null && Number(scoreRaw) > 0 && rest.score == null) {
        rest.score = scoreRaw;
      }
      out[k] = { ...rest, updatedAt };
    }
    return out;
  }
  function parseProgress(raw, log2) {
    if (raw == null || raw === "") return emptyDoc();
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return emptyDoc();
      }
    }
    if (!data || typeof data !== "object") {
      return emptyDoc();
    }
    if (typeof data.version === "number" && data.version !== 1) {
      log2.warn(
        `progress.json version ${data.version} unknown, keeping entries`,
      );
    }
    return {
      version: typeof data.version === "number" ? data.version : 1,
      updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
      manga: parseEntries(data.manga, log2, "progress"),
      anime: parseEntries(data.anime, log2, "anime"),
    };
  }
  function compareProgressKeys(a, b) {
    const na = Number(a);
    const nb = Number(b);
    const aNum = Number.isFinite(na);
    const bNum = Number.isFinite(nb);
    if (aNum && bNum) return na - nb;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (!value || typeof value !== "object") return value;
    const obj = value;
    const out = {};
    for (const k of Object.keys(obj).sort()) {
      if (obj[k] === null || obj[k] === undefined) continue;
      out[k] = sortKeys(obj[k]);
    }
    return out;
  }
  function serializeEntries(map) {
    const out = {};
    const ids = Object.keys(map).sort(compareProgressKeys);
    for (const id of ids) {
      const e = map[id];
      const sorted = {};
      for (const k of Object.keys(e).sort()) {
        const val = e[k];
        if (val === null || val === undefined) continue;
        if (k === "score" && Number(val) === 0) continue;
        sorted[k] = sortKeys(val);
      }
      out[id] = sorted;
    }
    return out;
  }
  function serializeProgress(doc) {
    const stable = {
      version: doc.version ?? 1,
      updatedAt: doc.updatedAt ?? 0,
      manga: serializeEntries(doc.manga),
      anime: serializeEntries(doc.anime ?? {}),
    };
    return JSON.stringify(stable, null, 2);
  }
  function mergeEntries(local, remote) {
    const out = {};
    const ids = new Set([...Object.keys(local), ...Object.keys(remote)]);
    for (const id of ids) {
      const l = local[id];
      const r = remote[id];
      if (!l) {
        out[id] = { ...r };
        continue;
      }
      if (!r) {
        out[id] = { ...l };
        continue;
      }
      const lu = l.updatedAt ?? 0;
      const ru = r.updatedAt ?? 0;
      if (lu !== ru) {
        out[id] = lu > ru ? { ...l } : { ...r };
        continue;
      }
      const lp = l.progress ?? 0;
      const rp = r.progress ?? 0;
      out[id] = lp >= rp ? { ...l } : { ...r };
    }
    return out;
  }
  function mergeProgress(local, remote, now = 0) {
    return {
      version: 1,
      updatedAt: now,
      manga: mergeEntries(local.manga, remote.manga),
      anime: mergeEntries(local.anime ?? {}, remote.anime ?? {}),
    };
  }
  function progressMangaEquals(a, b) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const k of aKeys) {
      if (!(k in b)) return false;
      const ae = a[k];
      const be = b[k];
      if (Number(ae.updatedAt ?? 0) !== Number(be.updatedAt ?? 0)) return false;
      if (Number(ae.progress ?? 0) !== Number(be.progress ?? 0)) return false;
      if (Number(ae.score ?? 0) !== Number(be.score ?? 0)) return false;
      if (Number(ae.repeat ?? 0) !== Number(be.repeat ?? 0)) return false;
      if (String(ae.startedAt ?? "") !== String(be.startedAt ?? ""))
        return false;
      if (String(ae.completedAt ?? "") !== String(be.completedAt ?? "")) {
        return false;
      }
      if (String(ae.status ?? "") !== String(be.status ?? "")) return false;
    }
    return true;
  }
  var PROGRESS_VERSION = 1;
  function fileVersion(text) {
    try {
      const data = JSON.parse(text);
      return typeof data?.version === "number" ? data.version : 0;
    } catch {
      return 0;
    }
  }
  function createLogger() {
    const prefix = `[${"local-catalog-manager"}]`;
    return {
      log: (...args2) => console.log(prefix, ...args2),
      info: (...args2) => console.info(prefix, ...args2),
      warn: (...args2) => console.warn(prefix, ...args2),
      error: (...args2) => console.error(prefix, ...args2),
      debug: (...args2) => console.debug(prefix, ...args2),
    };
  }
  var log = createLogger();
  function applyRemote(merged, local, deps) {
    let applied = 0;
    let skipped = 0;
    for (const [localIdStr, entry] of Object.entries(merged.manga)) {
      if (!isLocalKey(localIdStr)) continue;
      const known = deps.inCollection?.(Number(localIdStr)) ?? false;
      if (!canAddToSeanime(entry) && !known) continue;
      const before = local.manga[localIdStr];
      if (before && (before.updatedAt ?? 0) >= (entry.updatedAt ?? 0)) continue;
      const mediaId = deps.mediaIdByLocalId.get(Number(localIdStr));
      if (mediaId == null) {
        skipped++;
        log.warn(
          `orphan progress for localId ${localIdStr} (not in collection)`,
        );
        continue;
      }
      deps.updateEntry(
        mediaId,
        entry.status,
        known ? entry.score : (entry.score ?? 0),
        known ? entry.progress : (entry.progress ?? 0),
        undefined,
        undefined,
      );
      applied++;
    }
    return { applied, skipped };
  }
  function isLocalKey(key) {
    return Number.isFinite(Number(key));
  }
  function canAddToSeanime(entry) {
    return entry.status != null && String(entry.status) !== "";
  }
  async function syncProgressRoundTrip(deps) {
    const files = await deps.client.getGistFiles(deps.gistId, [
      ...deps.files,
      ...CATALOG_FILES,
    ]);
    const { name, content } = pickFile(files, deps.files);
    const catalog = parseCatalog(
      pickFile(files, CATALOG_FILES).content,
      deps.log,
    );
    const ids = new Set(catalog.manga.map((e) => String(e.id)));
    const inCatalog = (doc) => {
      if (ids.size === 0) return doc;
      const manga = {};
      for (const k of Object.keys(doc.manga)) {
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
                : (deps.mediaIdByLocalId ?? new Map());
            return applyRemote(merged, deps.local, {
              updateEntry: deps.updateEntry,
              mediaIdByLocalId: lookup,
              inCollection: deps.inCollection,
            });
          })();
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
  function buildEncodedMediaIdLookup(merged, extId) {
    const map = new Map();
    for (const key of Object.keys(merged.manga)) {
      const localId = Number(key);
      if (Number.isFinite(localId)) {
        map.set(localId, encodeMediaId(extId, localId));
      }
    }
    return map;
  }
  function* customSourceEntries(collection, extId) {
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
  function collectionLocalIds(collection, extId) {
    const ids = new Set();
    for (const e of customSourceEntries(collection, extId)) {
      ids.add(decodeLocalId(e.mediaId));
    }
    return ids;
  }
  function entriesWithUnsetFields(collection) {
    const out = [];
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
  var oauthToken = () => ($storage.get(K_OAUTH_TOKEN) ?? "").trim();
  var patToken = () => ($getUserPreference("githubToken") ?? "").trim();
  var syncToken = () => oauthToken() || patToken();
  var onGetMangaCollection2 = (event) => {
    const collection = event.mangaCollection;
    (async () => {
      const {
        createLogger: createLogger2,
        GistClient,
        parseProgress: parseProgress2,
      } = $shared.use(SHARED_LIB_NAME);
      const log2 = createLogger2();
      const extId = $storage.get(K_EXT_ID);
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
            log2.warn(`couldn't fill score/progress of ${b.mediaId}:`, e);
          }
        }
        if (fixed > 0) {
          log2.warn(`filled unset score/progress on ${fixed} entries`);
          $anilist.refreshMangaCollection();
          $app.invalidateClientQuery(["MANGA-get-manga-collection"]);
        }
      } catch (e) {
        log2.warn("unset score/progress repair failed:", e);
      }
      try {
        const lastAt = $store.get(STORE_SILENT_SYNC_AT) ?? 0;
        const now = Date.now();
        if (now - lastAt < SILENT_SYNC_COOLDOWN_MS) return;
        $store.set(STORE_SILENT_SYNC_AT, now);
        const token = syncToken();
        const gistId = $storage.get(K_GIST_ID) ?? "";
        if (!token || !gistId) return;
        if ($storage.get(K_SYNC_PAUSED)) return;
        const client = new GistClient(token, fetch);
        const local = parseProgress2($storage.get(K_PROGRESS), log2);
        const inCollection =
          extId != null ? collectionLocalIds(collection, extId) : new Set();
        const result = await syncProgressRoundTrip({
          client,
          gistId,
          files: PROGRESS_FILES,
          local,
          now,
          log: log2,
          skipApply: extId == null,
          ...(extId != null
            ? {
                mediaIdByLocalId: (merged) =>
                  buildEncodedMediaIdLookup(merged, extId),
                inCollection: (localId) => inCollection.has(localId),
                updateEntry: (mediaId, status, scoreRaw, progress) => {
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
        if (result.newerFormat) $store.set(STORE_NEWER_FORMAT, true);
        if (result.applied > 0) {
          try {
            $anilist.refreshMangaCollection();
          } catch (e) {
            log2.warn("refreshMangaCollection failed:", e);
          }
          try {
            $app.invalidateClientQuery([
              "MANGA-get-manga-collection",
              "MANGA-get-anilist-manga-collection",
              "MANGA-get-manga-entry",
            ]);
          } catch (e) {
            log2.warn("invalidateClientQuery failed:", e);
          }
        }
      } catch (e) {
        log2.warn("on-get-manga-collection sync failed:", e);
      }
    })();
    event.next();
  };
  return onGetMangaCollection2(...args);
};

// src/plugins/local-catalog-manager/modules/on-post-update-entry.ts
var onPostUpdateEntry = (...args) => {
  var PROGRESS_FILES = [
    "local-catalog-progress.json",
    "seanime-local-progress.json",
  ];
  var isNewerFormat = (e) => !!e?.newerFormat;
  var SHARED_LIB_NAME = "local-catalog-manager";
  var K_GIST_ID = "gistId";
  var K_PROGRESS = "progress";
  var K_PROGRESS_UPDATED_AT = "progressUpdatedAt";
  var K_SYNC_PAUSED = "syncPaused";
  var K_OAUTH_TOKEN = "oauthToken";
  var STORE_DRIFT_NOTIFIED = "driftNotified";
  var STORE_NEWER_FORMAT = "newerFormat";
  function progressSkipKey(mediaId) {
    return `progress:skip:${mediaId}`;
  }
  function progressPayloadKey(mediaId) {
    return `progress:${mediaId}`;
  }
  function wrapUpdateEntryWithSkip(mediaId, fn) {
    $store.set(progressSkipKey(mediaId), true);
    try {
      fn();
    } finally {
      $store.remove(progressSkipKey(mediaId));
    }
  }
  var oauthToken = () => ($storage.get(K_OAUTH_TOKEN) ?? "").trim();
  var patToken = () => ($getUserPreference("githubToken") ?? "").trim();
  var syncToken = () => oauthToken() || patToken();
  var onPostUpdateEntry2 = (event) => {
    const {
      createLogger,
      GistClient,
      decodeLocalId,
      handlePostUpdate,
      parseProgress,
    } = $shared.use(SHARED_LIB_NAME);
    const log = createLogger();
    try {
      if (event.mediaId == null) {
        event.next();
        return;
      }
      const payload = $store.get(progressPayloadKey(event.mediaId));
      if (!payload) {
        event.next();
        return;
      }
      $store.remove(progressPayloadKey(event.mediaId));
      const localId = decodeLocalId(event.mediaId);
      const now = Date.now();
      const local = parseProgress($storage.get(K_PROGRESS), log);
      const token = syncToken();
      const gistId = $storage.get(K_GIST_ID) ?? "";
      const syncPaused = $storage.get(K_SYNC_PAUSED) ?? false;
      const client =
        !syncPaused && token && gistId ? new GistClient(token, fetch) : null;
      const mediaId = event.mediaId;
      if (syncPaused && token && gistId) {
        if (!$store.get(STORE_DRIFT_NOTIFIED)) {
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
        applyToSeanime: (entry) => {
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
        persistLocal: (doc, updatedAt) => {
          $storage.set(K_PROGRESS, doc);
          $storage.set(K_PROGRESS_UPDATED_AT, updatedAt);
        },
      }).catch((e) => {
        if (isNewerFormat(e)) $store.set(STORE_NEWER_FORMAT, true);
        log.warn("post-update-entry sync failed:", e);
      });
    } catch (e) {
      log.error("post-update-entry error:", e);
    }
    event.next();
  };
  return onPostUpdateEntry2(...args);
};

// src/plugins/local-catalog-manager/modules/on-post-update-entry-progress.ts
var onPostUpdateEntryProgress = (...args) => {
  var PROGRESS_FILES = [
    "local-catalog-progress.json",
    "seanime-local-progress.json",
  ];
  var isNewerFormat = (e) => !!e?.newerFormat;
  var SHARED_LIB_NAME = "local-catalog-manager";
  var K_GIST_ID = "gistId";
  var K_PROGRESS = "progress";
  var K_PROGRESS_UPDATED_AT = "progressUpdatedAt";
  var K_SYNC_PAUSED = "syncPaused";
  var K_OAUTH_TOKEN = "oauthToken";
  var STORE_DRIFT_NOTIFIED = "driftNotified";
  var STORE_NEWER_FORMAT = "newerFormat";
  var oauthToken = () => ($storage.get(K_OAUTH_TOKEN) ?? "").trim();
  var patToken = () => ($getUserPreference("githubToken") ?? "").trim();
  var syncToken = () => oauthToken() || patToken();
  var onPostUpdateEntryProgress2 = (event) => {
    const {
      createLogger,
      GistClient,
      decodeLocalId,
      handlePostUpdate,
      parseProgress,
    } = $shared.use(SHARED_LIB_NAME);
    const log = createLogger();
    try {
      if (event.mediaId == null) {
        event.next();
        return;
      }
      const key = `progress:${event.mediaId}`;
      const payload = $store.get(key);
      if (!payload) {
        event.next();
        return;
      }
      $store.remove(key);
      const localId = decodeLocalId(event.mediaId);
      const now = Date.now();
      const local = parseProgress($storage.get(K_PROGRESS), log);
      const token = syncToken();
      const gistId = $storage.get(K_GIST_ID) ?? "";
      const syncPaused = $storage.get(K_SYNC_PAUSED) ?? false;
      const client =
        !syncPaused && token && gistId ? new GistClient(token, fetch) : null;
      const mediaId = event.mediaId;
      if (syncPaused && token && gistId) {
        if (!$store.get(STORE_DRIFT_NOTIFIED)) {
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
        applyToSeanime: (entry) => {
          $store.set(`progress:skip:${mediaId}`, true);
          try {
            $anilist.updateEntry(
              mediaId,
              entry.status,
              entry.score,
              entry.progress,
              undefined,
              undefined,
            );
          } finally {
            $store.remove(`progress:skip:${mediaId}`);
          }
        },
        persistLocal: (doc, updatedAt) => {
          $storage.set(K_PROGRESS, doc);
          $storage.set(K_PROGRESS_UPDATED_AT, updatedAt);
        },
      }).catch((e) => {
        if (isNewerFormat(e)) $store.set(STORE_NEWER_FORMAT, true);
        log.warn("post-update-entry-progress sync failed:", e);
      });
    } catch (e) {
      log.error("post-update-entry-progress error:", e);
    }
    event.next();
  };
  return onPostUpdateEntryProgress2(...args);
};

// src/plugins/local-catalog-manager/modules/on-pre-update-entry.ts
var onPreUpdateEntry = (...args) => {
  var SHARED_LIB_NAME = "local-catalog-manager";
  var SOURCE_PREFIX = "ext_custom_source_local-catalog";
  function progressSkipKey(mediaId) {
    return `progress:skip:${mediaId}`;
  }
  function progressPayloadKey(mediaId) {
    return `progress:${mediaId}`;
  }
  function isLocalCatalogEntry(siteUrl, sourcePrefix) {
    return (siteUrl ?? "").indexOf(sourcePrefix) === 0;
  }
  function buildProgressPayload(event, includeScore = false) {
    const payload = {};
    if (event.status != null) payload.status = event.status;
    if (event.progress != null) payload.progress = event.progress;
    if (includeScore && event.scoreRaw != null && event.scoreRaw > 0) {
      payload.score = event.scoreRaw;
    }
    if (Object.keys(payload).length === 0) return null;
    return payload;
  }
  var onPreUpdateEntry2 = (event) => {
    const { createLogger, decodeLocalId } = $shared.use(SHARED_LIB_NAME);
    const log = createLogger();
    try {
      if (event.mediaId == null) {
        event.next();
        return;
      }
      if ($store.has(progressSkipKey(event.mediaId))) {
        event.next();
        return;
      }
      let m = null;
      try {
        m = $anilist.getManga(event.mediaId);
      } catch (_) {
        m = null;
      }
      if (!isLocalCatalogEntry(m?.siteUrl ?? "", SOURCE_PREFIX)) {
        event.next();
        return;
      }
      const payload = buildProgressPayload(event, true);
      if (!payload) {
        event.next();
        return;
      }
      $store.set(progressPayloadKey(event.mediaId), payload);
    } catch (e) {
      log.error("pre-update-entry error:", e);
    }
    event.next();
  };
  return onPreUpdateEntry2(...args);
};

// src/plugins/local-catalog-manager/modules/on-pre-update-entry-progress.ts
var onPreUpdateEntryProgress = (...args) => {
  var SHARED_LIB_NAME = "local-catalog-manager";
  var SOURCE_PREFIX = "ext_custom_source_local-catalog";
  function progressSkipKey(mediaId) {
    return `progress:skip:${mediaId}`;
  }
  function progressPayloadKey(mediaId) {
    return `progress:${mediaId}`;
  }
  function isLocalCatalogEntry(siteUrl, sourcePrefix) {
    return (siteUrl ?? "").indexOf(sourcePrefix) === 0;
  }
  function buildProgressPayload(event, includeScore = false) {
    const payload = {};
    if (event.status != null) payload.status = event.status;
    if (event.progress != null) payload.progress = event.progress;
    if (includeScore && event.scoreRaw != null && event.scoreRaw > 0) {
      payload.score = event.scoreRaw;
    }
    if (Object.keys(payload).length === 0) return null;
    return payload;
  }
  var onPreUpdateEntryProgress2 = (event) => {
    const { createLogger, decodeLocalId } = $shared.use(SHARED_LIB_NAME);
    const log = createLogger();
    try {
      if (event.mediaId == null) {
        event.next();
        return;
      }
      if ($store.has(progressSkipKey(event.mediaId))) {
        event.next();
        return;
      }
      let m = null;
      try {
        m = $anilist.getManga(event.mediaId);
      } catch (_) {
        m = null;
      }
      if (!isLocalCatalogEntry(m?.siteUrl ?? "", SOURCE_PREFIX)) {
        event.next();
        return;
      }
      const payload = buildProgressPayload(event);
      if (!payload) {
        event.next();
        return;
      }
      $store.set(progressPayloadKey(event.mediaId), payload);
    } catch (e) {
      log.error("pre-update-entry-progress error:", e);
    }
    event.next();
  };
  return onPreUpdateEntryProgress2(...args);
};

// src/plugins/local-catalog-manager/modules/register.ts
var register = (...args) => {
  function alertActions(tray, rows) {
    return tray.div(
      [
        tray.div([], {
          style: {
            position: "absolute",
            top: "-7px",
            left: "50%",
            transform: "translateX(-50%)",
            width: "0",
            height: "0",
            borderLeft: "7px solid transparent",
            borderRight: "7px solid transparent",
            borderBottom: "7px solid rgba(255,255,255,0.18)",
          },
        }),
        tray.stack(rows, { gap: 2, style: { alignItems: "center" } }),
      ],
      {
        style: {
          position: "relative",
          padding: "12px",
          borderRadius: "8px",
          border: "1px solid rgba(255,255,255,0.18)",
          background: "rgba(255,255,255,0.04)",
        },
      },
    );
  }
  function divider(tray) {
    return tray.div([], {
      style: { borderTop: "1px solid rgba(255,255,255,0.1)" },
    });
  }
  function joinDividers(tray, blocks) {
    const out = [];
    for (const b of blocks) {
      if (b == null) continue;
      if (out.length > 0) out.push(divider(tray));
      out.push(b);
    }
    return out;
  }
  var LABEL_STYLE = {
    fontSize: "0.7rem",
    fontWeight: "700",
    opacity: "0.55",
    letterSpacing: "0.08em",
    textTransform: "uppercase",
  };
  var CAPTION_STYLE = {
    fontSize: "0.7rem",
    opacity: "0.55",
  };
  var ALERT_MENU_ITEM_STYLE =
    "hover:bg-red-100 active:bg-red-200 dark:hover:bg-opacity-20 text-[--red]";
  function initialsCover(tray, name) {
    const label = String(name);
    const clean = label.replace(/[^a-zA-Z0-9]/g, "");
    const initials = (clean.slice(0, 2) || "?").toUpperCase();
    let h = 0;
    for (let i = 0; i < label.length; i++) {
      h = (h * 31 + label.charCodeAt(i)) % 360;
    }
    return tray.flex(
      [
        tray.text(initials, {
          style: {
            fontSize: "0.85rem",
            fontWeight: "700",
            lineHeight: "1",
            textAlign: "center",
            color: "rgba(255,255,255,0.9)",
          },
        }),
      ],
      {
        style: {
          width: "44px",
          height: "62px",
          borderRadius: "4px",
          background: `hsl(${h}, 45%, 38%)`,
          alignItems: "center",
          justifyContent: "center",
          flexShrink: "0",
        },
      },
    );
  }
  function entryList(tray, cfg) {
    const coverBox = (src, title) => {
      const url = src != null ? String(src).trim() : "";
      if (url) {
        return tray.img({
          src: url,
          style: {
            width: "44px",
            height: "62px",
            objectFit: "cover",
            borderRadius: "4px",
            flexShrink: "0",
          },
        });
      }
      return initialsCover(tray, title);
    };
    const SEG_BOX2 = {
      display: "inline-flex",
      alignItems: "center",
      height: "1.2rem",
      lineHeight: "1",
    };
    const dotSep = () =>
      tray.span("·", {
        style: {
          ...SEG_BOX2,
          opacity: "0.35",
          fontSize: "0.75rem",
          margin: "0 2px",
        },
      });
    const subLineSegments = (row) => {
      const segs = [];
      if (row.year != null) {
        segs.push(
          tray.span(String(row.year), {
            style: { ...SEG_BOX2, opacity: "0.55", fontSize: "0.75rem" },
          }),
        );
      }
      if (row.status) {
        segs.push(
          tray.badge(row.status.label, {
            intent: row.status.intent ?? "gray",
            size: "sm",
            ...(row.status.style ? { style: row.status.style } : {}),
            ...(row.status.className
              ? { className: row.status.className }
              : {}),
          }),
        );
      }
      if (row.warn) {
        const badge = tray.badge(row.warn.label, {
          intent: row.warn.intent ?? "warning",
          size: "sm",
          ...(row.warn.style ? { style: row.warn.style } : {}),
          ...(row.warn.className ? { className: row.warn.className } : {}),
        });
        segs.push(
          row.warn.tooltip
            ? tray.tooltip(badge, { text: row.warn.tooltip })
            : badge,
        );
      }
      if (row.chapter != null && row.chapter !== "") {
        segs.push(
          tray.span(`c.${row.chapter}`, {
            style: { ...SEG_BOX2, opacity: "0.7", fontSize: "0.75rem" },
          }),
        );
      }
      const linkStyle = {
        ...SEG_BOX2,
        background: "transparent",
        border: "none",
        padding: "0",
        minHeight: "0",
        fontSize: "0.75rem",
        fontWeight: "500",
        opacity: "0.75",
        textDecoration: "underline",
        whiteSpace: "nowrap",
      };
      if (row.openExternal?.href) {
        const link = tray.a([tray.span("Open ↗")], {
          href: row.openExternal.href,
          target: "_blank",
          style: linkStyle,
        });
        segs.push(
          row.openExternal.tooltip
            ? tray.tooltip(link, { text: row.openExternal.tooltip })
            : link,
        );
      }
      if (row.openInPlace) {
        const button = tray.button("Open →", {
          onClick: row.openInPlace.onClick,
          size: "sm",
          intent: "gray-subtle",
          style: linkStyle,
        });
        segs.push(
          row.openInPlace.tooltip
            ? tray.tooltip(button, { text: row.openInPlace.tooltip })
            : button,
        );
      }
      return segs;
    };
    const entryRow = (row) => {
      const segs = subLineSegments(row);
      const subLineChildren = [];
      segs.forEach((seg, i) => {
        if (i > 0) subLineChildren.push(dotSep());
        subLineChildren.push(seg);
      });
      const middle = tray.stack(
        [
          tray.text(String(row.title || "Untitled"), {
            style: {
              fontWeight: "600",
              fontSize: "0.9rem",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            },
          }),
          tray.flex(subLineChildren, {
            gap: 0,
            style: { alignItems: "center", lineHeight: "1" },
          }),
        ],
        { gap: 1, style: { flex: "1", minWidth: "0" } },
      );
      const rowChildren = [
        coverBox(row.cover, String(row.title || "Untitled")),
        middle,
      ];
      for (const a of row.actions ?? []) rowChildren.push(a);
      return tray.flex(rowChildren, {
        gap: 2,
        style: {
          alignItems: "center",
          padding: "8px",
          borderRadius: "4px",
          background: "rgba(255,255,255,0.02)",
          opacity: row.opacity != null ? String(row.opacity) : "1",
        },
      });
    };
    const headerCount = cfg.searchActive
      ? `${cfg.rows.length} / ${cfg.totalCount}`
      : `${cfg.totalCount}`;
    const headerText =
      cfg.showHeaderCount === false
        ? cfg.headerLabel
        : `${cfg.headerLabel} (${headerCount})`;
    const header = tray.flex(
      [
        tray.div(
          [
            tray.text(headerText, {
              style: LABEL_STYLE,
            }),
          ],
          { style: { flex: "1", alignSelf: "center" } },
        ),
        ...(cfg.inlineActions ?? []),
      ],
      {
        gap: 2,
        style: { alignItems: "center" },
      },
    );
    const out = [];
    out.push(header);
    if (cfg.showSearchRow !== false && cfg.totalCount > 0) {
      const searchRowChildren = [
        tray.div(
          [
            tray.input(cfg.searchPlaceholder, {
              fieldRef: cfg.searchFieldRef,
            }),
          ],
          { style: { flex: "1", minWidth: "0" } },
        ),
        tray.button(cfg.searchButtonLabel ?? "\uD83D\uDD0D Search", {
          onClick: cfg.onSearch,
          size: "sm",
        }),
      ];
      if (cfg.searchActive) {
        searchRowChildren.push(
          tray.tooltip(
            tray.button("✕", { onClick: cfg.onClearSearch, size: "sm" }),
            { text: "Clear search" },
          ),
        );
      }
      out.push(
        tray.flex(searchRowChildren, {
          gap: 2,
          style: { alignItems: "end" },
        }),
      );
    }
    if (cfg.totalCount === 0) {
      out.push(
        tray.text(cfg.emptyText, {
          style: {
            fontSize: "0.8rem",
            opacity: "0.5",
            textAlign: "center",
            padding: "8px 0",
          },
        }),
      );
    } else if (cfg.rows.length === 0 && cfg.searchActive) {
      out.push(
        tray.text(cfg.noMatchText, {
          style: {
            fontSize: "0.8rem",
            opacity: "0.5",
            textAlign: "center",
            padding: "8px 0",
          },
        }),
      );
    } else {
      for (const row of cfg.rows) out.push(entryRow(row));
    }
    return tray.stack(out, { gap: 2 });
  }
  function connectStatus(o) {
    if (!o.connected)
      return {
        badge: { label: "Not connected", intent: "gray" },
        text: null,
        via: "",
      };
    if (o.syncing) return { badge: null, text: "Syncing…", via: "" };
    const label = o.lastSyncedAt && o.lastSyncedAt > 0 ? "Synced" : "Connected";
    return {
      badge: { label, intent: "success" },
      text: null,
      via: o.via ?? "",
    };
  }
  var SEG_BOX = {
    display: "inline-flex",
    alignItems: "center",
    height: "1.2rem",
    lineHeight: "1",
  };
  function statusRow(tray, s) {
    const segs = [];
    if (s.badge) {
      segs.push(tray.badge(s.badge.label, { intent: s.badge.intent }));
    }
    if (s.text) {
      segs.push(
        tray.span(s.text, {
          style: { ...SEG_BOX, fontSize: "0.7rem", opacity: "0.7" },
        }),
      );
    }
    if (s.via) {
      segs.push(
        tray.span(`· via ${s.via}`, {
          style: {
            ...SEG_BOX,
            fontSize: "0.7rem",
            opacity: "0.55",
            marginLeft: "6px",
          },
        }),
      );
    }
    return tray.flex(segs, {
      gap: 0,
      style: { alignItems: "center", lineHeight: "1" },
    });
  }
  function deviceCodePrompt(tray, start) {
    return tray.stack(
      [
        tray.flex(
          [
            tray.text("Enter this code at GitHub", { style: CAPTION_STYLE }),
            tray.text(start.user_code, {
              style: {
                fontSize: "1.25rem",
                fontWeight: "700",
                letterSpacing: "0.15em",
              },
            }),
          ],
          { direction: "column", gap: 1 },
        ),
        tray.anchor({
          text: "Open GitHub ↗",
          href: start.verification_uri,
          target: "_blank",
        }),
        tray.text("Waiting for authorization…", { style: CAPTION_STYLE }),
      ],
      { gap: 2 },
    );
  }
  function actionsMenu(tray, o) {
    const items = (o.connectedActions ?? []).map((a) =>
      tray.dropdownMenuItem(tray.text(a.label), {
        onClick: a.onClick,
        disabled: a.disabled,
      }),
    );
    if (o.disconnectable ?? o.connected) {
      items.push(
        tray.dropdownMenuItem(tray.text("Disconnect"), {
          className: ALERT_MENU_ITEM_STYLE,
          onClick: o.disconnectEvent,
        }),
      );
    }
    if (!items.length) return null;
    return tray.dropdownMenu({
      trigger: tray.button("⋮", { size: "sm", intent: "gray-subtle" }),
      items,
    });
  }
  function githubConnect(tray, o) {
    if (o.deviceStart) return deviceCodePrompt(tray, o.deviceStart);
    const rows = [];
    const status = o.status ? statusRow(tray, connectStatus(o.status)) : null;
    const menu = o.connected ? actionsMenu(tray, o) : null;
    if (o.title || status || menu) {
      const header = [
        tray.div(o.title ? [tray.text(o.title, { style: LABEL_STYLE })] : [], {
          style: { flex: "1", alignSelf: "center" },
        }),
      ];
      if (status) header.push(status);
      if (menu) header.push(menu);
      rows.push(tray.flex(header, { gap: 2, style: { alignItems: "center" } }));
    }
    if (!o.connected) {
      rows.push(
        tray.flex(
          [
            tray.button(o.connecting ? "Connecting…" : "Connect GitHub", {
              onClick: o.connectEvent,
              size: "sm",
              intent: "primary",
              loading: o.connecting,
            }),
          ],
          { gap: 2 },
        ),
      );
      if (o.connectHint) {
        rows.push(tray.text(o.connectHint, { style: CAPTION_STYLE }));
      }
    }
    return tray.stack(rows, { gap: 2 });
  }
  var ICON_PX = 36;
  function trayHeader(tray, opts = {}) {
    const title = String(opts.title ?? "Local Catalog Manager");
    const iconUrl =
      opts.iconUrl == null
        ? "https://raw.githubusercontent.com/Carloss616/seanime-extensions/main/src/plugins/local-catalog-manager/assets/icon.png"
        : String(opts.iconUrl);
    const subtitle =
      opts.subtitle != null
        ? String(opts.subtitle)
        : opts.title != null
          ? String("Local Catalog Manager")
          : "";
    const wrapStyle = {
      overflowWrap: "break-word",
      wordBreak: "normal",
    };
    const textCol = [
      tray.text(title, {
        style: {
          fontWeight: "700",
          fontSize: "1.15rem",
          lineHeight: "1.2",
          letterSpacing: "0.01em",
          ...wrapStyle,
        },
      }),
    ];
    if (subtitle) {
      textCol.push(
        tray.text(subtitle, {
          style: {
            fontSize: "0.8rem",
            lineHeight: "1.3",
            opacity: "0.55",
            ...wrapStyle,
          },
        }),
      );
    }
    const row = [];
    if (iconUrl) {
      row.push(
        tray.img(iconUrl, {
          width: `${ICON_PX}px`,
          height: `${ICON_PX}px`,
          style: { borderRadius: "8px", objectFit: "contain", flexShrink: "0" },
        }),
      );
    }
    row.push(
      tray.stack(textCol, { gap: 1, style: { flex: "1", minWidth: "0" } }),
    );
    if (opts.right?.length) {
      row.push(
        tray.flex(opts.right, {
          gap: 2,
          style: { alignItems: "center", flexShrink: "0" },
        }),
      );
    }
    return tray.flex(row, { gap: 3, style: { alignItems: "center" } });
  }
  var STATUS_INTENT = {
    RELEASING: "success",
    FINISHED: "info",
    HIATUS: "warning",
    CANCELLED: "alert",
    NOT_YET_RELEASED: "gray",
  };
  function statusToPill(status) {
    if (!status) return;
    return {
      label: status.replace(/_/g, " ").toLowerCase(),
      intent: STATUS_INTENT[status] ?? "gray",
      className: "capitalize",
    };
  }
  var GITHUB_CLIENT_ID = "Ov23li6KslJmP3EaLxXj";
  function formatDeviceCode(json) {
    if ("device_code" in json) return { ok: true, start: json };
    return {
      ok: false,
      message: json.error ?? "malformed device-code response",
    };
  }
  function formatTokenResponse(json) {
    if ("access_token" in json) {
      return { type: "token", token: json.access_token };
    }
    if (json.error === "authorization_pending") return { type: "pending" };
    if (json.error === "slow_down") {
      return { type: "slow_down", interval: json.interval ?? 5 };
    }
    return {
      type: "error",
      message: json.error ?? "unexpected token response",
    };
  }

  class DeviceFlowClient {
    constructor(clientId, fetchFn) {
      this.baseUrl = "https://github.com/login";
      this.clientId = clientId;
      this.fetchFn = fetchFn;
    }
    headers() {
      return { Accept: "application/json", "Content-Type": "application/json" };
    }
    async requestDeviceCode(scope) {
      const res = await this.fetchFn(`${this.baseUrl}/device/code`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ client_id: this.clientId, scope }),
      });
      return formatDeviceCode(res.json());
    }
    async pollAccessToken(deviceCode) {
      const res = await this.fetchFn(`${this.baseUrl}/oauth/access_token`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          client_id: this.clientId,
          device_code: deviceCode,
          grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        }),
      });
      return formatTokenResponse(res.json());
    }
    async pollUntilToken(start, deps) {
      let interval = Math.max(1, start.interval);
      const deadline = Date.now() + start.expires_in * 1000;
      while (Date.now() < deadline) {
        deps.sleep(interval * 1000);
        const result = await this.pollAccessToken(start.device_code);
        if (result.type === "token")
          return { type: "token", token: result.token };
        if (result.type === "error") {
          return { type: "error", message: result.message };
        }
        if (result.type === "slow_down") {
          interval = Math.max(interval + 5, result.interval);
        }
      }
      return { type: "timeout" };
    }
  }
  function resolveUserPreferred(title) {
    if (typeof title === "string") {
      return title.trim() || undefined;
    }
    if (title && typeof title === "object") {
      const t = title;
      const v = t.userPreferred || t.english || t.romaji || t.native;
      return v?.trim() || undefined;
    }
    return;
  }
  function coerceTitle(title) {
    if (typeof title === "string") {
      const t = title.trim();
      return { userPreferred: t, english: t };
    }
    if (title && typeof title === "object") {
      const t = title;
      const up = t.userPreferred || t.english || t.romaji || t.native;
      return { ...t, userPreferred: up };
    }
    return {};
  }
  var PURGE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;
  var tombstoneOf = (item) => {
    const e = item;
    const id = Number(e?.id);
    if (!e || !Number.isInteger(id) || id < 1) return;
    if (typeof e.deletedAt !== "number" || !Number.isFinite(e.deletedAt))
      return;
    const updatedAt =
      typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt)
        ? e.updatedAt
        : e.deletedAt;
    return { id, updatedAt, deletedAt: e.deletedAt };
  };
  function parseNamespace(list, log2) {
    const byId = new Map();
    for (const item of list) {
      const entry = item;
      if (!entry || typeof entry !== "object") continue;
      const id = Number(entry.id);
      if (tombstoneOf(item)) {
        byId.delete(id);
        continue;
      }
      if (!Number.isInteger(id) || id < 1) {
        log2.warn("skipping entry with invalid id");
        continue;
      }
      if (!resolveUserPreferred(entry.title)) {
        log2.warn(`skipping entry ${id} with no title`);
        continue;
      }
      if (byId.has(id)) {
        log2.warn(`duplicate id ${id}, last wins`);
      }
      const out = {
        ...entry,
        id,
        title: coerceTitle(entry.title),
      };
      byId.set(id, out);
    }
    return Array.from(byId.values());
  }
  function parseCatalog(raw, log2) {
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return { manga: [], anime: [] };
      }
    }
    if (Array.isArray(data)) {
      return { manga: parseNamespace(data, log2), anime: [] };
    }
    if (data && typeof data === "object") {
      const doc = data;
      return {
        manga: Array.isArray(doc.manga) ? parseNamespace(doc.manga, log2) : [],
        anime: Array.isArray(doc.anime) ? parseNamespace(doc.anime, log2) : [],
      };
    }
    return { manga: [], anime: [] };
  }
  function parseTombstones(raw) {
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return [];
      }
    }
    const list = Array.isArray(data) ? data : data?.manga;
    if (!Array.isArray(list)) return [];
    const byId = new Map();
    for (const item of list) {
      const id = Number(item?.id);
      const tombstone = tombstoneOf(item);
      if (tombstone) byId.set(id, tombstone);
      else byId.delete(id);
    }
    return Array.from(byId.values());
  }
  var isTombstone = (row) => row.deletedAt != null;
  function replaceCatalog(rows, remote, now) {
    const ids = new Set(rows.map((e) => e.id));
    const gone = remote
      .filter((e) => !ids.has(e.id))
      .map((e) =>
        isTombstone(e) ? e : { id: e.id, updatedAt: now, deletedAt: now },
      );
    return [...rows.map((e) => ({ ...e, updatedAt: now })), ...gone].sort(
      (a, b) => a.id - b.id,
    );
  }
  var CATALOG_FILES = ["local-catalog.json", "seanime-local-catalog.json"];
  var PROGRESS_FILES = [
    "local-catalog-progress.json",
    "seanime-local-progress.json",
  ];
  function pickFile(files, names) {
    for (const name of names) {
      if (files[name]) return { name, content: files[name] };
    }
    return { name: names[0], content: "" };
  }
  async function readGistFile(client, gistId, names) {
    return pickFile(await client.getGistFiles(gistId, [...names]), names);
  }
  var CATALOG_VERSION = 2;
  var PROGRESS_VERSION = 1;
  var NEWER_FORMAT =
    "The local catalog was written by a newer app. Update to sync it.";
  function fileVersion(text) {
    try {
      const data = JSON.parse(text);
      return typeof data?.version === "number" ? data.version : 0;
    } catch {
      return 0;
    }
  }
  function assertWritable(text, known) {
    if (fileVersion(text) <= known) return;
    throw Object.assign(new Error(NEWER_FORMAT), { newerFormat: true });
  }
  var isNewerFormat = (e) => !!e?.newerFormat;
  var clientCacheQueryKeys = (opts) => {
    const keys = [];
    if (opts.catalog) {
      keys.push("CUSTOM-SOURCE-custom-source-list-manga");
    }
    if (opts.progress) {
      keys.push(
        "MANGA-get-manga-collection",
        "MANGA-get-anilist-manga-collection",
        "MANGA-get-manga-entry",
      );
    }
    return keys;
  };
  var SHARED_LIB_NAME = "local-catalog-manager";
  var SOURCE_PREFIX = "ext_custom_source_local-catalog";
  var GIST_DESCRIPTION = "Local catalog and progress sync";
  var K_GIST_ID = "gistId";
  var K_OWNER = "owner";
  var K_RAW_URL = "rawUrl";
  var K_CATALOG = "catalog";
  var K_UPDATED_AT = "updatedAt";
  var K_PROGRESS = "progress";
  var K_PROGRESS_UPDATED_AT = "progressUpdatedAt";
  var K_SYNC_PAUSED = "syncPaused";
  var K_DRIFT_REMOTE = "driftRemote";
  var K_DRIFT_FRESH_GIST = "driftFreshGist";
  var K_PROGRESS_DRIFT_REMOTE = "progressDriftRemote";
  var K_EXT_ID = "extId";
  var K_OAUTH_TOKEN = "oauthToken";
  var K_TOMBSTONES = "tombstones";
  var STORE_DRIFT_NOTIFIED = "driftNotified";
  var STORE_NEWER_FORMAT = "newerFormat";
  var STORE_NEWER_WARNED = "newerWarned";
  var SILENT_SYNC_COOLDOWN_MS = 1e4;
  function progressSkipKey(mediaId) {
    return `progress:skip:${mediaId}`;
  }
  var MAX_EXT_ID = 1023;
  function mediaIdFor(extId, localId, encode) {
    if (extId == null) return null;
    return encode(extId, localId);
  }
  async function discoverExtId(deps) {
    const cached = deps.getCachedExtId();
    if (cached != null) return cached;
    const lookupEntry = deps.getLookupEntry();
    if (lookupEntry) {
      const [, anyMediaId] = lookupEntry;
      const extId = deps.decodeExtId(anyMediaId);
      deps.setCachedExtId(extId);
      return extId;
    }
    const probeLocalId = deps.getProbeLocalId();
    if (probeLocalId == null) return null;
    for (let extId = 1; extId <= MAX_EXT_ID; extId++) {
      if (extId % 64 === 0) deps.sleep(0);
      const candidate = deps.encodeMediaId(extId, probeLocalId);
      try {
        const m = deps.getManga(candidate);
        if (m?.siteUrl && m.siteUrl.indexOf(deps.sourcePrefix) === 0) {
          deps.setCachedExtId(extId);
          return extId;
        }
      } catch (_) {}
    }
    return null;
  }
  async function resolveMediaId(localId, deps) {
    const cached = mediaIdFor(
      deps.getCachedExtId(),
      localId,
      deps.encodeMediaId,
    );
    if (cached != null) return cached;
    const extId = await discoverExtId(deps);
    if (extId == null) return null;
    return deps.encodeMediaId(extId, localId);
  }
  function localIdFromMediaId(mediaId, deps) {
    if (!deps.isCustomSourceId(mediaId)) return 0;
    let m;
    try {
      m = deps.getManga(mediaId) ?? undefined;
    } catch {
      m = undefined;
    }
    const siteUrl = m?.siteUrl ?? "";
    if (siteUrl.indexOf(deps.sourcePrefix) !== 0) return 0;
    return deps.decodeLocalId(mediaId);
  }
  var NONE = "-";
  var STATUS_OPTS = [
    { label: "—", value: NONE },
    { label: "Releasing", value: "RELEASING" },
    { label: "Finished", value: "FINISHED" },
    { label: "Hiatus", value: "HIATUS" },
    { label: "Cancelled", value: "CANCELLED" },
    { label: "Not yet released", value: "NOT_YET_RELEASED" },
  ];
  var FORMAT_OPTS = [
    { label: "—", value: NONE },
    { label: "Manga", value: "MANGA" },
    { label: "Novel", value: "NOVEL" },
    { label: "One-shot", value: "ONE_SHOT" },
  ];
  var PREFERRED_OPTS = [
    { label: "English", value: "english" },
    { label: "Romaji", value: "romaji" },
    { label: "Native", value: "native" },
  ];
  var MONTH_OPTS = [
    { label: "—", value: NONE },
    ...[
      "January",
      "February",
      "March",
      "April",
      "May",
      "June",
      "July",
      "August",
      "September",
      "October",
      "November",
      "December",
    ].map((label, i) => ({ label, value: String(i + 1) })),
  ];
  function parseOptionalNumber(s) {
    const v = Number((s ?? "").trim());
    return (s ?? "").trim() !== "" && Number.isFinite(v) ? v : undefined;
  }
  function parseCommaList(s) {
    const arr = (s ?? "")
      .split(",")
      .map((x) => x.trim())
      .filter((x) => x.length > 0);
    return arr.length > 0 ? arr : undefined;
  }
  var EMPTY_FORM_FIELDS = {
    romaji: "",
    english: "",
    native: "",
    preferred: "english",
    synonyms: "",
    cover: "",
    banner: "",
    description: "",
    genres: "",
    status: "",
    format: "",
    chapters: "",
    volumes: "",
    year: "",
    month: "",
    day: "",
    endYear: "",
    endMonth: "",
    endDay: "",
    isAdult: false,
    country: "",
    siteUrl: "",
    idMal: "",
    meanScore: "",
  };
  var readCatalogFormFields = (refs) => ({
    romaji: refs.romaji.current ?? "",
    english: refs.english.current ?? "",
    native: refs.native.current ?? "",
    preferred: refs.preferred.current ?? "english",
    synonyms: refs.synonyms.current ?? "",
    cover: refs.cover.current ?? "",
    banner: refs.banner.current ?? "",
    description: refs.description.current ?? "",
    genres: refs.genres.current ?? "",
    status: refs.status.current ?? "",
    format: refs.format.current ?? "",
    chapters: refs.chapters.current ?? "",
    volumes: refs.volumes.current ?? "",
    year: refs.year.current ?? "",
    month: refs.month.current ?? "",
    day: refs.day.current ?? "",
    endYear: refs.endYear.current ?? "",
    endMonth: refs.endMonth.current ?? "",
    endDay: refs.endDay.current ?? "",
    isAdult: !!refs.isAdult.current,
    country: refs.country.current ?? "",
    siteUrl: refs.siteUrl.current ?? "",
    idMal: refs.idMal.current ?? "",
    meanScore: refs.meanScore.current ?? "",
  });
  var writeCatalogFormFields = (refs, fields) => {
    refs.romaji.setValue(fields.romaji);
    refs.english.setValue(fields.english);
    refs.native.setValue(fields.native);
    refs.preferred.setValue(fields.preferred);
    refs.synonyms.setValue(fields.synonyms);
    refs.cover.setValue(fields.cover);
    refs.banner.setValue(fields.banner);
    refs.description.setValue(fields.description);
    refs.genres.setValue(fields.genres);
    refs.status.setValue(fields.status);
    refs.format.setValue(fields.format);
    refs.chapters.setValue(fields.chapters);
    refs.volumes.setValue(fields.volumes);
    refs.year.setValue(fields.year);
    refs.month.setValue(fields.month);
    refs.day.setValue(fields.day);
    refs.endYear.setValue(fields.endYear);
    refs.endMonth.setValue(fields.endMonth);
    refs.endDay.setValue(fields.endDay);
    refs.isAdult.setValue(fields.isAdult);
    refs.country.setValue(fields.country);
    refs.siteUrl.setValue(fields.siteUrl);
    refs.idMal.setValue(fields.idMal);
    refs.meanScore.setValue(fields.meanScore);
  };
  var preferredVariantKey = (t) => {
    const up = t?.userPreferred;
    if (up && up === t?.romaji) return "romaji";
    if (up && up === t?.native) return "native";
    return "english";
  };
  var optionalMediaEnum = (v) => {
    const trimmed = v.trim();
    return trimmed && trimmed !== NONE ? trimmed : undefined;
  };
  var catalogFormFieldsFromEntry = (e) => {
    if (!e) return EMPTY_FORM_FIELDS;
    const t = e.title;
    return {
      romaji: t?.romaji ?? "",
      english: t?.english ?? "",
      native: t?.native ?? "",
      preferred: preferredVariantKey(t),
      synonyms: (e.synonyms ?? []).join(", "),
      cover: e.coverImage?.extraLarge ?? e.coverImage?.large ?? "",
      banner: e.bannerImage ?? "",
      description: e.description ?? "",
      genres: (e.genres ?? []).join(", "),
      status: e.status ?? "",
      format: e.format ?? "",
      chapters: e.chapters != null ? String(e.chapters) : "",
      volumes: e.volumes != null ? String(e.volumes) : "",
      year: e.startDate?.year != null ? String(e.startDate.year) : "",
      month: e.startDate?.month != null ? String(e.startDate.month) : "",
      day: e.startDate?.day != null ? String(e.startDate.day) : "",
      endYear: e.endDate?.year != null ? String(e.endDate.year) : "",
      endMonth: e.endDate?.month != null ? String(e.endDate.month) : "",
      endDay: e.endDate?.day != null ? String(e.endDate.day) : "",
      isAdult: !!e.isAdult,
      country: e.countryOfOrigin ?? "",
      siteUrl: e.siteUrl ?? "",
      idMal: e.idMal != null ? String(e.idMal) : "",
      meanScore: e.meanScore != null ? String(e.meanScore) : "",
    };
  };
  var catalogEntryFromFormFields = (id, existing, fields, now = Date.now()) => {
    const cover = fields.cover.trim() || undefined;
    const sd = {
      year: parseOptionalNumber(fields.year),
      month: parseOptionalNumber(fields.month),
      day: parseOptionalNumber(fields.day),
    };
    const ed = {
      year: parseOptionalNumber(fields.endYear),
      month: parseOptionalNumber(fields.endMonth),
      day: parseOptionalNumber(fields.endDay),
    };
    const hasSd = sd.year != null || sd.month != null || sd.day != null;
    const hasEd = ed.year != null || ed.month != null || ed.day != null;
    const romaji = fields.romaji.trim() || undefined;
    const english = fields.english.trim() || undefined;
    const native = fields.native.trim() || undefined;
    const pref = fields.preferred || "english";
    const userPreferred =
      (pref === "romaji" ? romaji : pref === "native" ? native : english) ||
      english ||
      romaji ||
      native;
    return {
      ...existing,
      id,
      type: "MANGA",
      updatedAt: now,
      title: { romaji, english, native, userPreferred },
      synonyms: parseCommaList(fields.synonyms),
      coverImage: cover
        ? {
            ...existing?.coverImage,
            extraLarge: cover,
            large: cover,
            medium: cover,
          }
        : undefined,
      bannerImage: fields.banner.trim() || undefined,
      description: fields.description.trim() || undefined,
      genres: parseCommaList(fields.genres),
      status: optionalMediaEnum(fields.status),
      format: optionalMediaEnum(fields.format),
      chapters: parseOptionalNumber(fields.chapters),
      volumes: parseOptionalNumber(fields.volumes),
      startDate: hasSd ? sd : undefined,
      endDate: hasEd ? ed : undefined,
      isAdult: fields.isAdult ? true : undefined,
      countryOfOrigin: fields.country.trim() || undefined,
      siteUrl: fields.siteUrl.trim() || undefined,
      idMal: parseOptionalNumber(fields.idMal),
      meanScore: parseOptionalNumber(fields.meanScore),
    };
  };
  var formatTs = (ms) => {
    if (!ms) return "—";
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  var formatListStatus = (status) => {
    if (!status) return "—";
    return status.replace(/_/g, " ").toLowerCase();
  };
  var ent = (n) => `${n} ${n === 1 ? "entry" : "entries"}`;
  function parseGistId(input) {
    const trimmed = input.trim();
    if (!trimmed) return null;
    if (/^[a-f0-9]+$/i.test(trimmed)) return trimmed;
    const m = trimmed.match(
      /gist\.github(?:usercontent)?\.com\/[^/]+\/([a-f0-9]+)/i,
    );
    return m ? m[1] : null;
  }
  var detectImportKind = (raw) => {
    let data;
    try {
      data = JSON.parse(raw);
    } catch {
      return "invalid";
    }
    if (Array.isArray(data)) return "catalog";
    if (!data || typeof data !== "object") return "invalid";
    const obj = data;
    if (Array.isArray(obj.manga)) return "catalog";
    if (obj.manga && typeof obj.manga === "object") return "progress";
    if (obj.entries && typeof obj.entries === "object") return "progress";
    return "invalid";
  };
  var LEGACY_TO_CURRENT = {
    lcm_gist_id: "gistId",
    lcm_owner: "owner",
    lcm_raw_url: "rawUrl",
    lcm_catalog: "catalog",
    lcm_updated_at: "updatedAt",
    lcm_next_id: "nextId",
    lcm_progress: "progress",
    lcm_progress_updated_at: "progressUpdatedAt",
    lcm_sync_paused: "syncPaused",
    lcm_drift_remote: "driftRemote",
    lcm_drift_fresh_gist: "driftFreshGist",
    lcm_progress_drift_remote: "progressDriftRemote",
    lcm_ext_id: "extId",
    lcm_oauth_token: "oauthToken",
  };
  function migrateStorageKeys() {
    for (const oldKey of Object.keys(LEGACY_TO_CURRENT)) {
      if (!$storage.has(oldKey)) continue;
      const newKey = LEGACY_TO_CURRENT[oldKey];
      if (!$storage.has(newKey)) {
        $storage.set(newKey, $storage.get(oldKey));
      }
      $storage.remove(oldKey);
    }
  }
  function wrapUpdateEntryWithSkip(mediaId, fn) {
    $store.set(progressSkipKey(mediaId), true);
    try {
      fn();
    } finally {
      $store.remove(progressSkipKey(mediaId));
    }
  }
  var stringFieldDiff = (local, remote) => {
    if (local === undefined) return false;
    return String(local) !== String(remote ?? "");
  };
  var numericFieldDiff = (local, remote) => {
    if (local === undefined) return false;
    return Number(local) !== Number(remote ?? 0);
  };
  var hasEntryProgressDrift = (rowProgress, seanimeData, lookupReady) => {
    if (!rowProgress) return false;
    return (
      !lookupReady ||
      !seanimeData ||
      stringFieldDiff(rowProgress.status, seanimeData.status) ||
      numericFieldDiff(rowProgress.progress, seanimeData.progress) ||
      numericFieldDiff(rowProgress.score, seanimeData.score)
    );
  };
  function emptyDoc() {
    return { version: 1, updatedAt: 0, manga: {}, anime: {} };
  }
  function parseEntries(src, log2, label) {
    const out = {};
    if (!src || typeof src !== "object") return out;
    for (const [k, v] of Object.entries(src)) {
      if (!v || typeof v !== "object") continue;
      const updatedAt = typeof v.updatedAt === "number" ? v.updatedAt : 0;
      if (typeof v.updatedAt !== "number") {
        log2.warn(`${label} entry ${k} missing updatedAt, treating as 0`);
      }
      const { scoreRaw, ...rest } = v;
      if (scoreRaw != null && Number(scoreRaw) > 0 && rest.score == null) {
        rest.score = scoreRaw;
      }
      out[k] = { ...rest, updatedAt };
    }
    return out;
  }
  function parseProgress(raw, log2) {
    if (raw == null || raw === "") return emptyDoc();
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return emptyDoc();
      }
    }
    if (!data || typeof data !== "object") {
      return emptyDoc();
    }
    if (typeof data.version === "number" && data.version !== 1) {
      log2.warn(
        `progress.json version ${data.version} unknown, keeping entries`,
      );
    }
    return {
      version: typeof data.version === "number" ? data.version : 1,
      updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
      manga: parseEntries(data.manga, log2, "progress"),
      anime: parseEntries(data.anime, log2, "anime"),
    };
  }
  function compareProgressKeys(a, b) {
    const na = Number(a);
    const nb = Number(b);
    const aNum = Number.isFinite(na);
    const bNum = Number.isFinite(nb);
    if (aNum && bNum) return na - nb;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (!value || typeof value !== "object") return value;
    const obj = value;
    const out = {};
    for (const k of Object.keys(obj).sort()) {
      if (obj[k] === null || obj[k] === undefined) continue;
      out[k] = sortKeys(obj[k]);
    }
    return out;
  }
  function serializeEntries(map) {
    const out = {};
    const ids = Object.keys(map).sort(compareProgressKeys);
    for (const id of ids) {
      const e = map[id];
      const sorted = {};
      for (const k of Object.keys(e).sort()) {
        const val = e[k];
        if (val === null || val === undefined) continue;
        if (k === "score" && Number(val) === 0) continue;
        sorted[k] = sortKeys(val);
      }
      out[id] = sorted;
    }
    return out;
  }
  function serializeProgress(doc) {
    const stable = {
      version: doc.version ?? 1,
      updatedAt: doc.updatedAt ?? 0,
      manga: serializeEntries(doc.manga),
      anime: serializeEntries(doc.anime ?? {}),
    };
    return JSON.stringify(stable, null, 2);
  }
  function mergeEntries(local, remote) {
    const out = {};
    const ids = new Set([...Object.keys(local), ...Object.keys(remote)]);
    for (const id of ids) {
      const l = local[id];
      const r = remote[id];
      if (!l) {
        out[id] = { ...r };
        continue;
      }
      if (!r) {
        out[id] = { ...l };
        continue;
      }
      const lu = l.updatedAt ?? 0;
      const ru = r.updatedAt ?? 0;
      if (lu !== ru) {
        out[id] = lu > ru ? { ...l } : { ...r };
        continue;
      }
      const lp = l.progress ?? 0;
      const rp = r.progress ?? 0;
      out[id] = lp >= rp ? { ...l } : { ...r };
    }
    return out;
  }
  function mergeProgress(local, remote, now = 0) {
    return {
      version: 1,
      updatedAt: now,
      manga: mergeEntries(local.manga, remote.manga),
      anime: mergeEntries(local.anime ?? {}, remote.anime ?? {}),
    };
  }
  function progressMangaEquals(a, b) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const k of aKeys) {
      if (!(k in b)) return false;
      const ae = a[k];
      const be = b[k];
      if (Number(ae.updatedAt ?? 0) !== Number(be.updatedAt ?? 0)) return false;
      if (Number(ae.progress ?? 0) !== Number(be.progress ?? 0)) return false;
      if (Number(ae.score ?? 0) !== Number(be.score ?? 0)) return false;
      if (Number(ae.repeat ?? 0) !== Number(be.repeat ?? 0)) return false;
      if (String(ae.startedAt ?? "") !== String(be.startedAt ?? ""))
        return false;
      if (String(ae.completedAt ?? "") !== String(be.completedAt ?? "")) {
        return false;
      }
      if (String(ae.status ?? "") !== String(be.status ?? "")) return false;
    }
    return true;
  }
  function createLogger() {
    const prefix = `[${"local-catalog-manager"}]`;
    return {
      log: (...args2) => console.log(prefix, ...args2),
      info: (...args2) => console.info(prefix, ...args2),
      warn: (...args2) => console.warn(prefix, ...args2),
      error: (...args2) => console.error(prefix, ...args2),
      debug: (...args2) => console.debug(prefix, ...args2),
    };
  }
  var log = createLogger();
  function applyRemote(merged, local, deps) {
    let applied = 0;
    let skipped = 0;
    for (const [localIdStr, entry] of Object.entries(merged.manga)) {
      if (!isLocalKey(localIdStr)) continue;
      const known = deps.inCollection?.(Number(localIdStr)) ?? false;
      if (!canAddToSeanime(entry) && !known) continue;
      const before = local.manga[localIdStr];
      if (before && (before.updatedAt ?? 0) >= (entry.updatedAt ?? 0)) continue;
      const mediaId = deps.mediaIdByLocalId.get(Number(localIdStr));
      if (mediaId == null) {
        skipped++;
        log.warn(
          `orphan progress for localId ${localIdStr} (not in collection)`,
        );
        continue;
      }
      deps.updateEntry(
        mediaId,
        entry.status,
        known ? entry.score : (entry.score ?? 0),
        known ? entry.progress : (entry.progress ?? 0),
        undefined,
        undefined,
      );
      applied++;
    }
    return { applied, skipped };
  }
  function isLocalKey(key) {
    return Number.isFinite(Number(key));
  }
  function canAddToSeanime(entry) {
    return entry.status != null && String(entry.status) !== "";
  }
  async function syncProgressRoundTrip(deps) {
    const files = await deps.client.getGistFiles(deps.gistId, [
      ...deps.files,
      ...CATALOG_FILES,
    ]);
    const { name, content } = pickFile(files, deps.files);
    const catalog = parseCatalog(
      pickFile(files, CATALOG_FILES).content,
      deps.log,
    );
    const ids = new Set(catalog.manga.map((e) => String(e.id)));
    const inCatalog = (doc) => {
      if (ids.size === 0) return doc;
      const manga = {};
      for (const k of Object.keys(doc.manga)) {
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
                : (deps.mediaIdByLocalId ?? new Map());
            return applyRemote(merged, deps.local, {
              updateEntry: deps.updateEntry,
              mediaIdByLocalId: lookup,
              inCollection: deps.inCollection,
            });
          })();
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
  var oauthToken = () => ($storage.get(K_OAUTH_TOKEN) ?? "").trim();
  var patToken = () => ($getUserPreference("githubToken") ?? "").trim();
  var register2 = (ctx) => {
    const {
      createLogger: createLogger2,
      GistClient,
      parseCatalog: parseCatalog2,
      resolveUserPreferred: resolveUserPreferred2,
      serializeCatalog,
      mergeCatalog,
      diffCatalog,
      catalogsEqual,
      remoteCoversLocal,
      randomLocalId,
      removeEntry,
      upsertEntry,
      validateEntry,
      decodeLocalId: decodeLocalId2,
      decodeExtId: decodeExtId2,
      encodeMediaId: encodeMediaId2,
      isCustomSourceId: isCustomSourceId2,
      buildMediaIdLookup,
      applyRemote: applyRemote2,
      detectOrphans,
      pruneOrphans,
      keepOtherAppsEntries,
      canAddToSeanime: canAddToSeanime2,
      pullProgress,
      pushProgress,
      parseProgress: parseProgress2,
      serializeProgress: serializeProgress2,
      mergeProgress: mergeProgress2,
      diffProgress,
    } = $shared.use(SHARED_LIB_NAME);
    const log2 = createLogger2();
    migrateStorageKeys();
    const tray = ctx.newTray({
      iconUrl:
        "https://raw.githubusercontent.com/Carloss616/seanime-extensions/main/src/plugins/local-catalog-manager/assets/icon.png",
      withContent: true,
    });
    const view = ctx.state("list");
    const entries = ctx.state($storage.get(K_CATALOG) ?? []);
    const editingId = ctx.state(0);
    const rawUrl = ctx.state($storage.get(K_RAW_URL) ?? "");
    const status = ctx.state("");
    const loadProgressDoc = () =>
      parseProgress2($storage.get(K_PROGRESS), log2);
    const progress = ctx.state(loadProgressDoc());
    const progressUpdated = ctx.state($storage.get(K_PROGRESS_UPDATED_AT) ?? 0);
    const progressStatus = ctx.state("");
    const newerFormat = ctx.state(!!$store.get(STORE_NEWER_FORMAT));
    function noteNewerFormat() {
      $store.set(STORE_NEWER_FORMAT, true);
      newerFormat.set(true);
      if ($store.get(STORE_NEWER_WARNED)) return;
      $store.set(STORE_NEWER_WARNED, true);
      ctx.toast.warning(NEWER_FORMAT);
    }
    const newerFormatFound = (e) => {
      if (isNewerFormat(e)) noteNewerFormat();
      return isNewerFormat(e);
    };
    const tombstones = () => $storage.get(K_TOMBSTONES) ?? [];
    const liveOf = (rows) => rows.filter((e) => !isTombstone(e));
    const rowsOf = (content) => [
      ...parseCatalog2(content, log2).manga,
      ...parseTombstones(content),
    ];
    const localEntryCount = () => Object.keys(progress.get().manga).length;
    const orphanCount = () => {
      const catalogIds = new Set(entries.get().map((e) => e.id));
      return detectOrphans(progress.get(), catalogIds).length;
    };
    async function pushProgressNow() {
      const gistId = effectiveGistId();
      if (!hasToken() || !gistId) {
        ctx.toast.error("Reading progress sync requires Gist mode");
        return;
      }
      if (hasDrift()) {
        ctx.toast.warning("Resolve catalog drift first (see banner at top)");
        return;
      }
      await runBusy("push-progress", async () => {
        progressStatus.set("Pushing…");
        try {
          const now = Date.now();
          const merged = await pushProgress(
            client(),
            gistId,
            PROGRESS_FILES,
            progress.get(),
            now,
          );
          progress.set(merged);
          progressUpdated.set(now);
          $storage.set(K_PROGRESS, merged);
          $storage.set(K_PROGRESS_UPDATED_AT, now);
          progressStatus.set(
            `Pushed ${Object.keys(merged.manga).length} entries`,
          );
        } catch (e) {
          log2.warn("push progress failed:", e);
          progressStatus.set(
            newerFormatFound(e) ? NEWER_FORMAT : `Push failed: ${String(e)}`,
          );
        }
      });
    }
    async function pullProgressNow() {
      const gistId = effectiveGistId();
      if (!hasToken() || !gistId) {
        ctx.toast.error("Reading progress sync requires Gist mode");
        return;
      }
      if (hasDrift()) {
        ctx.toast.warning("Resolve catalog drift first (see banner at top)");
        return;
      }
      await runBusy("pull-progress", async () => {
        progressStatus.set("Pulling…");
        try {
          const now = Date.now();
          const merged = await pullProgress(
            client(),
            gistId,
            PROGRESS_FILES,
            progress.get(),
            now,
          );
          const collection = await ctx.manga.getCollection();
          const lookup = buildMediaIdLookup(
            collection,
            SOURCE_PREFIX,
            decodeLocalId2,
            { extId: $storage.get(K_EXT_ID) ?? undefined },
          );
          const res = applyRemote2(merged, progress.get(), {
            updateEntry: applyEntryViaSeanime,
            mediaIdByLocalId: lookup,
            inCollection: (id) => lookup.has(id),
          });
          progress.set(merged);
          progressUpdated.set(now);
          $storage.set(K_PROGRESS, merged);
          $storage.set(K_PROGRESS_UPDATED_AT, now);
          progressStatus.set(
            `Pulled — applied ${res.applied}${res.skipped ? `, skipped ${res.skipped} orphan(s)` : ""}`,
          );
        } catch (e) {
          log2.warn("pull progress failed:", e);
          progressStatus.set(`Pull failed: ${String(e)}`);
        }
      });
    }
    async function reloadCatalog() {
      const gistId = effectiveGistId();
      if (!hasToken() || !gistId) {
        ctx.toast.info(
          "Add an entry to create a Gist, or create one in Gist Binding.",
        );
        return;
      }
      if (hasDrift()) {
        ctx.toast.warning("Resolve catalog drift first (see banner at top)");
        return;
      }
      await runBusy("reload-catalog", async () => {
        try {
          const file = await readGistFile(client(), gistId, CATALOG_FILES);
          const remote = parseCatalog2(file.content, log2).manga;
          const local = entries.get();
          const gone = parseTombstones(file.content);
          if (!remoteCoversLocal(local, [...remote, ...gone])) {
            pendingDrift.set({ local, remote });
            pauseSync(remote);
            ctx.toast.warning(
              `Drift detected: local ${ent(local.length)} vs remote ${ent(remote.length)}. Resolve in tray.`,
            );
            return;
          }
          persistLocal(remote, $storage.get(K_UPDATED_AT) ?? Date.now());
          status.set(`Reloaded · ${ent(remote.length)}`);
          ctx.toast.success(`Catalog reloaded — ${ent(remote.length)}`);
          invalidateClientCaches({ catalog: true });
        } catch (e) {
          ctx.toast.error(`Reload failed: ${e.message}`);
        }
      });
    }
    const applyEntryViaSeanime = (mediaId, status2, scoreRaw, prog) => {
      wrapUpdateEntryWithSkip(mediaId, () => {
        $anilist.updateEntry(
          mediaId,
          status2,
          scoreRaw,
          prog,
          undefined,
          undefined,
        );
      });
    };
    async function syncProgressInner() {
      const gistId = effectiveGistId();
      const now = Date.now();
      const localDoc = progress.get();
      const collection = await ctx.manga.getCollection();
      const lookup = buildMediaIdLookup(
        collection,
        SOURCE_PREFIX,
        decodeLocalId2,
        { extId: $storage.get(K_EXT_ID) ?? undefined },
      );
      const result = await syncProgressRoundTrip({
        client: client(),
        gistId,
        files: PROGRESS_FILES,
        local: localDoc,
        now,
        log: log2,
        mediaIdByLocalId: lookup,
        inCollection: (id) => lookup.has(id),
        updateEntry: applyEntryViaSeanime,
      });
      if (result.newerFormat) noteNewerFormat();
      progress.set(result.merged);
      progressUpdated.set(now);
      $storage.set(K_PROGRESS, result.merged);
      $storage.set(K_PROGRESS_UPDATED_AT, now);
      if (result.applied > 0) {
        try {
          $anilist.refreshMangaCollection();
        } catch (e) {
          log2.warn("refreshMangaCollection failed:", e);
        }
        invalidateClientCaches({ progress: true });
      }
      return { applied: result.applied, skipped: result.skipped };
    }
    let lastSilentSyncAt = 0;
    async function pullProgressSilent(reason) {
      const gistId = effectiveGistId();
      if (!hasToken() || !gistId) return;
      if (pendingDrift.get()) return;
      if (busyAction.get()) return;
      const nowMs = Date.now();
      if (nowMs - lastSilentSyncAt < SILENT_SYNC_COOLDOWN_MS) return;
      lastSilentSyncAt = nowMs;
      try {
        const hadProgressDrift = pendingProgressDrift.get() !== null;
        const res = await syncProgressInner();
        if (hadProgressDrift) {
          pendingProgressDrift.set(null);
          pauseProgressSync(null);
        }
        if (res.applied > 0) {
          ctx.toast.info(
            `Synced ${res.applied} progress update${res.applied === 1 ? "" : "s"} from remote (${reason})`,
          );
        }
      } catch (e) {
        log2.warn(`silent pull failed (${reason}):`, e);
      }
    }
    async function reloadProgress() {
      const gistId = effectiveGistId();
      if (!hasToken() || !gistId) {
        ctx.toast.error("Reading progress sync requires Gist mode");
        return;
      }
      if (pendingDrift.get()) {
        ctx.toast.warning("Resolve catalog drift first (see banner at top)");
        return;
      }
      await runBusy("reload-progress", async () => {
        progressStatus.set("Reloading…");
        try {
          const hadProgressDrift = pendingProgressDrift.get() !== null;
          const res = await syncProgressInner();
          if (hadProgressDrift) {
            pendingProgressDrift.set(null);
            pauseProgressSync(null);
          }
          progressStatus.set(
            `Reloaded — applied ${res.applied}${res.skipped ? `, skipped ${res.skipped} orphan(s)` : ""}${hadProgressDrift ? " · drift merged" : ""}`,
          );
        } catch (e) {
          log2.warn("reload progress failed:", e);
          progressStatus.set(`Reload failed: ${String(e)}`);
        }
      });
    }
    function invalidateClientCaches(opts) {
      const keys = clientCacheQueryKeys(opts);
      if (keys.length === 0) return;
      try {
        $app.invalidateClientQuery(keys);
      } catch (e) {
        log2.warn("invalidateClientQuery failed:", e);
      }
    }
    function persistProgress(next, updatedAt) {
      progress.set(next);
      progressUpdated.set(updatedAt);
      $storage.set(K_PROGRESS, next);
      $storage.set(K_PROGRESS_UPDATED_AT, updatedAt);
      const gistId = effectiveGistId();
      if (hasToken() && gistId && !hasDrift()) {
        pushProgress(client(), gistId, PROGRESS_FILES, next, updatedAt).catch(
          (e) => {
            if (!newerFormatFound(e)) log2.warn("progress push failed:", e);
          },
        );
      }
      invalidateClientCaches({ progress: true });
    }
    function cleanOrphans() {
      const catalogIds = new Set(entries.get().map((e) => e.id));
      const orphans = detectOrphans(progress.get(), catalogIds);
      if (!orphans.length) return;
      const now = Date.now();
      persistProgress(pruneOrphans(progress.get(), orphans, now), now);
      progressStatus.set(`Cleaned ${orphans.length} orphan(s)`);
    }
    function deleteOrphan(localId) {
      if (!progress.get().manga[String(localId)]) return;
      const now = Date.now();
      persistProgress(pruneOrphans(progress.get(), [localId], now), now);
      progressStatus.set(`Deleted orphan #${localId}`);
    }
    const getMangaSafe = (mediaId) => {
      try {
        return $anilist.getManga(mediaId);
      } catch {
        return;
      }
    };
    const extIdDeps = () => ({
      getCachedExtId: () => $storage.get(K_EXT_ID),
      setCachedExtId: (extId) => $storage.set(K_EXT_ID, extId),
      getLookupEntry: () => {
        const lookup = mediaIdLookup.get();
        if (!lookup || lookup.size === 0) return;
        return lookup.entries().next().value;
      },
      decodeExtId: decodeExtId2,
      getProbeLocalId: () => entries.get()[0]?.id,
      getManga: getMangaSafe,
      sourcePrefix: SOURCE_PREFIX,
      encodeMediaId: encodeMediaId2,
      sleep: $sleep,
    });
    async function applyProgress(localId) {
      const entry = progress.get().manga[String(localId)];
      if (!entry) return;
      await runBusy(`apply-progress-${localId}`, async () => {
        try {
          const mediaId = await resolveMediaId(localId, extIdDeps());
          if (mediaId == null) {
            ctx.toast.warning(
              `Couldn't resolve seanime mediaId for #${localId}. Make sure the local-catalog custom-source is installed and has this entry.`,
            );
            return;
          }
          const inCollection = mediaIdLookup.get()?.has(localId) ?? false;
          if (!inCollection && !canAddToSeanime2(entry)) {
            ctx.toast.info(
              `#${localId} has no status yet. Set one before adding it to seanime.`,
            );
            return;
          }
          if (!inCollection) {
            $anilist.addMediaToCollection([mediaId]);
          }
          $anilist.updateEntry(
            mediaId,
            entry.status,
            entry.score,
            entry.progress,
            undefined,
            undefined,
          );
          try {
            $anilist.refreshMangaCollection();
          } catch (e) {
            log2.warn("refreshMangaCollection failed:", e);
          }
          invalidateClientCaches({ progress: true });
          ctx.toast.success(
            inCollection
              ? `Applied progress for #${localId} to seanime`
              : `Added #${localId} to seanime + applied progress`,
          );
          try {
            const fresh = await ctx.manga.getCollection();
            refreshLookupsFromCollection(fresh);
          } catch (_) {}
        } catch (e) {
          ctx.toast.error(`Apply failed: ${e.message}`);
        }
      });
    }
    async function navigateToMangaEntry(localId) {
      await runBusy(`open-manga-${localId}`, async () => {
        try {
          const mediaId = await resolveMediaId(localId, extIdDeps());
          if (mediaId == null) {
            ctx.toast.warning(
              `Couldn't resolve seanime mediaId for #${localId}. Make sure the local-catalog custom-source is installed and has this entry.`,
            );
            return;
          }
          ctx.screen.navigateTo("/manga/entry", { id: String(mediaId) });
          tray.close();
        } catch (e) {
          ctx.toast.error(`Navigation failed: ${e.message}`);
        }
      });
    }
    const fRomaji = ctx.fieldRef("");
    const fEnglish = ctx.fieldRef("");
    const fNative = ctx.fieldRef("");
    const fPreferred = ctx.fieldRef("english");
    const fSynonyms = ctx.fieldRef("");
    const fCover = ctx.fieldRef("");
    const fBanner = ctx.fieldRef("");
    const fDescription = ctx.fieldRef("");
    const fGenres = ctx.fieldRef("");
    const fStatus = ctx.fieldRef("");
    const fFormat = ctx.fieldRef("");
    const fChapters = ctx.fieldRef("");
    const fVolumes = ctx.fieldRef("");
    const fYear = ctx.fieldRef("");
    const fMonth = ctx.fieldRef("");
    const fDay = ctx.fieldRef("");
    const fIsAdult = ctx.fieldRef(false);
    const fCountry = ctx.fieldRef("");
    const fSiteUrl = ctx.fieldRef("");
    const fIdMal = ctx.fieldRef("");
    const fMeanScore = ctx.fieldRef("");
    const fEndYear = ctx.fieldRef("");
    const fEndMonth = ctx.fieldRef("");
    const fEndDay = ctx.fieldRef("");
    const fJsonIn = ctx.fieldRef("");
    const fGistLink = ctx.fieldRef("");
    const catalogFormRefs = {
      romaji: fRomaji,
      english: fEnglish,
      native: fNative,
      preferred: fPreferred,
      synonyms: fSynonyms,
      cover: fCover,
      banner: fBanner,
      description: fDescription,
      genres: fGenres,
      status: fStatus,
      format: fFormat,
      chapters: fChapters,
      volumes: fVolumes,
      year: fYear,
      month: fMonth,
      day: fDay,
      endYear: fEndYear,
      endMonth: fEndMonth,
      endDay: fEndDay,
      isAdult: fIsAdult,
      country: fCountry,
      siteUrl: fSiteUrl,
      idMal: fIdMal,
      meanScore: fMeanScore,
    };
    const deleteArmedId = ctx.state(0);
    const bindingPrompt = ctx.state("");
    const localInfoExpanded = ctx.state(false);
    const orphansExpanded = ctx.state(false);
    const catalogJsonExpanded = ctx.state(false);
    const progressJsonExpanded = ctx.state(false);
    const mediaIdLookup = ctx.state(null);
    const seanimeListDataLookup = ctx.state(null);
    function refreshLookupsFromCollection(collection) {
      const extId = $storage.get(K_EXT_ID) ?? undefined;
      mediaIdLookup.set(
        buildMediaIdLookup(collection, SOURCE_PREFIX, decodeLocalId2, {
          extId,
        }),
      );
      const listData = new Map();
      for (const list of collection.lists ?? []) {
        for (const e of list.entries ?? []) {
          const mid = e.media?.id;
          if (typeof mid !== "number" || !isCustomSourceId2(mid)) continue;
          let isOurs = false;
          if (extId != null) {
            isOurs = decodeExtId2(mid) === extId;
          } else {
            const su = e.media?.siteUrl ?? "";
            isOurs = su.indexOf(SOURCE_PREFIX) === 0;
          }
          if (!isOurs) continue;
          listData.set(decodeLocalId2(mid), e.listData ?? {});
        }
      }
      seanimeListDataLookup.set(listData);
    }
    const entrySearch = ctx.state("");
    const fEntrySearch = ctx.fieldRef("");
    const persistedDriftRemote = $storage.has(K_DRIFT_REMOTE)
      ? ($storage.get(K_DRIFT_REMOTE) ?? [])
      : null;
    const persistedProgressRemote = $storage.has(K_PROGRESS_DRIFT_REMOTE)
      ? $storage.get(K_PROGRESS_DRIFT_REMOTE)
      : null;
    const progressDriftDead = (remote) => {
      const pd = diffProgress(progress.get(), remote);
      return pd.conflicts === 0 && pd.localOnly === 0 && pd.remoteOnly === 0;
    };
    const pendingDrift = ctx.state(
      persistedDriftRemote &&
        !catalogsEqual(entries.get(), persistedDriftRemote)
        ? { local: entries.get(), remote: persistedDriftRemote }
        : null,
    );
    const pendingProgressDrift = ctx.state(
      persistedProgressRemote && !progressDriftDead(persistedProgressRemote)
        ? { local: progress.get(), remote: persistedProgressRemote }
        : null,
    );
    const hasDrift = () =>
      pendingDrift.get() !== null || pendingProgressDrift.get() !== null;
    const recomputeSyncPause = () => {
      const anyDrift =
        $storage.has(K_DRIFT_REMOTE) || $storage.has(K_PROGRESS_DRIFT_REMOTE);
      if (anyDrift) {
        $storage.set(K_SYNC_PAUSED, true);
      } else {
        $storage.remove(K_SYNC_PAUSED);
        $store.remove(STORE_DRIFT_NOTIFIED);
      }
    };
    const pauseSync = (remote, opts = {}) => {
      if (remote !== null) {
        $storage.set(K_DRIFT_REMOTE, remote);
        if (opts.freshGist) $storage.set(K_DRIFT_FRESH_GIST, true);
      } else {
        $storage.remove(K_DRIFT_REMOTE);
        $storage.remove(K_DRIFT_FRESH_GIST);
      }
      recomputeSyncPause();
    };
    const pauseProgressSync = (remote) => {
      if (remote !== null) {
        $storage.set(K_PROGRESS_DRIFT_REMOTE, remote);
      } else {
        $storage.remove(K_PROGRESS_DRIFT_REMOTE);
      }
      recomputeSyncPause();
    };
    const busyAction = ctx.state("");
    const connecting = ctx.state(false);
    const deviceStart = ctx.state(null);
    const oauthTok = ctx.state(oauthToken());
    const runBusy = async (tag, fn) => {
      if (busyAction.get()) {
        ctx.toast.info("Another operation is running — try again in a moment");
        return;
      }
      busyAction.set(tag);
      try {
        await fn();
      } finally {
        busyAction.set("");
      }
    };
    const effToken = () => oauthTok.get() || patToken();
    const hasToken = () => effToken().length > 0;
    const client = () => new GistClient(effToken(), (u, i) => ctx.fetch(u, i));
    const writableFile = async (gistId, names, version) => {
      const file = await readGistFile(client(), gistId, names);
      assertWritable(file.content, version);
      return file;
    };
    const legacyGistUrl = ($getUserPreference("gistUrl") ?? "").trim();
    if (legacyGistUrl && !$storage.get(K_GIST_ID)) {
      const parsed = parseGistId(legacyGistUrl);
      if (parsed) {
        $storage.set(K_GIST_ID, parsed);
        log2.log("migrated legacy gistUrl config to $storage");
      }
    }
    const effectiveGistId = () => $storage.get(K_GIST_ID) ?? "";
    async function connectGitHub() {
      if (connecting.get()) return;
      connecting.set(true);
      try {
        const auth = new DeviceFlowClient(GITHUB_CLIENT_ID, (u, i) =>
          ctx.fetch(u, i),
        );
        const parsed = await auth.requestDeviceCode("gist");
        if (!parsed.ok) {
          ctx.toast.error(`GitHub login failed: ${parsed.message}`);
          return;
        }
        deviceStart.set(parsed.start);
        const result = await auth.pollUntilToken(parsed.start, {
          sleep: (ms) => $sleep(ms),
        });
        if (result.type === "token") {
          $storage.set(K_OAUTH_TOKEN, result.token);
          oauthTok.set(result.token);
          ctx.toast.success("Connected to GitHub");
        } else if (result.type === "error") {
          ctx.toast.error(`GitHub login failed: ${result.message}`);
        } else {
          ctx.toast.error("GitHub login timed out — try again");
        }
      } catch (e) {
        log2.warn("connectGitHub failed:", e);
        ctx.toast.error(`GitHub login failed: ${e.message}`);
      } finally {
        deviceStart.set(null);
        connecting.set(false);
      }
    }
    const disarmDelete = () => {
      if (bindingPrompt.get() === "delete") bindingPrompt.set("");
      if (deleteArmedId.get() !== 0) deleteArmedId.set(0);
    };
    const clearGistLocalState = () => {
      $storage.remove(K_GIST_ID);
      $storage.remove(K_OWNER);
      $storage.remove(K_RAW_URL);
      rawUrl.set("");
      pendingDrift.set(null);
      pauseSync(null);
      pendingProgressDrift.set(null);
      pauseProgressSync(null);
      $storage.remove(K_TOMBSTONES);
      $store.remove(STORE_NEWER_FORMAT);
      newerFormat.set(false);
    };
    async function createGistNow() {
      disarmDelete();
      if (!hasToken()) {
        ctx.toast.error("Add a GitHub token first");
        return;
      }
      if (effectiveGistId()) {
        ctx.toast.info("Already linked — unlink first to create a new one");
        return;
      }
      await runBusy("create-gist", async () => {
        try {
          const localEntries = entries.get();
          const initial = serializeCatalog([], Date.now());
          const info = await client().createGist(
            CATALOG_FILES[0],
            initial,
            GIST_DESCRIPTION,
          );
          $storage.set(K_GIST_ID, info.id);
          $storage.set(K_OWNER, info.owner);
          $storage.set(K_RAW_URL, info.rawUrl);
          rawUrl.set(info.rawUrl);
          if (localEntries.length > 0) {
            pendingDrift.set({ local: localEntries, remote: [] });
            pauseSync([], { freshGist: true });
            ctx.toast.warning(
              `Created gist ${info.id} — ${ent(localEntries.length)} local pending. Resolve in tray.`,
            );
          } else {
            ctx.toast.success(`Created gist ${info.id}`);
          }
        } catch (e) {
          ctx.toast.error(`Create failed: ${e.message}`);
        }
      });
    }
    async function linkExistingGist() {
      disarmDelete();
      if (!hasToken()) {
        ctx.toast.error("Add a GitHub token first");
        return;
      }
      const input = (fGistLink.current ?? "").trim();
      if (!input) {
        ctx.toast.error("Paste a gist URL or ID");
        return;
      }
      const parsed = parseGistId(input);
      if (!parsed) {
        ctx.toast.error("Couldn't parse a gist ID from that input");
        return;
      }
      await runBusy("link-gist", async () => {
        $storage.set(K_GIST_ID, parsed);
        $storage.set(K_OWNER, "");
        $storage.set(K_RAW_URL, "");
        rawUrl.set("");
        fGistLink.setValue("");
        bindingPrompt.set("");
        let remote = [];
        try {
          const { name } = await readGistFile(client(), parsed, CATALOG_FILES);
          const info = await client().getGistFileWithInfo(parsed, name);
          $storage.set(K_OWNER, info.owner);
          $storage.set(K_RAW_URL, info.rawUrl);
          rawUrl.set(info.rawUrl);
          remote = parseCatalog2(info.content, log2).manga;
        } catch (e) {
          ctx.toast.error(
            `Linked, but couldn't fetch remote catalog: ${e.message}. Use Pull to retry.`,
          );
          return;
        }
        const local = entries.get();
        if (remote.length === 0 && local.length === 0) {
          await syncProgressOnLink(parsed, "both empty");
          return;
        }
        if (local.length === 0) {
          persistLocal(remote, Date.now());
          await syncProgressOnLink(
            parsed,
            `pulled ${ent(remote.length)} from remote`,
          );
          return;
        }
        if (catalogsEqual(local, remote)) {
          await syncProgressOnLink(parsed, `in sync — ${ent(local.length)}`);
          return;
        }
        pendingDrift.set({ local, remote });
        pauseSync(remote);
        ctx.toast.warning(
          `Drift detected: local ${ent(local.length)} vs remote ${ent(remote.length)}. Resolve in tray.`,
        );
      });
    }
    async function syncProgressOnLink(gistId, catalogSummary) {
      try {
        const gistIdNow = effectiveGistId();
        if (!gistIdNow) {
          ctx.toast.success(`Linked to gist ${gistId} — ${catalogSummary}.`);
          return;
        }
        let remoteRaw = "";
        try {
          remoteRaw = (await readGistFile(client(), gistIdNow, PROGRESS_FILES))
            .content;
        } catch (_) {
          remoteRaw = "";
        }
        const remote = parseProgress2(remoteRaw, log2);
        const local = progress.get();
        const localCount = Object.keys(local.manga).length;
        const remoteCount = Object.keys(remote.manga).length;
        const d = diffProgress(local, remote);
        const progressDiverges =
          d.conflicts > 0 || d.localOnly > 0 || d.remoteOnly > 0;
        if (localCount > 0 && remoteCount > 0 && progressDiverges) {
          pendingProgressDrift.set({ local, remote });
          pauseProgressSync(remote);
          ctx.toast.warning(
            `Linked to gist ${gistId} — ${catalogSummary}. Progress drift: ${localCount} local vs ${remoteCount} remote (${d.conflicts} in conflict). Resolve in tray.`,
          );
          return;
        }
        const res = await syncProgressInner();
        const progSummary = `applied ${res.applied}${res.skipped ? `, skipped ${res.skipped} orphan(s)` : ""}`;
        ctx.toast.success(
          `Linked to gist ${gistId} — ${catalogSummary}. Progress ${progSummary}.`,
        );
      } catch (e) {
        log2.warn("progress sync after link failed:", e);
        ctx.toast.warning(
          `Linked to gist ${gistId} — ${catalogSummary}. Progress sync failed: ${e.message}. Use Reload progress to retry.`,
        );
      }
    }
    function unlinkGist() {
      disarmDelete();
      if (!effectiveGistId()) return;
      clearGistLocalState();
      ctx.toast.success(
        "Unlinked. Catalog + reading progress kept locally. Create or link a gist to push them.",
      );
    }
    async function resolveDrift(mode) {
      const drift = pendingDrift.get();
      if (!drift) return;
      await runBusy("resolve-drift", async () => {
        const now = Date.now();
        const gistId = effectiveGistId();
        if (!gistId) {
          let resolved;
          if (mode === "merge")
            resolved = mergeCatalog(drift.local, drift.remote);
          else if (mode === "local") resolved = drift.local;
          else resolved = drift.remote;
          persistLocal(resolved, now);
          pendingDrift.set(null);
          pauseSync(null);
          ctx.toast.success(`Drift resolved (${mode})`);
          return;
        }
        try {
          const file = await writableFile(
            gistId,
            CATALOG_FILES,
            CATALOG_VERSION,
          );
          const remote = rowsOf(file.content);
          let merged;
          if (mode === "merge")
            merged = mergeCatalog(
              [...drift.local, ...tombstones()],
              remote,
              now,
            );
          else if (mode === "local")
            merged = replaceCatalog(drift.local, remote, now);
          else merged = mergeCatalog([], remote, now);
          await client().updateGistFile(
            gistId,
            file.name,
            serializeCatalog(merged, now),
          );
          const live = liveOf(merged);
          $storage.set(K_TOMBSTONES, merged.filter(isTombstone));
          persistLocal(live, now);
          pendingDrift.set(null);
          pauseSync(null);
          ctx.toast.success(
            `Drift resolved (${mode}) — ${ent(live.length)} on both sides`,
          );
          invalidateClientCaches({ catalog: true });
        } catch (e) {
          if (!newerFormatFound(e))
            ctx.toast.error(`Resolve failed: ${e.message}`);
        }
      });
    }
    async function resolveProgressDrift(mode) {
      const drift = pendingProgressDrift.get();
      if (!drift) return;
      await runBusy("resolve-progress-drift", async () => {
        const now = Date.now();
        let resolved;
        if (mode === "merge") {
          resolved = mergeProgress2(drift.local, drift.remote, now);
        } else if (mode === "local") {
          resolved = {
            ...keepOtherAppsEntries(drift.local, drift.remote),
            updatedAt: now,
          };
        } else {
          resolved = { ...drift.remote, updatedAt: now };
        }
        try {
          const collection = await ctx.manga.getCollection();
          const lookup = buildMediaIdLookup(
            collection,
            SOURCE_PREFIX,
            decodeLocalId2,
            { extId: $storage.get(K_EXT_ID) ?? undefined },
          );
          const res = applyRemote2(resolved, drift.local, {
            updateEntry: applyEntryViaSeanime,
            mediaIdByLocalId: lookup,
            inCollection: (id) => lookup.has(id),
          });
          pendingProgressDrift.set(null);
          pauseProgressSync(null);
          persistProgress(resolved, now);
          const gistId = effectiveGistId();
          if (gistId) {
            try {
              const file = await writableFile(
                gistId,
                PROGRESS_FILES,
                PROGRESS_VERSION,
              );
              await client().updateGistFile(
                gistId,
                file.name,
                serializeProgress2(resolved),
              );
            } catch (e) {
              if (!newerFormatFound(e))
                log2.warn("push after progress drift resolve failed:", e);
            }
          }
          ctx.toast.success(
            `Progress drift resolved (${mode}) — applied ${res.applied}${res.skipped ? `, skipped ${res.skipped} orphan(s)` : ""}`,
          );
        } catch (e) {
          ctx.toast.error(`Progress drift resolve failed: ${e.message}`);
        }
      });
    }
    function cancelProgressDrift() {
      if (!pendingProgressDrift.get()) return;
      pendingProgressDrift.set(null);
      pauseProgressSync(null);
      ctx.toast.info(
        "Progress drift dismissed. Local progress kept; remote untouched. Use Reload progress later to retry.",
      );
    }
    function cancelDriftLink() {
      const wasFresh = $storage.get(K_DRIFT_FRESH_GIST) === true;
      const gistId = effectiveGistId();
      pendingDrift.set(null);
      pauseSync(null);
      $storage.remove(K_GIST_ID);
      $storage.remove(K_OWNER);
      $storage.remove(K_RAW_URL);
      rawUrl.set("");
      if (wasFresh && gistId) {
        client()
          .deleteGist(gistId)
          .then(() => {
            log2.log(`cleaned up fresh gist ${gistId}`);
          })
          .catch((e) => {
            log2.warn("cleanup of fresh gist failed:", e);
          });
        ctx.toast.info(
          "Link cancelled. Local catalog kept. Empty gist deleted from GitHub.",
        );
      } else {
        ctx.toast.info("Link cancelled. Local catalog kept unchanged.");
      }
    }
    async function deleteGistRemotely() {
      const gistId = effectiveGistId();
      if (!gistId || !hasToken()) {
        bindingPrompt.set("");
        return;
      }
      await runBusy("delete-gist", async () => {
        try {
          await client().deleteGist(gistId);
          clearGistLocalState();
          bindingPrompt.set("");
          ctx.toast.success(
            `Deleted gist ${gistId} from GitHub. Local catalog + progress kept.`,
          );
        } catch (e) {
          ctx.toast.error(`Delete failed: ${e.message}`);
        }
      });
    }
    function persistLocal(next, updatedAt) {
      entries.set(next);
      $storage.set(K_CATALOG, next);
      $storage.set(K_UPDATED_AT, updatedAt);
      invalidateClientCaches({ catalog: true });
    }
    function allocId() {
      const taken = new Set(entries.get().map((e) => e.id));
      for (const k of Object.keys(progress.get().manga)) taken.add(Number(k));
      for (const t of tombstones()) taken.add(t.id);
      return randomLocalId(taken);
    }
    async function push(next, { gone, replace = false } = {}) {
      const updatedAt = Date.now();
      if (!hasToken()) {
        if (replace && effectiveGistId()) {
          ctx.toast.warning("Connect GitHub to replace the gist's catalog.");
          return;
        }
        if (gone && effectiveGistId())
          $storage.set(K_TOMBSTONES, [
            ...tombstones().filter((t) => t.id !== gone.id),
            gone,
          ]);
        persistLocal(next, updatedAt);
        status.set(next.length > 0 ? `Saved ${ent(next.length)} locally` : "");
        return;
      }
      if (hasDrift()) {
        ctx.toast.warning("Resolve catalog drift first (see banner at top)");
        return;
      }
      await runBusy("push-catalog", async () => {
        try {
          let gistId = effectiveGistId();
          const mine = [...next, ...tombstones(), ...(gone ? [gone] : [])];
          let merged;
          if (!gistId) {
            merged = mergeCatalog(mine, [], updatedAt);
            const info = await client().createGist(
              CATALOG_FILES[0],
              serializeCatalog(merged, updatedAt),
              GIST_DESCRIPTION,
            );
            $storage.set(K_GIST_ID, info.id);
            $storage.set(K_OWNER, info.owner);
            $storage.set(K_RAW_URL, info.rawUrl);
            rawUrl.set(info.rawUrl);
            gistId = info.id;
            ctx.toast.success(
              "Created Gist. Copy the raw URL into the source.",
            );
          } else {
            const file = await writableFile(
              gistId,
              CATALOG_FILES,
              CATALOG_VERSION,
            );
            const remote = rowsOf(file.content);
            merged = replace
              ? replaceCatalog(next, remote, updatedAt)
              : mergeCatalog(mine, remote, updatedAt);
            await client().updateGistFile(
              gistId,
              file.name,
              serializeCatalog(merged, updatedAt),
            );
          }
          const live = liveOf(merged);
          $storage.set(K_TOMBSTONES, merged.filter(isTombstone));
          persistLocal(live, updatedAt);
          status.set(`Synced ${ent(live.length)}`);
          invalidateClientCaches({ catalog: true });
        } catch (e) {
          if (!newerFormatFound(e))
            ctx.toast.error(`Sync failed: ${e.message}`);
        }
      });
    }
    async function pull() {
      const gistId = effectiveGistId();
      if (!effToken() || !gistId) {
        ctx.toast.info(
          "Nothing to pull yet — add an entry to create the Gist.",
        );
        return;
      }
      if (hasDrift()) {
        ctx.toast.warning("Resolve catalog drift first (see banner at top)");
        return;
      }
      await runBusy("pull-catalog", async () => {
        try {
          const { content } = await readGistFile(
            client(),
            gistId,
            CATALOG_FILES,
          );
          const remote = parseCatalog2(content, log2).manga;
          persistLocal(remote, Date.now());
          ctx.toast.success(`Pulled ${ent(remote.length)}`);
        } catch (e) {
          ctx.toast.error(`Pull failed: ${e.message}`);
        }
      });
    }
    function deleteEntry(id) {
      const now = Date.now();
      if (progress.get().manga[String(id)]) {
        persistProgress(pruneOrphans(progress.get(), [id], now), now);
      }
      push(removeEntry(entries.get(), id), {
        gone: { id, updatedAt: now, deletedAt: now },
      });
    }
    function openForm(id) {
      editingId.set(id);
      const e = entries.get().find((x) => x.id === id);
      writeCatalogFormFields(catalogFormRefs, catalogFormFieldsFromEntry(e));
      view.set("form");
    }
    ctx.registerEventHandler("lcm-new", () => {
      disarmDelete();
      openForm(0);
    });
    ctx.registerEventHandler("lcm-cancel", () => {
      disarmDelete();
      view.set("list");
    });
    ctx.registerEventHandler("lcm-pull", () => {
      disarmDelete();
      pull();
    });
    ctx.registerEventHandler("lcm-push-progress", () => {
      disarmDelete();
      pushProgressNow();
    });
    ctx.registerEventHandler("lcm-pull-progress", () => {
      disarmDelete();
      pullProgressNow();
    });
    ctx.registerEventHandler("lcm-reload-catalog", () => {
      disarmDelete();
      reloadCatalog();
    });
    ctx.registerEventHandler("lcm-reload-progress", () => {
      disarmDelete();
      reloadProgress();
    });
    ctx.registerEventHandler("lcm-clean-orphans", () => {
      disarmDelete();
      cleanOrphans();
    });
    ctx.registerEventHandler("lcm-create-gist", () => {
      createGistNow();
    });
    ctx.registerEventHandler("lcm-link-gist", () => {
      linkExistingGist();
    });
    ctx.registerEventHandler("lcm-drift-merge", () => {
      resolveDrift("merge");
    });
    ctx.registerEventHandler("lcm-drift-local-wins", () => {
      resolveDrift("local");
    });
    ctx.registerEventHandler("lcm-drift-remote-wins", () => {
      resolveDrift("remote");
    });
    ctx.registerEventHandler("lcm-drift-cancel", () => {
      cancelDriftLink();
    });
    ctx.registerEventHandler("lcm-progress-drift-merge", () => {
      resolveProgressDrift("merge");
    });
    ctx.registerEventHandler("lcm-progress-drift-local-wins", () => {
      resolveProgressDrift("local");
    });
    ctx.registerEventHandler("lcm-progress-drift-remote-wins", () => {
      resolveProgressDrift("remote");
    });
    ctx.registerEventHandler("lcm-progress-drift-cancel", () => {
      cancelProgressDrift();
    });
    ctx.registerEventHandler("lcm-unlink-gist", () => {
      unlinkGist();
    });
    ctx.registerEventHandler("lcm-show-raw-url", () => {
      disarmDelete();
      const url = rawUrl.get();
      if (!url) {
        ctx.toast.info(
          "Raw URL not stored yet — push once or pull to fetch it from GitHub",
        );
        return;
      }
      try {
        ctx.dom.clipboard.write(url);
        ctx.toast.success(`Raw URL copied — ${url}`);
      } catch (e) {
        log2.warn("clipboard write failed:", e);
        ctx.toast.info(url);
      }
    });
    ctx.registerEventHandler("lcm-binding-link-open", () => {
      bindingPrompt.set("link");
    });
    ctx.registerEventHandler("lcm-binding-delete-open", () => {
      bindingPrompt.set("delete");
    });
    ctx.registerEventHandler("lcm-binding-cancel", () => {
      bindingPrompt.set("");
      fGistLink.setValue("");
    });
    ctx.registerEventHandler("lcm-toggle-local", () => {
      localInfoExpanded.set(!localInfoExpanded.get());
    });
    ctx.registerEventHandler("lcm-delete-gist-confirm", () => {
      deleteGistRemotely();
    });
    ctx.registerEventHandler("lcm-connect-github", () => {
      connectGitHub();
    });
    ctx.registerEventHandler("lcm-disconnect-github", () => {
      $storage.set(K_OAUTH_TOKEN, "");
      oauthTok.set("");
      if (!patToken()) {
        pendingDrift.set(null);
        pauseSync(null);
        pendingProgressDrift.set(null);
        pauseProgressSync(null);
        bindingPrompt.set("");
      }
      ctx.toast.info(
        patToken()
          ? "GitHub login cleared (still connected via PAT config)"
          : "Disconnected from GitHub",
      );
    });
    ctx.registerEventHandler("lcm-toggle-orphans", () => {
      disarmDelete();
      orphansExpanded.set(!orphansExpanded.get());
    });
    ctx.registerEventHandler("lcm-toggle-catalog-json", () => {
      catalogJsonExpanded.set(!catalogJsonExpanded.get());
    });
    ctx.registerEventHandler("lcm-toggle-progress-json", () => {
      progressJsonExpanded.set(!progressJsonExpanded.get());
    });
    ctx.registerEventHandler("lcm-entry-search", () => {
      disarmDelete();
      entrySearch.set((fEntrySearch.current ?? "").trim());
    });
    ctx.registerEventHandler("lcm-entry-search-clear", () => {
      disarmDelete();
      entrySearch.set("");
      fEntrySearch.setValue("");
    });
    ctx.registerEventHandler("lcm-save", () => {
      const current = entries.get();
      const id = editingId.get() > 0 ? editingId.get() : allocId();
      const existing = current.find((x) => x.id === id);
      const entry = catalogEntryFromFormFields(
        id,
        existing,
        readCatalogFormFields(catalogFormRefs),
      );
      const err = validateEntry(entry);
      if (err) {
        ctx.toast.error(err);
        return;
      }
      const next = upsertEntry(current, entry);
      view.set("list");
      push(next);
    });
    const importFromField = (mode) => {
      const raw = (fJsonIn.current ?? "").trim();
      if (!raw) {
        ctx.toast.error("Paste a catalog or progress JSON first.");
        return;
      }
      const kind = detectImportKind(raw);
      if (kind === "invalid") {
        ctx.toast.error(
          "Unrecognized JSON shape — expected a catalog or progress dump.",
        );
        return;
      }
      try {
        if (kind === "catalog") {
          const imported = parseCatalog2(raw, log2).manga;
          if (imported.length === 0) {
            ctx.toast.error("Catalog JSON has no valid entries.");
            return;
          }
          const have = new Set(entries.get().map((e) => e.id));
          const now = Date.now();
          const next =
            mode === "merge"
              ? mergeCatalog(
                  entries.get(),
                  imported.map((e) =>
                    have.has(e.id) ? e : { ...e, updatedAt: now },
                  ),
                )
              : imported;
          push(next, { replace: mode === "replace" });
          fJsonIn.setValue("");
          ctx.toast.success(
            mode === "merge"
              ? `Catalog merged · ${ent(next.length)} total`
              : `Catalog replaced · ${ent(next.length)}`,
          );
        } else {
          const imported = parseProgress2(raw, log2);
          const importedCount = Object.keys(imported.manga).length;
          if (importedCount === 0) {
            ctx.toast.error("Progress JSON has no entries.");
            return;
          }
          const now = Date.now();
          const next =
            mode === "merge"
              ? mergeProgress2(progress.get(), imported, now)
              : { ...imported, updatedAt: now };
          persistProgress(next, now);
          fJsonIn.setValue("");
          const finalCount = Object.keys(next.manga).length;
          ctx.toast.success(
            mode === "merge"
              ? `Progress merged · ${finalCount} entries (LWW)`
              : `Progress replaced · ${finalCount} entries`,
          );
        }
      } catch (e) {
        ctx.toast.error(`Import failed: ${e.message}`);
      }
    };
    ctx.registerEventHandler("lcm-import-merge", () =>
      importFromField("merge"),
    );
    ctx.registerEventHandler("lcm-import-replace", () =>
      importFromField("replace"),
    );
    const sectionHeader = (label) => tray.text(label, { style: LABEL_STYLE });
    const statCard = (value, label) =>
      tray.stack(
        [
          tray.text(value, {
            style: {
              fontWeight: "700",
              fontSize: "1.3rem",
              lineHeight: "1.3",
            },
          }),
          tray.text(label, { style: LABEL_STYLE }),
        ],
        {
          gap: 1,
          style: {
            flex: "1",
            padding: "12px",
            borderRadius: "6px",
            background: "rgba(255,255,255,0.03)",
            border: "1px solid rgba(255,255,255,0.06)",
            minWidth: "0",
          },
        },
      );
    function hasEntryProgressDrift2(localId) {
      return hasEntryProgressDrift(
        progress.get().manga[String(localId)],
        seanimeListDataLookup.get()?.get(localId),
        seanimeListDataLookup.get() != null,
      );
    }
    function renderProgressSection() {
      const linked = hasToken() && !!effectiveGistId();
      const oCount = orphanCount();
      const oExpanded = orphansExpanded.get();
      const headerActions = [];
      if (linked) {
        headerActions.push(
          tray.button(
            busyAction.get() === "reload-progress" ? "Reloading…" : "↻ Reload",
            {
              onClick: "lcm-reload-progress",
              size: "sm",
              loading: busyAction.get() === "reload-progress",
            },
          ),
        );
      }
      if (oCount > 0) {
        headerActions.push(
          tray.tooltip(
            tray.button(`⚠️ ${oCount} orphan${oCount === 1 ? "" : "s"}`, {
              onClick: "lcm-toggle-orphans",
              size: "sm",
              intent: "warning-subtle",
            }),
            {
              text: oExpanded
                ? "Collapse orphan list"
                : "Expand to delete or apply each orphan",
            },
          ),
        );
      }
      const sub = [
        tray.flex(
          [
            tray.div([sectionHeader("\uD83D\uDCD6 READING PROGRESS")], {
              style: { flex: "1", alignSelf: "center" },
            }),
            ...headerActions,
          ],
          { gap: 2, style: { alignItems: "center" } },
        ),
        tray.flex(
          [
            statCard(String(localEntryCount()), "local entries"),
            statCard(formatTs(progressUpdated.get()), "last updated"),
          ],
          { gap: 2 },
        ),
      ];
      if (oCount > 0 && oExpanded) {
        const catalogIds = new Set(entries.get().map((e) => e.id));
        const orphanIds = detectOrphans(progress.get(), catalogIds);
        const orphanRows = orphanIds.map((id) => {
          const e = progress.get().manga[String(id)] ?? { updatedAt: 0 };
          const parts = [];
          if (e.status) parts.push(e.status.toLowerCase());
          if (e.progress != null) parts.push(`prog ${e.progress}`);
          if (e.score != null) parts.push(`score ${e.score}`);
          const summary = parts.length > 0 ? parts.join(" · ") : "(no data)";
          const applyBusy = busyAction.get() === `apply-progress-${id}`;
          return tray.flex(
            [
              tray.div(
                [
                  tray.span(`#${id}`, {
                    style: { fontWeight: "600", fontSize: "0.8rem" },
                  }),
                  tray.span(`  ${summary}`, {
                    style: { fontSize: "0.75rem", opacity: "0.65" },
                  }),
                ],
                { style: { flex: "1", alignSelf: "center", minWidth: "0" } },
              ),
              tray.tooltip(
                tray.button(applyBusy ? "…" : "\uD83D\uDCE4", {
                  onClick: ctx.eventHandler(`lcm-apply-progress-${id}`, () => {
                    applyProgress(id);
                  }),
                  size: "sm",
                  loading: applyBusy,
                }),
                {
                  text: "Try to apply this progress to seanime (works if catalog entry was re-added with same id)",
                },
              ),
              tray.tooltip(
                tray.button("⛔", {
                  onClick: ctx.eventHandler(`lcm-orphan-delete-${id}`, () => {
                    deleteOrphan(id);
                  }),
                  size: "sm",
                  intent: "alert-subtle",
                }),
                { text: "Delete this orphan from progress.json" },
              ),
            ],
            {
              gap: 2,
              style: {
                alignItems: "center",
                padding: "8px",
                borderRadius: "4px",
                background: "rgba(255,255,255,0.02)",
              },
            },
          );
        });
        sub.push(
          tray.stack(orphanRows, { gap: 2 }),
          tray.flex(
            [
              tray.button("⛔ Delete all orphans", {
                onClick: "lcm-clean-orphans",
                size: "sm",
                intent: "alert-subtle",
              }),
            ],
            { style: { justifyContent: "flex-end" } },
          ),
        );
      }
      if (progressStatus.get()) {
        sub.push(
          tray.text(progressStatus.get(), {
            style: {
              fontSize: "0.75rem",
              opacity: "0.6",
              fontStyle: "italic",
            },
          }),
        );
      }
      return tray.stack(sub, { gap: 2 });
    }
    function renderConnect() {
      const start = deviceStart.get();
      const oauth = oauthTok.get();
      const connected = hasToken();
      const via = oauth ? "GitHub login" : patToken() ? "PAT" : "";
      return githubConnect(tray, {
        deviceStart: start,
        title: "\uD83C\uDF10 Sync",
        connecting: connecting.get(),
        connected,
        disconnectable: !!oauth,
        connectEvent: "lcm-connect-github",
        disconnectEvent: "lcm-disconnect-github",
        status: { connected, via },
        connectHint: "or set a GitHub PAT in the plugin config",
      });
    }
    function renderBindingPrompt() {
      if (!hasToken()) return null;
      const gid = effectiveGistId();
      const prompt = bindingPrompt.get();
      if (prompt === "link" && !gid) {
        const linkBusy = busyAction.get() === "link-gist";
        return tray.flex(
          [
            tray.div(
              [tray.input("Paste gist URL or ID", { fieldRef: fGistLink })],
              { style: { flex: "1", minWidth: "0" } },
            ),
            tray.button(linkBusy ? "Linking…" : "\uD83D\uDD17 Link", {
              onClick: "lcm-link-gist",
              size: "sm",
              loading: linkBusy,
            }),
            tray.button("Cancel", {
              onClick: "lcm-binding-cancel",
              size: "sm",
              intent: "gray-subtle",
            }),
          ],
          {
            gap: 2,
            style: {
              alignItems: "end",
            },
          },
        );
      }
      if (prompt === "delete" && gid) {
        const deleteBusy = busyAction.get() === "delete-gist";
        const shortId = gid.length > 12 ? `${gid.slice(0, 12)}…` : gid;
        return tray.stack(
          [
            tray.alert({
              title: `Delete gist ${shortId} from GitHub?`,
              description:
                "Irreversible. Your local catalog + reading progress are kept — only the remote gist is removed.",
              intent: "alert",
            }),
            alertActions(tray, [
              tray.flex(
                [
                  tray.button(deleteBusy ? "Deleting…" : "⛔ Delete gist", {
                    onClick: "lcm-delete-gist-confirm",
                    intent: "alert",
                    loading: deleteBusy,
                  }),
                  tray.button("✕ Cancel", {
                    onClick: "lcm-binding-cancel",
                  }),
                ],
                { gap: 2 },
              ),
            ]),
          ],
          { gap: 2 },
        );
      }
      return null;
    }
    function renderSync() {
      if (hasToken()) {
        const statusLine = status.get();
        const newer = newerFormat.get() || !!$store.get(STORE_NEWER_FORMAT);
        const items2 = [];
        if (newer)
          items2.push(
            tray.alert({
              title: "Update to sync",
              description: NEWER_FORMAT,
              intent: "warning",
            }),
          );
        if (statusLine)
          items2.push(
            tray.text(statusLine, {
              style: {
                fontSize: "0.75rem",
                opacity: "0.6",
              },
            }),
          );
        if (items2.length === 0) return null;
        return tray.stack(items2, { gap: 2 });
      }
      const localCount = entries.get().length;
      const jsonOut = serializeCatalog(
        entries.get(),
        $storage.get(K_UPDATED_AT) ?? Date.now(),
      );
      const expanded = localInfoExpanded.get();
      const items = [];
      if (expanded) {
        items.push(
          tray.alert({
            title: "Plugin and custom-source can't sync directly",
            description:
              "Seanime sandboxes extensions, so the plugin can't push to the source for you. Copy the JSON below into the custom-source's Inline catalog JSON field after each edit. \uD83D\uDCA1 Or Connect GitHub above for Gist mode — automatic sync, no copy-paste.",
            intent: "info",
          }),
        );
      }
      if (status.get()) {
        items.push(
          tray.text(status.get(), {
            style: { fontSize: "0.8rem", opacity: "0.7" },
          }),
        );
      }
      const hintStyle = {
        fontSize: "0.75rem",
        opacity: "0.6",
      };
      const renderCodeBlockSection = (opts) => {
        const out = [
          tray.flex(
            [
              tray.div([sectionHeader(opts.label)], {
                style: { flex: "1", alignSelf: "center" },
              }),
              tray.tooltip(
                tray.button(opts.expanded ? "↑" : "↓", {
                  onClick: opts.toggleEvent,
                  size: "sm",
                }),
                {
                  text: opts.expanded ? "Collapse" : opts.expandTooltip,
                },
              ),
            ],
            { gap: 2, style: { alignItems: "center" } },
          ),
        ];
        if (opts.expanded) {
          out.push(
            tray.div(
              [
                tray.text(opts.content, {
                  style: {
                    fontFamily: "monospace",
                    fontSize: "0.7rem",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-all",
                    userSelect: "all",
                    cursor: "text",
                  },
                }),
              ],
              {
                style: {
                  padding: "8px",
                  borderRadius: "4px",
                  background: "rgba(255,255,255,0.04)",
                  maxHeight: "160px",
                  overflow: "auto",
                },
              },
            ),
            tray.text(opts.hint, { style: hintStyle }),
          );
        }
        return out;
      };
      items.push(
        ...renderCodeBlockSection({
          label: "{...} GENERATED INLINE CATALOG JSON",
          content: jsonOut,
          expanded: catalogJsonExpanded.get(),
          toggleEvent: "lcm-toggle-catalog-json",
          expandTooltip:
            "Expand catalog JSON (copy & paste into custom-source's Inline catalog JSON setting)",
          hint: "Copy the content and paste into the custom-source's <Inline catalog JSON> setting.",
        }),
      );
      items.push(
        ...renderCodeBlockSection({
          label: "{...} GENERATED INLINE PROGRESS JSON",
          content: serializeProgress2(progress.get()),
          expanded: progressJsonExpanded.get(),
          toggleEvent: "lcm-toggle-progress-json",
          expandTooltip:
            "Expand progress JSON (backup / inspection — not consumed by the custom-source)",
          hint: "Backup / inspection only — the custom-source doesn't consume this file. Reading state lives here regardless of gist mode.",
        }),
      );
      const localProgressCount = Object.keys(progress.get().manga).length;
      const hasLocalData = localCount > 0 || localProgressCount > 0;
      const importButtons = hasLocalData
        ? [
            tray.tooltip(
              tray.button("\uD83D\uDD00 Merge", {
                onClick: "lcm-import-merge",
              }),
              {
                text: "Auto-detect catalog/progress: catalog keeps local on id conflicts; progress uses per-entry LWW by updatedAt",
              },
            ),
            tray.tooltip(
              tray.button("⤵️ Replace", {
                onClick: "lcm-import-replace",
                intent: "alert-subtle",
              }),
              {
                text: "Auto-detect catalog/progress: wipe local and use the JSON instead",
              },
            ),
          ]
        : [
            tray.button("\uD83D\uDCE5 Import", {
              onClick: "lcm-import-replace",
              intent: "primary",
            }),
          ];
      items.push(
        tray.flex(
          [
            tray.div(
              [
                tray.input("{...} Paste a catalog or progress JSON", {
                  fieldRef: fJsonIn,
                }),
              ],
              { style: { flex: "1", minWidth: "0" } },
            ),
            ...importButtons,
          ],
          { gap: 2, style: { alignItems: "end" } },
        ),
        tray.text(
          hasLocalData
            ? "Type is auto-detected. Merge keeps local data on conflicts; Replace wipes the corresponding doc only."
            : "Paste a catalog OR progress JSON — the type is auto-detected.",
          { style: hintStyle },
        ),
      );
      return tray.stack(items, { gap: 2 });
    }
    function renderList() {
      const allEntries = entries.get();
      const drifting = hasDrift();
      const q = entrySearch.get().toLowerCase();
      const list = q
        ? allEntries.filter((e) => {
            const title = (resolveUserPreferred2(e.title) ?? "").toLowerCase();
            if (title.includes(q)) return true;
            const syns = e.synonyms ?? [];
            return syns.some((s) => s.toLowerCase().includes(q));
          })
        : allEntries;
      const rows = list.map((e) => {
        const title = resolveUserPreferred2(e.title) ?? "(untitled)";
        const rowProg = progress.get().manga[String(e.id)]?.progress;
        const row = {
          cover: e.coverImage?.extraLarge ?? e.coverImage?.large,
          title,
          year: e.startDate?.year,
          chapter: rowProg ?? undefined,
          opacity: drifting ? 0.5 : 1,
        };
        row.status = statusToPill(e.status);
        if (!drifting) {
          const inListMediaId = mediaIdLookup.get()?.get(e.id);
          const computedMediaId = mediaIdFor(
            $storage.get(K_EXT_ID),
            e.id,
            encodeMediaId2,
          );
          const resolvedMediaId = inListMediaId ?? computedMediaId;
          const openBusy = busyAction.get() === `open-manga-${e.id}`;
          const tooltipText = openBusy
            ? "Opening …"
            : resolvedMediaId
              ? `Open in seanime · media #${resolvedMediaId}${inListMediaId == null ? " · not in your list" : ""}`
              : `Open in seanime · resolves on click`;
          row.openInPlace = {
            onClick: ctx.eventHandler(`lcm-open-manga-${e.id}`, () => {
              navigateToMangaEntry(e.id);
            }),
            tooltip: tooltipText,
          };
        }
        const actions = [];
        if (!drifting) {
          const rowProgress = progress.get().manga[String(e.id)];
          if (rowProgress) {
            const seanimeData = seanimeListDataLookup.get()?.get(e.id);
            const inListForApply = seanimeData != null;
            const applyRowBusy = busyAction.get() === `apply-progress-${e.id}`;
            const hasDriftRow = hasEntryProgressDrift2(e.id);
            if (hasDriftRow || applyRowBusy) {
              const progSummary = [
                rowProgress.status?.toLowerCase(),
                rowProgress.progress != null
                  ? `prog ${rowProgress.progress}`
                  : "",
                rowProgress.score != null ? `score ${rowProgress.score}` : "",
              ]
                .filter(Boolean)
                .join(" · ");
              const applyTooltip = inListForApply
                ? `Push local progress to seanime · drift detected · ${progSummary || "(no data)"}`
                : `Add to your list + push local progress · ${progSummary || "(no data)"}`;
              actions.push(
                tray.tooltip(
                  tray.button(applyRowBusy ? "…" : "\uD83D\uDCE4", {
                    onClick: ctx.eventHandler(
                      `lcm-apply-progress-${e.id}`,
                      () => {
                        applyProgress(e.id);
                      },
                    ),
                    size: "sm",
                    loading: applyRowBusy,
                  }),
                  { text: applyTooltip },
                ),
              );
            }
          }
          actions.push(
            tray.tooltip(
              tray.button("⚙️", {
                onClick: ctx.eventHandler(`lcm-edit-${e.id}`, () =>
                  openForm(e.id),
                ),
                size: "sm",
              }),
              { text: "Edit" },
            ),
          );
          const delArmed = deleteArmedId.get() === e.id;
          actions.push(
            tray.tooltip(
              tray.button(delArmed ? "⛔?" : "⛔", {
                onClick: ctx.eventHandler(`lcm-del-${e.id}`, () => {
                  if (deleteArmedId.get() === e.id) {
                    deleteArmedId.set(0);
                    deleteEntry(e.id);
                  } else {
                    disarmDelete();
                    deleteArmedId.set(e.id);
                    ctx.toast.warning(
                      "Click ⛔ again to delete — also clears reading progress",
                    );
                  }
                }),
                size: "sm",
                intent: delArmed ? "alert" : "alert-subtle",
              }),
              {
                text: delArmed
                  ? "Click again to delete (also clears its reading progress)"
                  : "Delete",
              },
            ),
          );
        }
        row.actions = actions;
        return row;
      });
      const inlineActions = drifting
        ? []
        : [
            tray.button("+ New", {
              onClick: "lcm-new",
              intent: "primary",
              size: "sm",
            }),
          ];
      if (!drifting && hasToken() && effectiveGistId()) {
        inlineActions.push(
          tray.button(
            busyAction.get() === "reload-catalog" ? "Reloading…" : "↻ Reload",
            {
              onClick: "lcm-reload-catalog",
              size: "sm",
              loading: busyAction.get() === "reload-catalog",
            },
          ),
        );
      }
      const entriesSection = entryList(tray, {
        headerLabel: "ENTRIES",
        rows,
        totalCount: allEntries.length,
        searchActive: q.length > 0,
        searchFieldRef: fEntrySearch,
        searchPlaceholder: "Search entries…",
        onSearch: "lcm-entry-search",
        onClearSearch: "lcm-entry-search-clear",
        inlineActions,
        emptyText: "No entries yet. Click + New to add one.",
        noMatchText: `No entries match "${q}".`,
        showSearchRow: !drifting,
      });
      if (hasToken()) {
        const layers = [];
        const actionBox = (buttonRows) => alertActions(tray, buttonRows);
        const drift = pendingDrift.get();
        if (drift) {
          const d = diffCatalog(drift.local, drift.remote);
          const resolveBusy = busyAction.get() === "resolve-drift";
          layers.push(
            tray.stack(
              [
                tray.alert({
                  title: "Drift detected",
                  description: `Local has ${ent(drift.local.length)}, remote has ${ent(drift.remote.length)}. ${d.conflicts > 0 ? `${d.conflicts} id(s) in conflict.` : "No id conflicts."} Sync is paused until you resolve — pick one:`,
                  intent: "warning",
                }),
                actionBox([
                  tray.flex(
                    [
                      tray.button(
                        resolveBusy ? "Merging…" : "\uD83D\uDD00 Merge",
                        {
                          onClick: "lcm-drift-merge",
                          intent: "primary",
                          loading: resolveBusy,
                        },
                      ),
                      tray.button("↑ Local wins", {
                        onClick: "lcm-drift-local-wins",
                      }),
                    ],
                    { gap: 2 },
                  ),
                  tray.flex(
                    [
                      tray.button("↓ Remote wins", {
                        onClick: "lcm-drift-remote-wins",
                      }),
                      tray.button("✕ Cancel link", {
                        onClick: "lcm-drift-cancel",
                      }),
                    ],
                    { gap: 2 },
                  ),
                ]),
              ],
              { gap: 2 },
            ),
          );
        }
        const progressDrift = pendingProgressDrift.get();
        if (progressDrift && !drift) {
          const pd = diffProgress(progressDrift.local, progressDrift.remote);
          const localCount = Object.keys(progressDrift.local.manga).length;
          const remoteCount = Object.keys(progressDrift.remote.manga).length;
          const resolveProgBusy = busyAction.get() === "resolve-progress-drift";
          layers.push(
            tray.stack(
              [
                tray.alert({
                  title: "Reading progress drift",
                  description: `Local has ${localCount} ${localCount === 1 ? "entry" : "entries"}, remote has ${remoteCount}. ${pd.conflicts > 0 ? `${pd.conflicts} id(s) in conflict.` : "No id conflicts."}${pd.localOnly + pd.remoteOnly > 0 ? ` ${pd.localOnly} local-only · ${pd.remoteOnly} remote-only.` : ""} Progress sync paused — Merge uses per-entry LWW (recommended); Local/Remote take one side wholesale.`,
                  intent: "warning",
                }),
                actionBox([
                  tray.flex(
                    [
                      tray.button(
                        resolveProgBusy ? "Merging…" : "\uD83D\uDD00 Merge",
                        {
                          onClick: "lcm-progress-drift-merge",
                          intent: "primary",
                          loading: resolveProgBusy,
                        },
                      ),
                      tray.button("↑ Local wins", {
                        onClick: "lcm-progress-drift-local-wins",
                      }),
                    ],
                    { gap: 2 },
                  ),
                  tray.flex(
                    [
                      tray.button("↓ Remote wins", {
                        onClick: "lcm-progress-drift-remote-wins",
                      }),
                      tray.button("✕ Dismiss", {
                        onClick: "lcm-progress-drift-cancel",
                      }),
                    ],
                    { gap: 2 },
                  ),
                ]),
              ],
              { gap: 2 },
            ),
          );
        }
        const bindingBanner = renderBindingPrompt();
        if (bindingBanner) layers.push(bindingBanner);
        const connect = renderConnect();
        if (connect) layers.push(connect);
        const sync = renderSync();
        if (sync) layers.push(sync);
        if (!drift && !progressDrift) {
          layers.push(renderProgressSection());
        }
        layers.push(entriesSection);
        return tray.stack(joinDividers(tray, layers), { gap: 3 });
      }
      const localSync = renderSync();
      return tray.stack(
        joinDividers(tray, [
          renderConnect(),
          localSync,
          renderProgressSection(),
          entriesSection,
        ]),
        { gap: 3 },
      );
    }
    function renderFormHeader() {
      const isNew = editingId.get() === 0;
      const back = tray.button("← Back", {
        onClick: "lcm-cancel",
        size: "sm",
        intent: "gray-subtle",
      });
      if (isNew) {
        return trayHeader(tray, {
          title: "New entry",
          iconUrl: "",
          right: [back],
        });
      }
      const id = editingId.get();
      const entry = entries.get().find((x) => x.id === id);
      const title = resolveUserPreferred2(entry?.title) ?? `#${id}`;
      const cover = String(
        entry?.coverImage?.extraLarge ?? entry?.coverImage?.large ?? "",
      );
      return trayHeader(tray, {
        title,
        subtitle: "Edit catalog entry",
        iconUrl: cover || undefined,
        right: [back],
      });
    }
    function renderFormProgressSection() {
      const isNew = editingId.get() === 0;
      const id = editingId.get();
      const rowProgress = isNew ? undefined : progress.get().manga[String(id)];
      const applyBusy = busyAction.get() === `apply-progress-${id}`;
      const showApply =
        !isNew && !!rowProgress && (hasEntryProgressDrift2(id) || applyBusy);
      const drifting = hasDrift();
      const headerActions = [];
      if (!isNew && !drifting) {
        const openBusy = busyAction.get() === `open-manga-${id}`;
        const inListMediaId = mediaIdLookup.get()?.get(id);
        const computedMediaId = mediaIdFor(
          $storage.get(K_EXT_ID),
          id,
          encodeMediaId2,
        );
        const resolvedMediaId = inListMediaId ?? computedMediaId;
        const openTooltip = openBusy
          ? "Opening …"
          : resolvedMediaId
            ? `Open in seanime · media #${resolvedMediaId}${inListMediaId == null ? " · not in your list" : ""}`
            : "Open in seanime · resolves on click";
        headerActions.push(
          tray.tooltip(
            tray.button(openBusy ? "Opening…" : "Open →", {
              onClick: ctx.eventHandler(`lcm-form-open-manga-${id}`, () => {
                navigateToMangaEntry(id);
              }),
              size: "sm",
              intent: "gray-subtle",
              loading: openBusy,
            }),
            { text: openTooltip },
          ),
        );
      }
      if (showApply) {
        headerActions.push(
          tray.tooltip(
            tray.button(applyBusy ? "Applying…" : "\uD83D\uDCE4 Apply", {
              onClick: ctx.eventHandler(`lcm-form-apply-progress-${id}`, () => {
                applyProgress(id);
              }),
              size: "sm",
              intent: "primary-subtle",
              loading: applyBusy,
            }),
            { text: "Push local progress to seanime" },
          ),
        );
      }
      const headerRow = tray.flex(
        [
          tray.div([sectionHeader("READING PROGRESS")], {
            style: { flex: "1", alignSelf: "center" },
          }),
          ...headerActions,
        ],
        { gap: 2, style: { alignItems: "center" } },
      );
      if (isNew) {
        return tray.stack(
          [
            headerRow,
            tray.text("Tracked after the entry is saved.", {
              style: CAPTION_STYLE,
            }),
          ],
          { gap: 2 },
        );
      }
      if (!rowProgress) {
        return tray.stack(
          [
            headerRow,
            tray.text("No local reading progress yet.", {
              style: CAPTION_STYLE,
            }),
          ],
          { gap: 2 },
        );
      }
      const seanimeData = seanimeListDataLookup.get()?.get(id);
      const sub = [
        headerRow,
        tray.flex(
          [
            statCard(
              rowProgress.progress != null ? String(rowProgress.progress) : "—",
              "chapter",
            ),
            statCard(formatListStatus(rowProgress.status), "status"),
            statCard(
              rowProgress.score != null && rowProgress.score > 0
                ? String(rowProgress.score)
                : "—",
              "score",
            ),
          ],
          { gap: 2 },
        ),
      ];
      if (seanimeData) {
        const seanimeSummary = [
          formatListStatus(seanimeData.status),
          seanimeData.progress != null ? `c.${seanimeData.progress}` : "",
          seanimeData.score != null && Number(seanimeData.score) > 0
            ? `score ${seanimeData.score}`
            : "",
        ]
          .filter(Boolean)
          .join(" · ");
        sub.push(
          tray.text(`In seanime: ${seanimeSummary || "(no data)"}`, {
            style: CAPTION_STYLE,
          }),
        );
      } else if (seanimeListDataLookup.get() != null) {
        sub.push(
          tray.text("Not in your seanime list yet.", { style: CAPTION_STYLE }),
        );
      }
      return tray.stack(sub, { gap: 2 });
    }
    function renderForm() {
      const isNew = editingId.get() === 0;
      const gistMode = hasToken() && !!effectiveGistId();
      return tray.stack(
        [
          ...(isNew && gistMode
            ? [
                tray.alert({
                  title: "New entries need the unversioned Catalog URL",
                  description:
                    "New entries only show if the source's Catalog URL is the unversioned gist raw URL (no /<sha>/). Copy it with the \uD83D\uDCCB button in Gist binding.",
                  intent: "info",
                }),
              ]
            : []),
          tray.text("TITLE *", { style: LABEL_STYLE }),
          tray.input("English", {
            placeholder: "Solo Leveling",
            fieldRef: fEnglish,
          }),
          tray.input("Romaji", {
            placeholder: "Na Honjaman Level Up",
            fieldRef: fRomaji,
          }),
          tray.input("Native", {
            placeholder: "나 혼자만 레벨업",
            fieldRef: fNative,
          }),
          tray.select("Preferred display title", {
            options: PREFERRED_OPTS,
            fieldRef: fPreferred,
          }),
          divider(tray),
          tray.text("OPTIONAL", { style: LABEL_STYLE }),
          tray.input("Synonyms (comma-separated)", {
            placeholder: "e.g. Alias 1, Alias 2",
            fieldRef: fSynonyms,
          }),
          tray.input("Cover URL", {
            placeholder: "https://…",
            fieldRef: fCover,
          }),
          tray.input("Banner URL", {
            placeholder: "https://…",
            fieldRef: fBanner,
          }),
          tray.input("Description", { textarea: true, fieldRef: fDescription }),
          tray.input("Genres (comma-separated)", {
            placeholder: "e.g. Action, Adventure",
            fieldRef: fGenres,
          }),
          tray.flex(
            [
              tray.div(
                [
                  tray.select("Status", {
                    options: STATUS_OPTS,
                    fieldRef: fStatus,
                  }),
                ],
                { style: { flex: "1", minWidth: "0" } },
              ),
              tray.div(
                [
                  tray.select("Format", {
                    options: FORMAT_OPTS,
                    fieldRef: fFormat,
                  }),
                ],
                { style: { flex: "1", minWidth: "0" } },
              ),
            ],
            { gap: 2 },
          ),
          tray.input("Chapters", { fieldRef: fChapters }),
          tray.input("Volumes", { fieldRef: fVolumes }),
          tray.flex(
            [
              tray.div(
                [
                  tray.input("Start year", {
                    placeholder: "YYYY",
                    fieldRef: fYear,
                  }),
                ],
                {
                  style: { flex: "1", minWidth: "0" },
                },
              ),
              tray.div(
                [
                  tray.select("Start month", {
                    options: MONTH_OPTS,
                    fieldRef: fMonth,
                  }),
                ],
                { style: { flex: "1", minWidth: "0" } },
              ),
              tray.div(
                [
                  tray.input("Start day", {
                    placeholder: "DD",
                    fieldRef: fDay,
                  }),
                ],
                {
                  style: { flex: "1", minWidth: "0" },
                },
              ),
            ],
            { gap: 2 },
          ),
          tray.flex(
            [
              tray.div(
                [
                  tray.input("End year", {
                    placeholder: "YYYY",
                    fieldRef: fEndYear,
                  }),
                ],
                {
                  style: { flex: "1", minWidth: "0" },
                },
              ),
              tray.div(
                [
                  tray.select("End month", {
                    options: MONTH_OPTS,
                    fieldRef: fEndMonth,
                  }),
                ],
                { style: { flex: "1", minWidth: "0" } },
              ),
              tray.div(
                [
                  tray.input("End day", {
                    placeholder: "DD",
                    fieldRef: fEndDay,
                  }),
                ],
                {
                  style: { flex: "1", minWidth: "0" },
                },
              ),
            ],
            { gap: 2 },
          ),
          tray.input("Country", { placeholder: "e.g. JP", fieldRef: fCountry }),
          tray.input("Site URL", {
            placeholder: "https://…",
            fieldRef: fSiteUrl,
          }),
          tray.flex(
            [
              tray.div(
                [
                  tray.input("idMal", {
                    placeholder: "e.g. 113138",
                    fieldRef: fIdMal,
                  }),
                ],
                { style: { flex: "1", minWidth: "0" } },
              ),
              tray.div(
                [
                  tray.input("Mean score", {
                    placeholder: "0-100",
                    fieldRef: fMeanScore,
                  }),
                ],
                {
                  style: { flex: "1", minWidth: "0" },
                },
              ),
            ],
            { gap: 2 },
          ),
          tray.switch("Adult", { fieldRef: fIsAdult }),
          tray.flex(
            [
              tray.button("Save", { onClick: "lcm-save", intent: "primary" }),
              tray.button("Cancel", { onClick: "lcm-cancel" }),
            ],
            { gap: 2 },
          ),
        ],
        { gap: 2 },
      );
    }
    const currentLocalId = ctx.state(0);
    const localIdFromMediaId2 = (mediaId) =>
      localIdFromMediaId(mediaId, {
        isCustomSourceId: isCustomSourceId2,
        getManga: getMangaSafe,
        sourcePrefix: SOURCE_PREFIX,
        decodeLocalId: decodeLocalId2,
      });
    const pageBtn = ctx.action.newMangaPageButton({
      label: "\uD83D\uDDC2️",
      intent: "gray-subtle",
      tooltipText: "Edit local entry",
    });
    pageBtn.onClick((e) => {
      const local = localIdFromMediaId2(e.media.id);
      if (local && entries.get().some((x) => x.id === local)) {
        openForm(local);
        tray.open();
      } else {
        ctx.toast.info("This entry is not from local-catalog.");
      }
    });
    tray.render(() => {
      if (view.get() === "form") {
        return tray.stack(
          joinDividers(tray, [
            renderFormHeader(),
            renderFormProgressSection(),
            renderForm(),
          ]),
          { gap: 3 },
        );
      }
      const gid = effectiveGistId();
      let right;
      if (hasToken()) {
        const menuItems = gid
          ? [
              tray.dropdownMenuItem(
                tray.text("\uD83D\uDCCB Copy raw catalog URL"),
                {
                  onClick: "lcm-show-raw-url",
                },
              ),
              tray.dropdownMenuItem(tray.text("\uD83D\uDD13 Unlink gist"), {
                onClick: "lcm-unlink-gist",
              }),
              tray.dropdownMenuItem(tray.text("⛔ Delete gist remotely…"), {
                className: ALERT_MENU_ITEM_STYLE,
                onClick: "lcm-binding-delete-open",
              }),
            ]
          : [
              tray.dropdownMenuItem(tray.text("＋ Create new gist"), {
                onClick: "lcm-create-gist",
              }),
              tray.dropdownMenuItem(
                tray.text("\uD83D\uDD17 Link existing gist…"),
                {
                  onClick: "lcm-binding-link-open",
                },
              ),
            ];
        right = [
          gid
            ? tray.badge("\uD83D\uDD17 Linked", { intent: "success" })
            : tray.badge("\uD83D\uDD13 Not linked", { intent: "gray" }),
          tray.dropdownMenu({
            trigger: tray.button("⋮", {
              size: "sm",
              intent: "gray-subtle",
              disabled: !!pendingDrift.get(),
            }),
            items: menuItems,
          }),
        ];
      } else {
        const expanded = localInfoExpanded.get();
        right = [
          tray.badge("\uD83D\uDCBB Device only", { intent: "gray" }),
          tray.tooltip(
            tray.button(expanded ? "△" : "⚠️", {
              onClick: "lcm-toggle-local",
              size: "sm",
            }),
            {
              text: expanded
                ? "Collapse local limitation"
                : "Show local limitation",
            },
          ),
        ];
      }
      const header = trayHeader(tray, {
        subtitle: hasToken() ? "Gist mode" : "Local mode",
        right,
      });
      return tray.stack(joinDividers(tray, [header, renderList()]), { gap: 3 });
    });
    if (persistedDriftRemote && pendingDrift.get() === null) pauseSync(null);
    if (persistedProgressRemote && pendingProgressDrift.get() === null) {
      pauseProgressSync(null);
    }
    ctx.screen.onNavigate((e) => {
      const id = e.searchParams?.id ? parseInt(e.searchParams.id, 10) : 0;
      const local = id > 0 ? localIdFromMediaId2(id) : 0;
      currentLocalId.set(local);
      if (local > 0) {
        pullProgressSilent("opened entry");
      }
    });
    ctx.screen.loadCurrent();
    ctx.effect(() => {
      if (currentLocalId.get() > 0) pageBtn.mount();
      else pageBtn.unmount();
    }, [currentLocalId]);
    const autoSync = ($getUserPreference("autoSync") ?? "false") === "true";
    if (autoSync && hasToken()) {
      const mins = Math.max(
        5,
        Number($getUserPreference("syncIntervalMinutes") ?? "30") || 30,
      );
      const expr =
        mins < 60 ? `*/${mins} * * * *` : `0 */${Math.round(mins / 60)} * * *`;
      try {
        ctx.cron.add("lcm-auto-pull", expr, () => {
          if (effectiveGistId()) {
            reloadCatalog();
            reloadProgress();
          }
        });
        ctx.cron.start();
      } catch (e) {
        ctx.toast.error(`Auto-sync schedule failed: ${e.message}`);
      }
    }
    tray.onOpen(() => {
      progress.set(loadProgressDoc());
      progressUpdated.set($storage.get(K_PROGRESS_UPDATED_AT) ?? 0);
      (async () => {
        try {
          const collection = await ctx.manga.getCollection();
          refreshLookupsFromCollection(collection);
        } catch (e) {
          log2.warn("mediaIdLookup refresh failed:", e);
        }
        if ($storage.get(K_EXT_ID) == null) {
          try {
            const result = await discoverExtId(extIdDeps());
            if (result != null) {
              try {
                const fresh = await ctx.manga.getCollection();
                refreshLookupsFromCollection(fresh);
              } catch (_) {}
            }
          } catch (e) {
            log2.warn("extId discovery failed:", e);
          }
        }
        await pullProgressSilent("tray opened");
        const local = currentLocalId.get();
        if (
          view.get() === "list" &&
          local > 0 &&
          entries.get().some((x) => x.id === local)
        ) {
          openForm(local);
        }
      })();
    });
    tray.onClose(() => {
      bindingPrompt.set("");
      localInfoExpanded.set(false);
      orphansExpanded.set(false);
      catalogJsonExpanded.set(false);
      progressJsonExpanded.set(false);
      disarmDelete();
    });
  };
  return register2(...args);
};

// src/plugins/local-catalog-manager/modules/shared-lib.ts
var sharedLib = (...args) => {
  var EXT_ID_OFFSET = 2147483648;
  var LOCAL_ID_RANGE = 1099511627776;
  function isCustomSourceId(mediaId) {
    return mediaId >= EXT_ID_OFFSET;
  }
  function decodeLocalId(mediaId) {
    return (mediaId - EXT_ID_OFFSET) % LOCAL_ID_RANGE;
  }
  function decodeExtId(mediaId) {
    return Math.floor((mediaId - EXT_ID_OFFSET) / LOCAL_ID_RANGE);
  }
  function encodeMediaId(extId, localId) {
    return EXT_ID_OFFSET + extId * LOCAL_ID_RANGE + localId;
  }

  class GistClient {
    constructor(token, fetchFn) {
      this.baseUrl = "https://api.github.com";
      this.token = token;
      this.fetchFn = fetchFn;
    }
    headers() {
      return {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/vnd.github+json",
        "Content-Type": "application/json",
      };
    }
    rawUrl(owner, id, filename) {
      return `https://gist.githubusercontent.com/${owner}/${id}/raw/${filename}`;
    }
    async createGist(filename, content, description) {
      const res = await this.fetchFn(`${this.baseUrl}/gists`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          public: false,
          description,
          files: { [filename]: { content } },
        }),
      });
      if (!res.ok) {
        throw new Error(`createGist failed: ${res.status} ${res.text()}`);
      }
      const data = res.json();
      const id = data.id ?? "";
      const owner = data.owner?.login ?? "";
      return {
        id,
        owner,
        rawUrl: this.rawUrl(owner, id, filename),
      };
    }
    async getGistFile(id, filename) {
      const res = await this.fetchFn(`${this.baseUrl}/gists/${id}`, {
        method: "GET",
        headers: this.headers(),
      });
      if (!res.ok) {
        throw new Error(`getGist failed: ${res.status} ${res.text()}`);
      }
      const data = res.json();
      return data.files?.[filename]?.content ?? "";
    }
    async getGistFileWithInfo(id, filename) {
      const res = await this.fetchFn(`${this.baseUrl}/gists/${id}`, {
        method: "GET",
        headers: this.headers(),
      });
      if (!res.ok) {
        throw new Error(`getGist failed: ${res.status} ${res.text()}`);
      }
      const data = res.json();
      const owner = data.owner?.login ?? "";
      return {
        owner,
        rawUrl: this.rawUrl(owner, id, filename),
        content: data.files?.[filename]?.content ?? "",
      };
    }
    async updateGistFile(id, filename, content) {
      const res = await this.fetchFn(`${this.baseUrl}/gists/${id}`, {
        method: "PATCH",
        headers: this.headers(),
        body: JSON.stringify({ files: { [filename]: { content } } }),
      });
      if (!res.ok) {
        throw new Error(`updateGist failed: ${res.status} ${res.text()}`);
      }
    }
    async getGistFiles(id, filenames) {
      const res = await this.fetchFn(`${this.baseUrl}/gists/${id}`, {
        method: "GET",
        headers: this.headers(),
      });
      if (!res.ok) {
        throw new Error(`getGist failed: ${res.status} ${res.text()}`);
      }
      const data = res.json();
      const out = {};
      for (const name of filenames) {
        out[name] = data.files?.[name]?.content ?? "";
      }
      return out;
    }
    async updateGistFiles(id, files) {
      const body = { files: {} };
      for (const [name, content] of Object.entries(files)) {
        body.files[name] = { content };
      }
      const res = await this.fetchFn(`${this.baseUrl}/gists/${id}`, {
        method: "PATCH",
        headers: this.headers(),
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`updateGist failed: ${res.status} ${res.text()}`);
      }
    }
    async deleteGist(id) {
      const res = await this.fetchFn(`${this.baseUrl}/gists/${id}`, {
        method: "DELETE",
        headers: this.headers(),
      });
      if (!res.ok && res.status !== 404) {
        throw new Error(`deleteGist failed: ${res.status} ${res.text()}`);
      }
    }
    async findGistByFilename(filename) {
      const res = await this.fetchFn(`${this.baseUrl}/gists?per_page=100`, {
        method: "GET",
        headers: this.headers(),
      });
      if (!res.ok) {
        throw new Error(`listGists failed: ${res.status} ${res.text()}`);
      }
      const data = res.json();
      for (const g of data) {
        if (g.files && filename in g.files) return g.id;
      }
      return null;
    }
  }
  function resolveUserPreferred(title) {
    if (typeof title === "string") {
      return title.trim() || undefined;
    }
    if (title && typeof title === "object") {
      const t = title;
      const v = t.userPreferred || t.english || t.romaji || t.native;
      return v?.trim() || undefined;
    }
    return;
  }
  function coerceTitle(title) {
    if (typeof title === "string") {
      const t = title.trim();
      return { userPreferred: t, english: t };
    }
    if (title && typeof title === "object") {
      const t = title;
      const up = t.userPreferred || t.english || t.romaji || t.native;
      return { ...t, userPreferred: up };
    }
    return {};
  }
  var PURGE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;
  var tombstoneOf = (item) => {
    const e = item;
    const id = Number(e?.id);
    if (!e || !Number.isInteger(id) || id < 1) return;
    if (typeof e.deletedAt !== "number" || !Number.isFinite(e.deletedAt))
      return;
    const updatedAt =
      typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt)
        ? e.updatedAt
        : e.deletedAt;
    return { id, updatedAt, deletedAt: e.deletedAt };
  };
  function parseNamespace(list, log2) {
    const byId = new Map();
    for (const item of list) {
      const entry = item;
      if (!entry || typeof entry !== "object") continue;
      const id = Number(entry.id);
      if (tombstoneOf(item)) {
        byId.delete(id);
        continue;
      }
      if (!Number.isInteger(id) || id < 1) {
        log2.warn("skipping entry with invalid id");
        continue;
      }
      if (!resolveUserPreferred(entry.title)) {
        log2.warn(`skipping entry ${id} with no title`);
        continue;
      }
      if (byId.has(id)) {
        log2.warn(`duplicate id ${id}, last wins`);
      }
      const out = {
        ...entry,
        id,
        title: coerceTitle(entry.title),
      };
      byId.set(id, out);
    }
    return Array.from(byId.values());
  }
  function parseCatalog(raw, log2) {
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return { manga: [], anime: [] };
      }
    }
    if (Array.isArray(data)) {
      return { manga: parseNamespace(data, log2), anime: [] };
    }
    if (data && typeof data === "object") {
      const doc = data;
      return {
        manga: Array.isArray(doc.manga) ? parseNamespace(doc.manga, log2) : [],
        anime: Array.isArray(doc.anime) ? parseNamespace(doc.anime, log2) : [],
      };
    }
    return { manga: [], anime: [] };
  }
  var isTombstone = (row) => row.deletedAt != null;
  function canonicalizeKeys(value) {
    if (Array.isArray(value)) return value.map(canonicalizeKeys);
    if (value && typeof value === "object") {
      const obj = value;
      const head = ["id", "title"].filter((k) => k in obj);
      const rest = Object.keys(obj)
        .filter((k) => !head.includes(k))
        .sort();
      const out = {};
      for (const k of [...head, ...rest]) {
        if (obj[k] === null || obj[k] === undefined) continue;
        out[k] = canonicalizeKeys(obj[k]);
      }
      return out;
    }
    return value;
  }
  function serializeCatalog(manga, updatedAt, anime = []) {
    const doc = {
      version: 2,
      updatedAt,
      manga: manga.map(canonicalizeKeys),
      anime: anime.map(canonicalizeKeys),
    };
    return JSON.stringify(doc, null, 2);
  }
  var stampOf = (row) => Math.max(row.updatedAt ?? 0, row.deletedAt ?? 0);
  var canonical = (value) =>
    JSON.stringify(value, (_, v) =>
      v === null
        ? undefined
        : v && typeof v === "object" && !Array.isArray(v)
          ? Object.keys(v)
              .sort()
              .reduce((out, k) => {
                out[k] = v[k];
                return out;
              }, {})
          : v,
    ) ?? "";
  function beats(a, b) {
    if (stampOf(a) !== stampOf(b)) return stampOf(a) > stampOf(b);
    if ((a.deletedAt != null) !== (b.deletedAt != null))
      return b.deletedAt != null;
    return (
      canonical({ ...a, updatedAt: a.updatedAt ?? 0 }) >
      canonical({ ...b, updatedAt: b.updatedAt ?? 0 })
    );
  }
  function mergeCatalog(local, remote, now = Date.now()) {
    const byId = new Map();
    for (const e of remote) byId.set(e.id, e);
    for (const e of local) {
      const r = byId.get(e.id);
      if (!r || beats(e, r)) byId.set(e.id, e);
    }
    return Array.from(byId.values())
      .filter((e) => !isTombstone(e) || e.deletedAt > now - PURGE_AFTER_MS)
      .sort((a, b) => a.id - b.id);
  }
  function catalogsEqual(a, b) {
    if (a.length !== b.length) return false;
    const norm = (list) =>
      JSON.stringify(
        [...list].sort((x, y) => x.id - y.id).map(canonicalizeKeys),
      );
    return norm(a) === norm(b);
  }
  function remoteCoversLocal(local, remote) {
    return catalogsEqual(
      mergeCatalog(local, remote, Number.NEGATIVE_INFINITY),
      remote,
    );
  }
  function diffCatalog(local, remote) {
    const localIds = new Set(local.map((e) => e.id));
    const remoteIds = new Set(remote.map((e) => e.id));
    let conflicts = 0;
    let localOnly = 0;
    for (const id of localIds) {
      if (remoteIds.has(id)) conflicts++;
      else localOnly++;
    }
    let remoteOnly = 0;
    for (const id of remoteIds) {
      if (!localIds.has(id)) remoteOnly++;
    }
    return { localOnly, remoteOnly, conflicts };
  }
  function emptyDoc() {
    return { version: 1, updatedAt: 0, manga: {}, anime: {} };
  }
  function parseEntries(src, log2, label) {
    const out = {};
    if (!src || typeof src !== "object") return out;
    for (const [k, v] of Object.entries(src)) {
      if (!v || typeof v !== "object") continue;
      const updatedAt = typeof v.updatedAt === "number" ? v.updatedAt : 0;
      if (typeof v.updatedAt !== "number") {
        log2.warn(`${label} entry ${k} missing updatedAt, treating as 0`);
      }
      const { scoreRaw, ...rest } = v;
      if (scoreRaw != null && Number(scoreRaw) > 0 && rest.score == null) {
        rest.score = scoreRaw;
      }
      out[k] = { ...rest, updatedAt };
    }
    return out;
  }
  function parseProgress(raw, log2) {
    if (raw == null || raw === "") return emptyDoc();
    let data = raw;
    if (typeof raw === "string") {
      try {
        data = JSON.parse(raw);
      } catch {
        return emptyDoc();
      }
    }
    if (!data || typeof data !== "object") {
      return emptyDoc();
    }
    if (typeof data.version === "number" && data.version !== 1) {
      log2.warn(
        `progress.json version ${data.version} unknown, keeping entries`,
      );
    }
    return {
      version: typeof data.version === "number" ? data.version : 1,
      updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
      manga: parseEntries(data.manga, log2, "progress"),
      anime: parseEntries(data.anime, log2, "anime"),
    };
  }
  function compareProgressKeys(a, b) {
    const na = Number(a);
    const nb = Number(b);
    const aNum = Number.isFinite(na);
    const bNum = Number.isFinite(nb);
    if (aNum && bNum) return na - nb;
    if (aNum !== bNum) return aNum ? -1 : 1;
    return a < b ? -1 : a > b ? 1 : 0;
  }
  function sortKeys(value) {
    if (Array.isArray(value)) return value.map(sortKeys);
    if (!value || typeof value !== "object") return value;
    const obj = value;
    const out = {};
    for (const k of Object.keys(obj).sort()) {
      if (obj[k] === null || obj[k] === undefined) continue;
      out[k] = sortKeys(obj[k]);
    }
    return out;
  }
  function serializeEntries(map) {
    const out = {};
    const ids = Object.keys(map).sort(compareProgressKeys);
    for (const id of ids) {
      const e = map[id];
      const sorted = {};
      for (const k of Object.keys(e).sort()) {
        const val = e[k];
        if (val === null || val === undefined) continue;
        if (k === "score" && Number(val) === 0) continue;
        sorted[k] = sortKeys(val);
      }
      out[id] = sorted;
    }
    return out;
  }
  function serializeProgress(doc) {
    const stable = {
      version: doc.version ?? 1,
      updatedAt: doc.updatedAt ?? 0,
      manga: serializeEntries(doc.manga),
      anime: serializeEntries(doc.anime ?? {}),
    };
    return JSON.stringify(stable, null, 2);
  }
  function mergeEntries(local, remote) {
    const out = {};
    const ids = new Set([...Object.keys(local), ...Object.keys(remote)]);
    for (const id of ids) {
      const l = local[id];
      const r = remote[id];
      if (!l) {
        out[id] = { ...r };
        continue;
      }
      if (!r) {
        out[id] = { ...l };
        continue;
      }
      const lu = l.updatedAt ?? 0;
      const ru = r.updatedAt ?? 0;
      if (lu !== ru) {
        out[id] = lu > ru ? { ...l } : { ...r };
        continue;
      }
      const lp = l.progress ?? 0;
      const rp = r.progress ?? 0;
      out[id] = lp >= rp ? { ...l } : { ...r };
    }
    return out;
  }
  function mergeProgress(local, remote, now = 0) {
    return {
      version: 1,
      updatedAt: now,
      manga: mergeEntries(local.manga, remote.manga),
      anime: mergeEntries(local.anime ?? {}, remote.anime ?? {}),
    };
  }
  function progressMangaEquals(a, b) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const k of aKeys) {
      if (!(k in b)) return false;
      const ae = a[k];
      const be = b[k];
      if (Number(ae.updatedAt ?? 0) !== Number(be.updatedAt ?? 0)) return false;
      if (Number(ae.progress ?? 0) !== Number(be.progress ?? 0)) return false;
      if (Number(ae.score ?? 0) !== Number(be.score ?? 0)) return false;
      if (Number(ae.repeat ?? 0) !== Number(be.repeat ?? 0)) return false;
      if (String(ae.startedAt ?? "") !== String(be.startedAt ?? ""))
        return false;
      if (String(ae.completedAt ?? "") !== String(be.completedAt ?? "")) {
        return false;
      }
      if (String(ae.status ?? "") !== String(be.status ?? "")) return false;
    }
    return true;
  }
  function diffProgress(local, remote) {
    const localIds = new Set(Object.keys(local.manga));
    const remoteIds = new Set(Object.keys(remote.manga));
    let conflicts = 0;
    let localOnly = 0;
    for (const id of localIds) {
      if (!remoteIds.has(id)) {
        localOnly++;
        continue;
      }
      const l = local.manga[id];
      const r = remote.manga[id];
      if (
        l.status !== r.status ||
        l.progress !== r.progress ||
        l.score !== r.score
      ) {
        conflicts++;
      }
    }
    let remoteOnly = 0;
    for (const id of remoteIds) {
      if (!localIds.has(id)) remoteOnly++;
    }
    return { localOnly, remoteOnly, conflicts };
  }
  function createLogger() {
    const prefix = `[${"local-catalog-manager"}]`;
    return {
      log: (...args2) => console.log(prefix, ...args2),
      info: (...args2) => console.info(prefix, ...args2),
      warn: (...args2) => console.warn(prefix, ...args2),
      error: (...args2) => console.error(prefix, ...args2),
      debug: (...args2) => console.debug(prefix, ...args2),
    };
  }
  function randomLocalId(taken, rand = Math.random) {
    for (;;) {
      const id = 1 + Math.floor(rand() * (LOCAL_ID_RANGE - 1));
      if (!taken.has(id)) return id;
    }
  }
  function upsertEntry(entries, entry) {
    const out = entries.filter((e) => e.id !== entry.id);
    out.push(entry);
    out.sort((a, b) => a.id - b.id);
    return out;
  }
  function removeEntry(entries, id) {
    return entries.filter((e) => e.id !== id);
  }
  function validateEntry(entry) {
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
  function pickFile(files, names) {
    for (const name of names) {
      if (files[name]) return { name, content: files[name] };
    }
    return { name: names[0], content: "" };
  }
  async function readGistFile(client, gistId, names) {
    return pickFile(await client.getGistFiles(gistId, [...names]), names);
  }
  var PROGRESS_VERSION = 1;
  var NEWER_FORMAT =
    "The local catalog was written by a newer app. Update to sync it.";
  function fileVersion(text) {
    try {
      const data = JSON.parse(text);
      return typeof data?.version === "number" ? data.version : 0;
    } catch {
      return 0;
    }
  }
  function assertWritable(text, known) {
    if (fileVersion(text) <= known) return;
    throw Object.assign(new Error(NEWER_FORMAT), { newerFormat: true });
  }
  var log = createLogger();
  function applyRemote(merged, local, deps) {
    let applied = 0;
    let skipped = 0;
    for (const [localIdStr, entry] of Object.entries(merged.manga)) {
      if (!isLocalKey(localIdStr)) continue;
      const known = deps.inCollection?.(Number(localIdStr)) ?? false;
      if (!canAddToSeanime(entry) && !known) continue;
      const before = local.manga[localIdStr];
      if (before && (before.updatedAt ?? 0) >= (entry.updatedAt ?? 0)) continue;
      const mediaId = deps.mediaIdByLocalId.get(Number(localIdStr));
      if (mediaId == null) {
        skipped++;
        log.warn(
          `orphan progress for localId ${localIdStr} (not in collection)`,
        );
        continue;
      }
      deps.updateEntry(
        mediaId,
        entry.status,
        known ? entry.score : (entry.score ?? 0),
        known ? entry.progress : (entry.progress ?? 0),
        undefined,
        undefined,
      );
      applied++;
    }
    return { applied, skipped };
  }
  function buildMediaIdLookup(collection, prefix, decodeLocalId2, opts = {}) {
    const map = new Map();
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
        map.set(decodeLocalId2(mediaId), mediaId);
      }
    }
    return map;
  }
  function detectOrphans(local, catalogIds) {
    const out = [];
    for (const key of Object.keys(local.manga)) {
      const n = Number(key);
      if (!Number.isFinite(n)) continue;
      if (!catalogIds.has(n)) out.push(n);
    }
    return out;
  }
  function pruneOrphans(local, orphans, now) {
    const orphanSet = new Set(orphans.map(String));
    const cleaned = {
      version: 1,
      updatedAt: now,
      manga: {},
      anime: local.anime ?? {},
    };
    for (const [k, v] of Object.entries(local.manga)) {
      if (!orphanSet.has(k)) cleaned.manga[k] = { ...v };
    }
    return cleaned;
  }
  function isLocalKey(key) {
    return Number.isFinite(Number(key));
  }
  function canAddToSeanime(entry) {
    return entry.status != null && String(entry.status) !== "";
  }
  function keepOtherAppsEntries(local, remote) {
    const manga = { ...local.manga };
    for (const [k, v] of Object.entries(remote.manga)) {
      if (isLocalKey(k)) continue;
      const mine = manga[k];
      if (!mine || (v.updatedAt ?? 0) > (mine.updatedAt ?? 0))
        manga[k] = { ...v };
    }
    return { ...local, manga };
  }
  async function readRemote(client, gistId, files) {
    const { name, content } = await readGistFile(client, gistId, files);
    return { name, remote: parseProgress(content, log), content };
  }
  async function pushProgress(client, gistId, files, local, now) {
    const { name, remote, content } = await readRemote(client, gistId, files);
    assertWritable(content, PROGRESS_VERSION);
    const merged = mergeProgress(local, remote, now);
    await client.updateGistFile(gistId, name, serializeProgress(merged));
    return merged;
  }
  async function pullProgress(client, gistId, files, local, now) {
    const { remote } = await readRemote(client, gistId, files);
    return mergeProgress(local, remote, now);
  }
  async function handlePostUpdate(ctx) {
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
    const merge = (prev) => ({ ...prev, ...payload, updatedAt: now });
    if (!client) {
      local.manga[key] = merge(local.manga[key]);
      local.updatedAt = now;
      persistLocal(local, now);
      return "persist-local-only";
    }
    let remote;
    let name;
    let content;
    try {
      ({ name, remote, content } = await readRemote(client, gistId, files));
    } catch (e) {
      if (local.manga[key]) {
        local.manga[key] = merge(local.manga[key]);
        local.updatedAt = now;
        persistLocal(local, now);
      }
      throw e;
    }
    const remoteEntry = remote.manga[key];
    if (local.manga[key]) {
      const l = local.manga[key];
      const newer =
        remoteEntry && (remoteEntry.updatedAt ?? 0) > (l.updatedAt ?? 0)
          ? remoteEntry
          : l;
      local.manga[key] = merge(newer);
      local.updatedAt = now;
      persistLocal(local, now);
      if (newer !== l) applyToSeanime(local.manga[key]);
      assertWritable(content, PROGRESS_VERSION);
      const merged2 = mergeProgress(local, remote, now);
      await client.updateGistFile(gistId, name, serializeProgress(merged2));
      return "push";
    }
    if (remoteEntry) {
      const restored = { ...remoteEntry };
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
  var sharedLib2 = () => ({
    createLogger,
    GistClient,
    coerceTitle,
    parseCatalog,
    resolveUserPreferred,
    serializeCatalog,
    mergeCatalog,
    diffCatalog,
    catalogsEqual,
    remoteCoversLocal,
    upsertEntry,
    removeEntry,
    randomLocalId,
    validateEntry,
    decodeLocalId,
    decodeExtId,
    encodeMediaId,
    isCustomSourceId,
    parseProgress,
    serializeProgress,
    mergeProgress,
    diffProgress,
    progressMangaEquals,
    buildMediaIdLookup,
    applyRemote,
    detectOrphans,
    pruneOrphans,
    pullProgress,
    pushProgress,
    handlePostUpdate,
    keepOtherAppsEntries,
    canAddToSeanime,
  });
  return sharedLib2(...args);
};

// src/plugins/local-catalog-manager/utils/constants.ts
var SHARED_LIB_NAME = "local-catalog-manager";

// src/plugins/local-catalog-manager/code.ts
function init() {
  $shared.define(SHARED_LIB_NAME, sharedLib);
  $app.onPreUpdateEntry(onPreUpdateEntry);
  $app.onPostUpdateEntry(onPostUpdateEntry);
  $app.onPreUpdateEntryProgress(onPreUpdateEntryProgress);
  $app.onPostUpdateEntryProgress(onPostUpdateEntryProgress);
  $app.onGetMangaCollection(onGetMangaCollection);
  $ui.register(register);
}
