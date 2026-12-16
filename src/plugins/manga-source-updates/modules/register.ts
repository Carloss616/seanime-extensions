import { joinDividers } from "../../../_components/divider";
import { createDomDecorator } from "../../../_components/dom-decorator";
import { type EntryListRow, entryList } from "../../../_components/entry-list";
import { githubConnect } from "../../../_components/github-connect";
import { ALERT_MENU_ITEM_STYLE } from "../../../_components/text";
import { trayHeader } from "../../../_components/tray-header";
import { GistClient } from "../../../_utils/gist/client";
import { GITHUB_CLIENT_ID } from "../../../_utils/gist/constants";
import { DeviceFlowClient } from "../../../_utils/gist/device-flow";
import { createLogger } from "../../../_utils/logger";
import refreshCardHtml from "../assets/refresh-source-card.html";
import scanPanelHtml from "../assets/scan-panel.html";
import { readCardAttrs } from "../utils/card-dom";
import { makeProbe, unreadChapters } from "../utils/chapters";
import { classify, isBadKind, isNoMatchError } from "../utils/classify";
import { readingEntries, stalestFirst } from "../utils/collection";
import {
  K_GIST_ID,
  K_OAUTH_TOKEN,
  K_SYNCED_AT,
  REASONS,
  reasonIntent,
  reasonLabel,
} from "../utils/constants";
import {
  clearedExclusions,
  expiredAutoExclusions,
  judgeProbe,
} from "../utils/exclusions";
import { buildManifestExtIdIndex, probeExtId } from "../utils/ext-id";
import { createHeaderProgressReader } from "../utils/header-progress";
import { hydrateProbes, hydrateResults } from "../utils/hydrate";
import { getInstanceId } from "../utils/instance";
import {
  isManualMatchConfirmDialog,
  mappingSigFromHtml,
} from "../utils/manual-match";
import {
  getMatches,
  liveLocalMatchPairs,
  matchDivergence,
  resolveMatchAction,
  setMatches,
  tombstoneMatch,
  upsertMatch,
} from "../utils/matches";
import { runPool } from "../utils/pool";
import { isActiveProvider, pruneInactiveProbes } from "../utils/providers";
import { readSelectedProvider } from "../utils/selected-provider";
import {
  buildSourceRef,
  getSources,
  setSources,
  upsertSourceRef,
} from "../utils/sources";
import { cardBadgeKind, statusFor } from "../utils/status";
import {
  getExcluded,
  getExcludedView,
  getPinned,
  getResults,
  isLive,
  mergeProbeTimestamps,
  setProbes as persistProbes,
  setExcluded as setExcludedMap,
  setPinned as setPinnedMap,
  setResults,
  snapshotLocalMaps,
  writeLocalMaps,
} from "../utils/store";
import { countedSources } from "../utils/suspicious";
import {
  ensureGist,
  keepLocalEdits,
  localOnlyPairs,
  omitCells,
  reinjectCells,
  type SyncSection,
  syncMsu,
} from "../utils/sync";
import { collectTitles, resolveTitle } from "../utils/titles";
import type {
  ExcludeReason,
  MangaResult,
  ProbeMap,
  ProviderProbe,
  ResultKind,
  ResultRowMedia,
  StoredResult,
} from "../utils/types";

// No per-manga "selected provider": seanime owns the reader's source selection,
// so we report the best (most unread) across all the user's sources.

export const register = (ctx: $ui.Context) => {
  const log = createLogger();
  const tray = ctx.newTray({ iconUrl: __MANIFEST_ICON__, withContent: true });
  // Track tray open state (no isOpen() in the API) so the panel-cover click can
  // reflect the detail into an already-open tray.
  let trayIsOpen = false;

  // The list sections have no search; entryList still requires a fieldRef, so
  // hand it an unused one and keep showSearchRow off.
  const noSearchRef = ctx.fieldRef<string>("");

  const scanning = ctx.state<boolean>(false);
  const cancelRequested = ctx.state<boolean>(false);
  const hydrated = hydrateResults();
  const status = ctx.state<string>(
    hydrated.length ? "Showing last scan — Scan to refresh" : "",
  );
  const results = ctx.state<MangaResult[]>(hydrated);

  const detailId = ctx.state<number | null>(null);
  const detailTitle = ctx.state<string>("");
  const detailCover = ctx.state<string>("");
  const detailRead = ctx.state<number>(0);
  const probingId = ctx.state<number | null>(null);
  // Single-source rescan/include ("" = none); one at a time keeps merge simple.
  const scanningProvider = ctx.state<string>("");
  // Shared by the global and the detail scan so both show the same done/total.
  const scanProgress = ctx.state<{
    mediaId: number;
    done: number;
    total: number;
  } | null>(null);
  // Keyed by mediaId so a global scan on ANOTHER manga doesn't light up the
  // open detail's rescan spinners.
  const scanningProviders = ctx.state<{
    mediaId: number;
    pids: string[];
  } | null>(null);
  // Mirrored into the floating webview panel; null = no scan running.
  const scanStatus = ctx.state<{
    done: number;
    total: number;
    title: string;
    cover?: string;
    mediaId: number;
  } | null>(null);
  const probeCache = ctx.state<Record<number, ProbeMap>>(hydrateProbes());
  // A scan's live progress passes persist=false: writing the whole probes map
  // per source made a list scan's storage cost grow with the square of its size.
  function setProbes(mediaId: number, probes: ProbeMap, persist = true) {
    const prev = probeCache.get()[mediaId] ?? {};
    const stamped = mergeProbeTimestamps(prev, probes, Date.now());
    const next = { ...probeCache.get(), [mediaId]: stamped };
    probeCache.set(next);
    if (persist)
      persistProbes(next as Record<string, Record<string, ProviderProbe>>);
  }
  // 0 = not on a manga entry page.
  const currentMediaId = ctx.state<number>(0);
  // Whole-list actions fire with no confirm of their own (library menu, tray
  // "…" items), so they share this one. It renders in the tray, so it opens it.
  type ConfirmKind = "scan" | "force" | "clear";
  const pendingConfirm = ctx.state<ConfirmKind | null>(null);

  // Last seen manual-mapping sig per manga — detect save/remove in the modal.
  const lastMappingSigByMedia: Record<number, string | undefined> = {};
  const myInstanceId = getInstanceId();

  // $storage reads don't re-render the tray, so mirror the token in state.
  // $storage stays authoritative for the hooks (separate runtimes): write both.
  const oauthTok = ctx.state<string>(
    ($storage.get<string>(K_OAUTH_TOKEN) ?? "").trim(),
  );
  const oauthToken = () => oauthTok.get();
  const patToken = () => ($getUserPreference("githubPat") ?? "").trim();
  const syncToken = () => oauthToken() || patToken();
  const hasSync = () => syncToken().length > 0;
  const syncClient = () =>
    new GistClient(syncToken(), (u, i) => ctx.fetch(u, i));

  const syncing = ctx.state<boolean>(false);
  const syncedAt = ctx.state<number>($storage.get<number>(K_SYNCED_AT) ?? 0);
  const connecting = ctx.state<boolean>(false);
  const deviceStart = ctx.state<$gh.Login.DeviceCode | null>(null);

  // K_SOURCES index first (free), else a probe seeded with the record's own
  // localId. Cached per sync run so the ≤1023-call probe runs once per manifest.
  function makeExtIdResolver(): (
    manifestId: string,
    seedLocalId: number,
  ) => number | null {
    const index = buildManifestExtIdIndex(getSources());
    const cache: Record<string, number | null> = { ...index };
    return (manifestId: string, seedLocalId: number) => {
      if (manifestId in cache) return cache[manifestId];
      const extId = probeExtId(manifestId, seedLocalId, {
        getManga: (mediaId) => $anilist.getManga(mediaId),
        sleep: (ms) => $sleep(ms),
      });
      cache[manifestId] = extId;
      return extId;
    };
  }

  // The source throws for an id its catalog lacks; a failed lookup skips the
  // id this sync, which only delays its push. Cached per run, like the above.
  function makeLocalCatalogCheck(): (mediaId: number) => boolean {
    const cache = new Map<number, boolean>();
    return (mediaId: number) => {
      let known = cache.get(mediaId);
      if (known === undefined) {
        try {
          known = !!$anilist.getManga(mediaId);
        } catch {
          known = false;
        }
        cache.set(mediaId, known);
      }
      return known;
    };
  }

  let lastSilentFullAt = 0;
  const SILENT_SYNC_COOLDOWN_MS = 10_000;

  // Always pulls/merges EVERY section (one GET, safe); `pushSections` only limits
  // which files get PATCHed (null = all). requestSync owns concurrency/cooldown.
  async function performSync(
    pushSections: SyncSection[] | null,
    reason: string,
    silent: boolean,
  ): Promise<void> {
    const client = syncClient();
    // Providers this instance manually matched → their scan probe reflects a
    // manually-chosen series, so it's instance-relative. Keep those probes OUT
    // of the wire (and un-overwritten on pull) or two devices that matched a
    // provider differently ping-pong latest/count through probes.json forever.
    const matchedPairs = liveLocalMatchPairs(getMatches(), myInstanceId);
    const roundTrip = async () => {
      const gistId = await ensureGist({
        client,
        getGistId: () => $storage.get<string>(K_GIST_ID) ?? undefined,
        setGistId: (id) => $storage.set(K_GIST_ID, id),
      });
      const fullLocal = snapshotLocalMaps();
      const localOnly = localOnlyPairs(fullLocal);
      const probePairs = new Set([...matchedPairs, ...localOnly.probes]);
      const res = await syncMsu({
        client,
        gistId,
        local: {
          ...fullLocal,
          probes: omitCells(fullLocal.probes, probePairs),
          exclusions: omitCells(fullLocal.exclusions, localOnly.exclusions),
        },
        sources: getSources(),
        inLocalCatalog: makeLocalCatalogCheck(),
        extIdForManifest: makeExtIdResolver(),
        log,
        pushSections: pushSections ? new Set(pushSections) : undefined,
      });
      return {
        ...res,
        before: fullLocal,
        writeBack: {
          ...res.writeBack,
          probes: reinjectCells(
            res.writeBack.probes,
            fullLocal.probes,
            probePairs,
          ),
          exclusions: reinjectCells(
            res.writeBack.exclusions,
            fullLocal.exclusions,
            localOnly.exclusions,
          ),
        },
      };
    };
    try {
      let res: Awaited<ReturnType<typeof roundTrip>>;
      try {
        res = await roundTrip();
      } catch (e) {
        // A deleted / inaccessible gist 404s on the PATCH. Drop the stale cached
        // id so ensureGist re-discovers (by filename) or re-creates it, then
        // retry once — self-heals if the gist was deleted on GitHub.
        if (!String((e as Error).message).includes("404")) throw e;
        $storage.remove(K_GIST_ID);
        res = await roundTrip();
      }

      writeLocalMaps(
        keepLocalEdits(res.writeBack, res.before, snapshotLocalMaps()),
      );
      const now = Date.now();
      $storage.set(K_SYNCED_AT, now);
      syncedAt.set(now);

      results.set(hydrateResults());
      probeCache.set(hydrateProbes());
      // Digest-derived fields (latest/sources/newSources/kind) aren't synced:
      // recompute from the merged probes so pulled rows show THIS instance's
      // counts. Preserves updatedAt, so it never re-dirties the digest.
      reconcileInactiveProviders();

      if (res.pushed) {
        const maps = res.changedFiles
          .map((f) => f.replace("seanime-msu-", "").replace(".json", ""))
          .join(", ");
        ctx.toast.info(`☁️ Synced: ${maps}`);
      } else if (!silent) {
        ctx.toast.success("Up to date");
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
    } catch (e) {
      log.warn(`sync failed (${reason}):`, e);
      if (!silent) ctx.toast.error(`Sync failed: ${(e as Error).message}`);
    }
  }

  // goja has no timers, so coalescing is a pending set + in-flight guard: a
  // request during a drain records its intent and the drain picks it up.
  // Round-trips never overlap — concurrent gist PATCHes corrupt each other.
  let syncBusy = false;
  let queuedAll = false;
  const queuedSections = new Set<SyncSection>();
  let queuedLoud = false;

  async function requestSync(
    push: SyncSection[] | "all",
    reason: string,
    silent: boolean,
  ): Promise<void> {
    if (!hasSync()) {
      if (!silent) ctx.toast.error("Connect GitHub (or add a PAT) first");
      return;
    }
    // Throttle only silent FULL round-trips (tray open/cron/connect) so reopening
    // the tray doesn't spam GETs; scoped live pushes always go through.
    if (push === "all" && silent) {
      const nowMs = Date.now();
      if (nowMs - lastSilentFullAt < SILENT_SYNC_COOLDOWN_MS) return;
      lastSilentFullAt = nowMs;
    }

    if (push === "all") queuedAll = true;
    else for (const s of push) queuedSections.add(s);
    if (!silent) queuedLoud = true;
    if (syncBusy) return;

    syncBusy = true;
    syncing.set(true);
    try {
      while (queuedAll || queuedSections.size > 0) {
        const loud = queuedLoud;
        const sections = queuedAll ? null : [...queuedSections];
        queuedAll = false;
        queuedSections.clear();
        queuedLoud = false;
        await performSync(sections, reason, !loud);
      }
    } finally {
      syncBusy = false;
      syncing.set(false);
    }
  }

  const livePush = (sections: SyncSection[]): void => {
    void requestSync(sections, "live", true);
  };

  // The poll loop BLOCKS the UI runtime via $sleep (no setTimeout), bounded by
  // expires_in. Fine for a one-time connect; drive it from cron ticks if not.
  async function connectGitHub(): Promise<void> {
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
        void requestSync("all", "connected", true);
      } else if (result.type === "error") {
        ctx.toast.error(`GitHub login failed: ${result.message}`);
      } else {
        ctx.toast.error("GitHub login timed out — try again");
      }
      deviceStart.set(null);
    } catch (e) {
      log.warn("connectGitHub failed:", e);
      ctx.toast.error(`GitHub login failed: ${(e as Error).message}`);
      deviceStart.set(null);
    } finally {
      connecting.set(false);
    }
  }

  // Recalculate list-row summaries ignoring inactive providers (probes stay in
  // storage — disabled / uninstalled sources are only hidden from the UI).
  function reconcileInactiveProviders(): void {
    const active = ctx.manga.getProviders();
    const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
    const cache = probeCache.get();
    const stored = getResults();
    let rowsChanged = false;
    const nextResults = results.get().map((r) => {
      const probes = pruneInactiveProbes(cache[r.mediaId] ?? {}, active);
      const summary = buildResult(r.mediaId, r, r.read, gap, probes);
      const isNew = summary.kind === "new";
      if (
        r.latest === summary.latest &&
        r.sources === summary.sources &&
        r.newSources === summary.newSources &&
        r.kind === summary.kind &&
        r.isNew === isNew
      ) {
        return r;
      }
      rowsChanged = true;
      const row: MangaResult = {
        ...summary,
        mediaId: r.mediaId,
        isNew,
        fromCache: r.fromCache,
        updatedAt: r.updatedAt,
      };
      stored[String(r.mediaId)] = {
        title: row.title,
        cover: row.cover,
        latest: row.latest,
        read: row.read,
        sources: row.sources,
        newSources: row.newSources,
        kind: row.kind,
        updatedAt: row.updatedAt,
        lastScannedAt: r.lastScannedAt,
      };
      return row;
    });
    if (rowsChanged) {
      results.set(nextResults);
      setResults(stored);
    }
  }

  // Read seanime's cached chapter list for a provider — respects manual match
  // bindings and never passes search titles (which would re-run auto-match).
  async function readCachedContainer(
    mediaId: number,
    provider: string,
  ): Promise<$app.HibikeManga_ChapterDetails[] | null> {
    try {
      const c = await ctx.manga.getChapterContainer({ mediaId, provider });
      return c?.chapters ?? [];
    } catch {
      return null;
    }
  }

  // Cache first (respects a manual match); scans pass skipCache after emptyCache.
  async function readContainer(
    mediaId: number,
    provider: string,
    titles: string[],
    year: number | undefined,
    skipCache = false,
  ): Promise<{
    chapters: $app.HibikeManga_ChapterDetails[] | null;
    error?: string;
  }> {
    if (!skipCache) {
      try {
        const cached = await ctx.manga.getChapterContainer({
          mediaId,
          provider,
        });
        if (cached?.chapters?.length) return { chapters: cached.chapters };
      } catch {
        /* no cache / manual match */
      }
    }

    if (!titles.length) return { chapters: [] };

    try {
      const c = await ctx.manga.getChapterContainer({
        mediaId,
        provider,
        titles,
        year,
      });
      return { chapters: c?.chapters ?? [] };
    } catch (e) {
      // seanime throws for BOTH "no series matched" and a real fetch error; only
      // the message tells them apart, so a no-match isn't mislabeled "error".
      const msg = String((e as { message?: unknown })?.message ?? e);
      if (isNoMatchError(msg)) return { chapters: [] };
      // SPIKE: log unmatched messages so NO_MATCH_RX can be widened from real
      // seanime output. Remove once the pattern is confirmed complete.
      log.warn(`fetch error (${provider}): ${msg}`);
      return { chapters: null, error: msg };
    }
  }

  // Best (most unread) across the active, non-excluded matched sources.
  function buildResult(
    mediaId: number,
    media: ResultRowMedia,
    read: number,
    gap: number,
    probes: ProbeMap,
  ): StoredResult {
    const key = String(mediaId);
    const excluded = getExcludedView();
    const providers = ctx.manga.getProviders();
    const providerIds = Object.keys(providers).filter((p) =>
      isActiveProvider(p, providers),
    );
    const { counted: matched } = countedSources(
      probes,
      providers,
      excluded[key] ?? {},
      gap,
    );
    const maxLatest = matched.reduce((m, p) => Math.max(m, p.latest), 0);
    // M in "+N · M" counts matched sources WITH unread chapters, not all matched.
    const newSources = matched.filter(
      (p) => unreadChapters(read, p.latest) > 0,
    ).length;
    let kind: ResultKind;
    if (matched.length) {
      kind = classify(read, maxLatest, matched.length, false, gap);
    } else {
      const availableCount = providerIds.filter(
        (p) => isActiveProvider(p, providers) && excluded[key]?.[p] == null,
      ).length;
      kind = availableCount === 0 ? "all-excluded" : "not-matched";
    }
    // `lastScannedAt` bumps every scan (drives the TTL). `updatedAt` is the synced
    // LWW clock: bumped only when a synced field changed, so an identical rescan
    // leaves the digest byte-identical. `read` is off the wire (per instance), so
    // reading a chapter must not bump it.
    const prev = getResults()[key];
    const now = Date.now();
    const syncedSame =
      prev != null &&
      prev.title === media.title &&
      String(prev.cover ?? "") === String(media.cover ?? "");
    return {
      title: media.title,
      cover: media.cover,
      latest: maxLatest,
      read,
      sources: matched.length,
      newSources,
      kind,
      updatedAt: syncedSame ? prev.updatedAt : now,
      lastScannedAt: now,
    };
  }

  // A custom-source entry's stable identity (manifestId + localId), so a
  // cross-instance sync can remap it.
  function captureSourceRef(mediaId: number, media: $app.AL_BaseManga) {
    const sref = buildSourceRef(mediaId, media.siteUrl, Date.now());
    if (!sref) return;
    const up = upsertSourceRef(getSources(), mediaId, sref);
    if (up.changed) setSources(up.map);
  }

  // Excluded sources aren't re-fetched (the point of excluding), except auto
  // ones old enough to recheck. Each probe is judged as it lands against the
  // exclusions of that moment, so a change made mid-scan survives.
  async function scanOneManga(
    mediaId: number,
    media: $app.AL_BaseManga,
    read: number,
    gap: number,
    onProgress?: (probes: ProbeMap) => void,
  ): Promise<{ probes: ProbeMap; result: StoredResult }> {
    const key = String(mediaId);
    const titles = collectTitles(media);
    const year = media.startDate?.year;
    const providers = ctx.manga.getProviders();
    const providerIds = Object.keys(providers).filter(
      (p) => p !== "local-manga",
    );
    // Before anything overwrites them: the error-twice rule reads the last scan.
    const prevProbes: ProbeMap = { ...(probeCache.get()[mediaId] ?? {}) };
    const excludedNow = getExcluded()[key] ?? {};
    const expired = new Set(
      expiredAutoExclusions(excludedNow, getPinned()[key] ?? {}, Date.now()),
    );

    await ctx.manga.emptyCache(mediaId);
    const probes: ProbeMap = {};
    const toScan = providerIds.filter(
      (pid) => !isLive(excludedNow[pid]) || expired.has(pid),
    );
    const size = Math.max(
      1,
      Math.floor(Number($getUserPreference("parallelBatch") ?? "10")) || 10,
    );
    scanProgress.set({ mediaId, done: 0, total: toScan.length });
    const inflight = new Set<string>();
    const publishInflight = () =>
      scanningProviders.set({ mediaId, pids: [...inflight] });
    // goja runs continuations single-threaded, so `done++` needs no lock.
    let done = 0;
    // runPool is an async fn (a real Promise), safe in goja unlike a raw
    // Go-bound value.
    await runPool(
      toScan,
      size,
      async (pid) => {
        inflight.add(pid);
        publishInflight();
        const { chapters, error } = await readContainer(
          mediaId,
          pid,
          titles,
          year,
          true,
        );
        done++;
        inflight.delete(pid);
        scanProgress.set({ mediaId, done, total: toScan.length });
        publishInflight();
        const probe = makeProbe(pid, providers[pid], chapters, error);
        probes[pid] = probe;
        // No await between this read and the write below.
        const excluded = getExcluded();
        const rec = judgeProbe(
          excluded[key] ?? {},
          getPinned()[key] ?? {},
          probe,
          prevProbes[pid],
          read,
          gap,
          Date.now(),
        );
        if (rec) {
          excluded[key] = { ...(excluded[key] ?? {}), [pid]: rec };
          setExcludedMap(excluded);
        }
        // Every `size` sources, like the old batches: each call rebuilds the row
        // from full $storage reads.
        if (done % size === 0 || done === toScan.length) onProgress?.(probes);
      },
      () => cancelRequested.get(),
    );
    scanningProviders.set(null);

    const result = buildResult(
      mediaId,
      {
        title: resolveTitle(media),
        cover: media.coverImage?.large ?? media.coverImage?.extraLarge,
      },
      read,
      gap,
      probes,
    );
    return { probes, result };
  }

  async function runScan(force: boolean) {
    scanning.set(true);
    cancelRequested.set(false);
    try {
      status.set("Loading collection…");
      const col = await ctx.manga.getCollection();
      const stored = getResults();
      // A cancelled scan then still reaches the manga that waited longest.
      const entries = stalestFirst(readingEntries(col), (e) =>
        Number(stored[String(e.mediaId ?? e.media?.id)]?.lastScannedAt ?? 0),
      );
      if (!entries.length) {
        status.set("No manga in your reading list");
        return;
      }

      const providers = ctx.manga.getProviders();
      if (!Object.keys(providers).filter((p) => p !== "local-manga").length) {
        status.set("No manga providers installed");
        return;
      }

      ctx.toast.info(`Scanning ${entries.length} manga…`);

      const ttlMs =
        (Number($getUserPreference("ttlMinutes") ?? "60") || 60) * 60000;
      const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
      const now = Date.now();

      // Updated in place, never wiped up front, so a cancel/crash keeps old rows.
      const out: MangaResult[] = [...results.get()];
      const upsert = (row: MangaResult) => {
        const idx = out.findIndex((r) => r.mediaId === row.mediaId);
        if (idx >= 0) out[idx] = row;
        else out.push(row);
        results.set([...out]);
      };
      let scanned = 0;
      let cached = 0;

      for (let i = 0; i < entries.length; i++) {
        if (cancelRequested.get()) break;
        const entry = entries[i];
        const media = entry.media as $app.AL_BaseManga;
        const mediaId = Number(entry.mediaId ?? media.id);
        const key = String(mediaId);
        const read = Number(entry.listData?.progress ?? 0);
        captureSourceRef(mediaId, media);
        const title = resolveTitle(media);
        const cover = media.coverImage?.large ?? media.coverImage?.extraLarge;
        scanStatus.set({
          done: i + 1,
          total: entries.length,
          title,
          cover,
          mediaId,
        });

        const prior = stored[key];
        if (
          !force &&
          prior &&
          !isBadKind(prior.kind) &&
          now - Number(prior.lastScannedAt ?? prior.updatedAt) < ttlMs
        ) {
          upsert({
            ...prior,
            mediaId,
            title,
            isNew: prior.kind === "new",
            fromCache: true,
          });
          cached++;
          continue;
        }

        status.set(`Scanning ${i + 1}/${entries.length}: ${title}…`);
        // A prior row stays visible during its scan (toRow overlays "⏳"); only a
        // manga with no row gets a placeholder, so a result never blanks out.
        if (!out.some((r) => r.mediaId === mediaId)) {
          upsert({
            title,
            cover: media.coverImage?.large ?? media.coverImage?.extraLarge,
            latest: 0,
            read,
            sources: 0,
            kind: "up-to-date",
            updatedAt: now,
            mediaId,
            isNew: false,
            fromCache: false,
          });
        }

        const { probes, result } = await scanOneManga(
          mediaId,
          media,
          read,
          gap,
          (partialProbes) => {
            setProbes(mediaId, partialProbes, false);
            const partial = buildResult(
              mediaId,
              {
                title,
                cover: media.coverImage?.large ?? media.coverImage?.extraLarge,
              },
              read,
              gap,
              partialProbes,
            );
            upsert({
              ...partial,
              mediaId,
              isNew: partial.kind === "new",
              fromCache: false,
            });
          },
        );
        setProbes(mediaId, probes);
        stored[key] = result;
        // Per manga, not just at the end, so a cancel/crash keeps what was scanned.
        setResults(stored);
        upsert({
          ...result,
          mediaId,
          isNew: result.kind === "new",
          fromCache: false,
        });
        scanned++;
      }

      setResults(stored);

      const newCount = out.filter((r) => r.isNew).length;
      const cancelled = cancelRequested.get();
      const summary = `${newCount} new · ${scanned} scanned · ${cached} cached`;
      status.set(`${cancelled ? "Cancelled" : "Done"} — ${summary}`);
      if (cancelled) ctx.toast.info(`Scan cancelled — ${summary}`);
      else if (newCount > 0)
        ctx.toast.success(`${newCount} manga with new chapters · ${summary}`);
      else ctx.toast.info(`No new chapters — ${summary}`);
    } catch (e) {
      status.set(`Error: ${String(e)}`);
      ctx.toast.error("Scan failed");
    } finally {
      scanning.set(false);
      scanProgress.set(null);
      scanningProviders.set(null);
      scanStatus.set(null);
      livePush(["digest", "probes", "exclusions"]);
    }
  }

  // The global scan must not start on top of these: they'd fight over
  // emptyCache and the shared scanProgress state.
  const individualScanRunning = () =>
    probingId.get() != null || scanningProvider.get() !== "";

  // Governs only the hooks on seanime's OWN buttons, not MSU's tray controls.
  const syncNativeButtons = (): boolean =>
    ($getUserPreference("syncNativeButtons") ?? "true") !== "false";

  const rejectIfBusy = (): boolean => {
    if (scanning.get() || individualScanRunning()) {
      ctx.toast.info(
        "A scan is already running — wait for it to finish before starting another",
      );
      return true;
    }
    return false;
  };

  // clearExclusions/runScan are hoisted and .run only fires on confirmation, so
  // referencing them before their line is safe.
  const CONFIRM: Record<
    ConfirmKind,
    { title: string; subtitle: string; button: string; run: () => void }
  > = {
    scan: {
      title: "Refresh all sources?",
      subtitle:
        "Scans every manga in your reading list across all installed sources — this can take a while.",
      button: "↻ Scan all",
      run: () => void runScan(false),
    },
    force: {
      title: "Force rescan all sources?",
      subtitle:
        "Re-probes every manga from scratch, ignoring cached results — this can take a while.",
      button: "↻ Force rescan",
      run: () => void runScan(true),
    },
    clear: {
      title: "Clear all exclusions?",
      subtitle:
        "Wipes every excluded/pinned source, then rediscovers all sources from scratch — this can take a while.",
      button: "Clear & rescan",
      run: () => {
        clearExclusions();
        ctx.toast.success("Exclusions cleared — rediscovering from scratch");
        void runScan(true);
      },
    },
  };

  const requestConfirm = (kind: ConfirmKind) => {
    if (rejectIfBusy()) return;
    pendingConfirm.set(kind);
    try {
      tray.open();
    } catch {
      // tray unavailable (not pinned): run without the confirm
      CONFIRM[kind].run();
    }
  };

  ctx.registerEventHandler("msu-gconfirm-close", () =>
    pendingConfirm.set(null),
  );
  ctx.registerEventHandler("msu-gconfirm-run", () => {
    const kind = pendingConfirm.get();
    pendingConfirm.set(null);
    if (!kind) return;
    if (rejectIfBusy()) return; // a scan slipped in while the modal was open
    CONFIRM[kind].run();
  });

  ctx.registerEventHandler("msu-scan", () => {
    requestConfirm("scan");
  });

  ctx.registerEventHandler("msu-force", () => {
    requestConfirm("force");
  });

  ctx.registerEventHandler("msu-cancel", () => {
    if (!scanning.get()) return;
    cancelRequested.set(true);
    status.set("Cancelling…");
  });

  ctx.registerEventHandler("msu-sync-now", () => {
    void requestSync("all", "manual", false);
  });

  ctx.registerEventHandler("msu-connect", () => {
    void connectGitHub();
  });

  ctx.registerEventHandler("msu-sync-disconnect", () => {
    $storage.set(K_OAUTH_TOKEN, "");
    oauthTok.set("");
    // K_GIST_ID is kept so re-connecting reuses the same gist.
    syncedAt.set(0);
    ctx.toast.info("Disconnected. (Clear the PAT config field to fully stop.)");
  });

  function clearExclusions(mediaId?: number) {
    const next = clearedExclusions(
      getExcluded(),
      getPinned(),
      mediaId,
      Date.now(),
    );
    setExcludedMap(next.excluded);
    setPinnedMap(next.pinned);
    livePush(["exclusions", "pins"]);
  }

  ctx.registerEventHandler("msu-clear-excl", () => {
    requestConfirm("clear");
  });

  ctx.registerEventHandler("msu-back", () => {
    const id = detailId.get();
    detailId.set(null);
    void (async () => {
      if (id != null) await syncProbesFromCache(id);
      await refreshProgress();
    })();
  });

  // Every status, not just CURRENT, so the detail works from any entry page.
  async function findEntry(mediaId: number): Promise<{
    media: $app.AL_BaseManga;
    read: number;
    status: $app.AL_MediaListStatus | "";
  } | null> {
    const col = await ctx.manga.getCollection();
    for (const list of col.lists ?? []) {
      for (const e of list.entries ?? []) {
        const m = e?.media as $app.AL_BaseManga | undefined;
        if (m && Number(e.mediaId ?? m.id) === mediaId) {
          return {
            media: m,
            read: Number(e.listData?.progress ?? 0),
            status: e.listData?.status ?? "",
          };
        }
      }
    }
    try {
      const m = $anilist.getManga(mediaId);
      if (m) return { media: m, read: 0, status: "" };
    } catch {
      // not on AniList / lookup failed
    }
    return null;
  }

  function syncRow(mediaId: number, result: StoredResult, reading = true) {
    const cur = results.get();
    const exists = cur.some((r) => r.mediaId === mediaId);
    // A non-reading manga scanned from its own entry page keeps its per-source
    // probes (for the detail view) but must NOT enter the reading-list summary.
    if (!reading && !exists) return;
    const stored = getResults();
    stored[String(mediaId)] = result;
    setResults(stored);
    const row: MangaResult = {
      ...result,
      mediaId,
      isNew: result.kind === "new",
      fromCache: false,
    };
    results.set(
      exists
        ? cur.map((r) => (r.mediaId === mediaId ? row : r))
        : [...cur, row],
    );
  }

  // The detail filters probes live, but the stored row must follow too or a
  // dropped wrong-match keeps inflating latest/+N.
  function rebuildStoredRow(mediaId: number, readOverride?: number) {
    const cur = results.get().find((r) => r.mediaId === mediaId);
    const probes = probeCache.get()[mediaId];
    if (!cur || !probes || !Object.keys(probes).length) return;
    const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
    const read = readOverride ?? cur.read;
    syncRow(mediaId, buildResult(mediaId, cur, read, gap, probes));
  }

  // Reads seanime's chapter cache (no emptyCache, no title re-search) so a
  // provider the user re-matched stops showing stale wrong-match counts.
  async function syncProbesFromCache(mediaId: number) {
    if (scanning.get() || individualScanRunning()) return;

    const existing = probeCache.get()[mediaId] ?? {};
    const key = String(mediaId);
    const excluded = getExcludedView();
    const providers = ctx.manga.getProviders();
    const providerIds = Object.keys(existing).length
      ? Object.keys(existing)
      : Object.keys(providers).filter((p) => isActiveProvider(p, providers));
    if (!providerIds.length) return;

    const next: ProbeMap = { ...existing };
    let changed = false;

    for (const pid of providerIds) {
      if (excluded[key]?.[pid] != null) continue;
      const chs = await readCachedContainer(mediaId, pid);
      // Only UPGRADE from a cache hit: a miss just means seanime has no cache,
      // so it must not downgrade a good probe to error/no-match.
      if (!chs || chs.length === 0) continue;
      const probe = makeProbe(pid, providers[pid] ?? pid, chs);
      const prev = existing[pid];
      if (
        !prev ||
        prev.latest !== probe.latest ||
        prev.count !== probe.count ||
        prev.matched !== probe.matched ||
        prev.errored !== probe.errored
      ) {
        next[pid] = probe;
        changed = true;
      }
    }

    if (!changed) return;
    setProbes(mediaId, next);
    const cur = results.get().find((r) => r.mediaId === mediaId);
    if (cur) {
      rebuildStoredRow(mediaId, cur.read);
      return;
    }
    const found = await findEntry(mediaId);
    if (found) rebuildStoredRow(mediaId, found.read);
  }

  async function probeMangaDetail(mediaId: number) {
    if (scanning.get() || individualScanRunning()) return;
    probingId.set(mediaId);
    // A leftover `true` from a cancelled global scan would make scanOneManga's
    // loop break at once and fetch nothing.
    cancelRequested.set(false);
    try {
      const found = await findEntry(mediaId);
      if (!found) return;
      captureSourceRef(mediaId, found.media);
      const title = resolveTitle(found.media);
      detailTitle.set(title);
      detailCover.set(
        String(
          found.media.coverImage?.large ??
            found.media.coverImage?.extraLarge ??
            "",
        ),
      );
      detailRead.set(found.read);
      const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
      ctx.toast.info(`Checking sources for ${title}…`);

      // Merged onto the prior probes so sources don't blank to "not scanned".
      const merge = (probes: ProbeMap) => ({
        ...probeCache.get()[mediaId],
        ...probes,
      });
      const { probes, result } = await scanOneManga(
        mediaId,
        found.media,
        found.read,
        gap,
        (partial) => setProbes(mediaId, merge(partial), false),
      );
      setProbes(mediaId, merge(probes));

      syncRow(mediaId, result, String(found.status) === "CURRENT");

      ctx.toast.success(`${result.sources} sources have ${title}`);
    } catch {
      ctx.toast.error("Failed to probe sources");
    } finally {
      if (probingId.get() === mediaId) probingId.set(null);
      scanProgress.set(null);
      scanningProviders.set(null);
      livePush(["digest", "probes", "exclusions"]);
    }
  }

  async function scanOneProvider(mediaId: number, provider: string) {
    if (scanning.get() || individualScanRunning()) return;
    scanningProvider.set(provider);
    cancelRequested.set(false); // don't inherit a stale cancel from a prior scan
    // 1-step progress so the floating panel shows: this also fires from the
    // manual-match hook / re-include, outside the detail's own spinner.
    scanProgress.set({ mediaId, done: 0, total: 1 });
    try {
      const found = await findEntry(mediaId);
      if (!found) return;
      const providers = ctx.manga.getProviders();
      const titles = collectTitles(found.media);
      const year = found.media.startDate?.year;
      await ctx.manga.emptyCache(mediaId);
      const { chapters, error } = await readContainer(
        mediaId,
        provider,
        titles,
        year,
        true,
      );
      scanProgress.set({ mediaId, done: 1, total: 1 });
      if (cancelRequested.get()) return;
      const probe = makeProbe(
        provider,
        providers[provider] ?? provider,
        chapters,
        error,
      );
      const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
      const merged = {
        ...(probeCache.get()[mediaId] ?? {}),
        [provider]: probe,
      };
      setProbes(mediaId, merged);
      syncRow(
        mediaId,
        buildResult(
          mediaId,
          {
            title: resolveTitle(found.media),
            cover:
              found.media.coverImage?.large ??
              found.media.coverImage?.extraLarge,
          },
          found.read,
          gap,
          merged,
        ),
        String(found.status) === "CURRENT",
      );
    } catch {
      ctx.toast.error("Failed to scan source");
    } finally {
      scanningProvider.set("");
      scanProgress.set(null);
      livePush(["digest", "probes"]);
    }
  }

  async function loadDetailMeta(mediaId: number) {
    const found = await findEntry(mediaId);
    if (!found) return;
    detailTitle.set(resolveTitle(found.media));
    detailCover.set(
      String(
        found.media.coverImage?.large ??
          found.media.coverImage?.extraLarge ??
          "",
      ),
    );
    detailRead.set(found.read);
  }

  // Never scans: re-fetching a source stays on demand (the Scan buttons).
  function openDetail(mediaId: number) {
    detailId.set(mediaId);
    void syncProbesFromCache(mediaId);
    if (!results.get().some((r) => r.mediaId === mediaId)) {
      void loadDetailMeta(mediaId);
    }
  }

  function rescanCurrent() {
    const id = detailId.get();
    if (id == null || probingId.get() === id) return;
    void probeMangaDetail(id);
  }

  // Manual exclude/include also pin the source so a later scan's auto-exclude
  // can't undo the user's choice.
  function setExcluded(
    mediaId: number,
    provider: string,
    exclude: boolean,
    reason: ExcludeReason = "other",
  ) {
    const key = String(mediaId);
    const excluded = getExcluded();
    const pinned = getPinned();
    if (exclude) {
      if (!excluded[key]) excluded[key] = {};
      excluded[key][provider] = { reason, updatedAt: Date.now() };
    } else {
      const prev = excluded[key]?.[provider];
      if (prev) {
        excluded[key][provider] = {
          ...prev,
          updatedAt: Date.now(),
          deletedAt: Date.now(),
        };
      }
    }
    if (!pinned[key]) pinned[key] = {};
    pinned[key][provider] = { updatedAt: Date.now() };
    setExcludedMap(excluded);
    setPinnedMap(pinned);
    // Digest/probes changed by the rescan below ride that scan's own push.
    livePush(["exclusions", "pins"]);
    ctx.toast.info(exclude ? "Excluded source" : "Included source");
    // A re-included source was never probed, so fetch JUST it. Excluding drops
    // it from the summary at once so a wrong-match can't keep its +N.
    if (!exclude && detailId.get() === mediaId) {
      void scanOneProvider(mediaId, provider);
    } else {
      rebuildStoredRow(mediaId);
    }
  }

  function toRow(r: MangaResult): EntryListRow {
    const prog = scanProgress.get();
    const scanning =
      prog != null && prog.mediaId === r.mediaId
        ? tray.badge(prog.total ? `⏳ ${prog.done}/${prog.total}` : "⏳", {
            intent: "gray",
          })
        : null;
    const actions: unknown[] = [];
    if (scanning) actions.push(scanning);
    const s = statusFor(r);
    actions.push(
      tray.tooltip(tray.badge(s.label, { intent: s.intent }), { text: s.tip }),
    );
    actions.push(
      tray.tooltip(
        tray.button("⚙️", {
          onClick: ctx.eventHandler(`msu-detail-${r.mediaId}`, () =>
            openDetail(r.mediaId),
          ),
          size: "sm",
          intent: "gray-subtle",
        }),
        { text: "Sources & details" },
      ),
    );
    return {
      cover: r.cover,
      title: r.title,
      chapter: r.read,
      openInPlace: {
        onClick: ctx.eventHandler(`msu-open-${r.mediaId}`, () => {
          ctx.screen.navigateTo("/manga/entry", { id: String(r.mediaId) });
          tray.close();
        }),
        tooltip: "Open in seanime",
      },
      actions,
    };
  }

  function listSection(headerLabel: string, rows: MangaResult[]): unknown {
    if (!rows.length) return null;
    return entryList(tray, {
      headerLabel,
      rows: rows.map(toRow),
      totalCount: rows.length,
      searchActive: false,
      searchFieldRef: noSearchRef,
      searchPlaceholder: "",
      onSearch: "",
      onClearSearch: "",
      showSearchRow: false,
      emptyText: "",
      noMatchText: "",
    });
  }

  function renderNewOn(): unknown {
    return listSection(
      "New chapters",
      results.get().filter((r) => r.isNew),
    );
  }

  // Only manga WITHOUT new chapters, so none is listed twice.
  function renderResults(): unknown {
    return listSection(
      "Reading list",
      results.get().filter((r) => !r.isNew),
    );
  }

  function renderSyncSection(): unknown {
    const start = deviceStart.get();
    const connected = hasSync();
    const via = oauthToken() ? "GitHub login" : patToken() ? "PAT" : "";

    return githubConnect(tray, {
      deviceStart: start,
      title: "🌐 Sync",
      connecting: connecting.get(),
      connected,
      // Only the device-flow token is clearable here; a PAT lives in config.
      disconnectable: !!oauthToken(),
      connectEvent: "msu-connect",
      disconnectEvent: "msu-sync-disconnect",
      status: {
        connected,
        syncing: syncing.get(),
        lastSyncedAt: syncedAt.get(),
        via,
      },
      connectedActions: [
        {
          label: syncing.get() ? "Syncing…" : "Sync now",
          onClick: "msu-sync-now",
          disabled: syncing.get(),
        },
      ],
    });
  }

  function renderDetail(): unknown {
    const id = detailId.get();
    if (id == null) return null;
    const key = String(id);
    const cur = results.get().find((r) => r.mediaId === id);
    const excluded = getExcludedView();
    const excludedForManga = excluded[key] ?? {};
    const probeByProvider = probeCache.get()[id] ?? {};
    const matchesForManga = getMatches()[key] ?? {};
    const matchWarn = (pid: string): EntryListRow["warn"] => {
      const div = matchDivergence(matchesForManga[pid]);
      if (!div.diverges) return undefined;
      return div.reason === "different"
        ? {
            label: "⚠ ≠",
            tooltip:
              "Matched to a different series on another device — count may be off.",
          }
        : {
            label: "⚠ ?",
            tooltip:
              "Manually matched on another device, not here — count may be off.",
          };
    };
    // probingId is set synchronously, so loading shows on the first re-render
    // before the awaits reach scanProgress (which also covers the global scan).
    const prog = scanProgress.get();
    const hasProg = prog != null && prog.mediaId === id;
    const scanningThis = probingId.get() === id || hasProg;
    // ANY running scan (even global, on another manga) disables these: only one
    // runs at a time, so a click would just be rejected.
    const busy =
      scanningThis || scanningProvider.get() !== "" || scanning.get();
    const inflight = scanningProviders.get();
    const isPidScanning = (pid: string): boolean =>
      scanningProvider.get() === pid ||
      (inflight?.mediaId === id && inflight.pids.includes(pid));
    const title = cur?.title || detailTitle.get() || "Manga";
    const read = cur?.read ?? detailRead.get();
    const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
    const providers = ctx.manga.getProviders();
    const { odd } = countedSources(
      probeByProvider,
      providers,
      excludedForManga,
      gap,
    );
    const probeWarn = (pid: string): EntryListRow["warn"] => {
      const p = probeByProvider[pid];
      if (p?.errored && p.error)
        return { label: "ⓘ", tooltip: String(p.error), intent: "alert" };
      if (odd.has(pid))
        return {
          label: "⚠ #",
          tooltip:
            "Numbering runs far ahead of the other sources, left out of +N.",
          intent: "warning",
        };
      return undefined;
    };

    const head = trayHeader(tray, {
      title,
      subtitle: read > 0 ? `Read c.${read}` : "Not started",
      // String() unwraps a goja-wrapped empty cover so `||` falls through to the
      // manifest icon instead of passing an empty (but truthy) src to tray.img.
      iconUrl: String(cur?.cover ?? "") || detailCover.get() || undefined,
      right: [
        tray.button("← Back", {
          onClick: "msu-back",
          size: "sm",
          intent: "gray-subtle",
        }),
      ],
    });

    const actionRow = tray.flex(
      [
        ...(Object.keys(excludedForManga).length > 0
          ? [
              tray.button("Clear exclusions", {
                onClick: ctx.eventHandler(`msu-clr-${id}`, () => {
                  if (scanning.get() || individualScanRunning()) {
                    ctx.toast.info("A scan is already running");
                    return;
                  }
                  clearExclusions(id);
                  ctx.toast.success("Exclusions cleared — rescanning sources");
                  void probeMangaDetail(id);
                }),
                size: "sm",
                intent: "alert-subtle",
                disabled: busy,
              }),
            ]
          : []),
        tray.button(
          scanningThis
            ? hasProg
              ? `Scanning ${prog.done}/${prog.total}`
              : "Scanning…"
            : "↻ Scan this manga",
          {
            onClick: ctx.eventHandler(`msu-rescan-${id}`, () =>
              rescanCurrent(),
            ),
            size: "sm",
            intent: "gray-subtle",
            loading: scanningThis,
            disabled: busy && !scanningThis,
          },
        ),
        tray.button("Open →", {
          onClick: ctx.eventHandler(`msu-dopen-${id}`, () => {
            ctx.screen.navigateTo("/manga/entry", { id: key });
            tray.close();
          }),
          size: "sm",
          intent: "gray-subtle",
        }),
      ],
      { gap: 2, style: { alignItems: "center", justifyContent: "flex-end" } },
    );

    const sourceStatus = (
      p: ProviderProbe | undefined,
    ): { label: string; intent: $ui.BadgeComponentIntent } => {
      if (!p) return { label: "not scanned", intent: "gray" };
      if (!p.matched)
        return p.errored
          ? { label: "error", intent: "alert" }
          : { label: "no match", intent: "warning" };
      const kind = classify(read, p.latest, p.count, p.errored, gap);
      const newCount = unreadChapters(read, p.latest);
      const intent =
        newCount > 0 ? "success" : kind === "outdated" ? "warning" : "gray";
      return { label: `+${newCount}`, intent };
    };

    const availableRow = (pid: string): EntryListRow => {
      const p = probeByProvider[pid];
      const name = p ? p.providerName : String(providers[pid] ?? pid);
      return {
        title: name,
        status: sourceStatus(p),
        warn: matchWarn(pid) ?? probeWarn(pid),
        chapter: p?.matched ? p.latest : undefined,
        actions: [
          tray.tooltip(
            tray.button(isPidScanning(pid) ? "…" : "↻", {
              onClick: ctx.eventHandler(`msu-rescan1-${id}-${pid}`, () =>
                scanOneProvider(id, pid),
              ),
              size: "sm",
              intent: "gray-subtle",
              loading: isPidScanning(pid),
              disabled: busy && !isPidScanning(pid),
            }),
            { text: "Rescan this source" },
          ),
          tray.dropdownMenu({
            trigger: tray.button("Exclude ▾", {
              size: "sm",
              intent: "alert-subtle",
            }),
            items: (Object.keys(REASONS) as ExcludeReason[]).map((rk) =>
              // Positional form: the object `{ item }` form renders as an
              // empty-type component ("component type '' not found").
              tray.dropdownMenuItem(
                tray.badge(REASONS[rk].menu, { intent: reasonIntent(rk) }),
                {
                  onClick: ctx.eventHandler(`msu-exc-${id}-${pid}-${rk}`, () =>
                    setExcluded(id, pid, true, rk),
                  ),
                },
              ),
            ),
          }),
        ],
      };
    };

    // Excluded sources aren't probed, so no status count / chapter.
    const excludedRow = (pid: string): EntryListRow => {
      const p = probeByProvider[pid];
      const name = p ? p.providerName : String(providers[pid] ?? pid);
      const reason = excludedForManga[pid] as ExcludeReason;
      return {
        title: name,
        status: { label: reasonLabel(reason), intent: reasonIntent(reason) },
        warn: matchWarn(pid),
        actions: [
          tray.button("Include", {
            onClick: ctx.eventHandler(`msu-inc-${id}-${pid}`, () =>
              setExcluded(id, pid, false),
            ),
            size: "sm",
            intent: "primary-subtle",
          }),
        ],
      };
    };

    const latestOf = (pid: string) => probeByProvider[pid]?.latest ?? -1;
    const includedIds = Object.keys(providers)
      .filter((pid) => pid !== "local-manga" && excludedForManga[pid] == null)
      .filter((pid) => isActiveProvider(pid, providers))
      .sort((a, b) => {
        const byLatest = latestOf(b) - latestOf(a);
        if (byLatest !== 0) return byLatest;
        return String(providers[a] ?? a).localeCompare(
          String(providers[b] ?? b),
        );
      });
    const excludedIds = Object.keys(excludedForManga)
      .filter((pid) => isActiveProvider(pid, providers))
      .sort((a, b) =>
        String(providers[a] ?? a).localeCompare(String(providers[b] ?? b)),
      );
    const availableSection = entryList(tray, {
      headerLabel: "AVAILABLE",
      rows: includedIds.map(availableRow),
      totalCount: includedIds.length,
      searchActive: false,
      searchFieldRef: noSearchRef,
      searchPlaceholder: "",
      onSearch: "",
      onClearSearch: "",
      showSearchRow: false,
      emptyText: scanningThis ? "Scanning sources…" : "No sources",
      noMatchText: "",
    });
    const excludedSection = excludedIds.length
      ? entryList(tray, {
          headerLabel: "EXCLUDED",
          rows: excludedIds.map(excludedRow),
          totalCount: excludedIds.length,
          searchActive: false,
          searchFieldRef: noSearchRef,
          searchPlaceholder: "",
          onSearch: "",
          onClearSearch: "",
          showSearchRow: false,
          emptyText: "",
          noMatchText: "",
        })
      : null;

    const blocks = [head, actionRow, availableSection, excludedSection];
    return tray.stack(joinDividers(tray, blocks), { gap: 3 });
  }

  // Set before any ctx.effect/state write: seanime renders on its scheduler
  // goroutine while register still runs, and a nil render fn throws.
  tray.render(() => {
    const pc = pendingConfirm.get();
    if (pc) return renderGlobalConfirm(pc);
    if (detailId.get() != null) return renderDetail();

    const header = trayHeader(tray, {
      subtitle: status.get() || "Detect new chapters across your reading list",
      right: scanning.get()
        ? [
            tray.button("⌫ Cancel", {
              onClick: "msu-cancel",
              size: "sm",
              intent: "alert-subtle",
              disabled: cancelRequested.get(),
            }),
          ]
        : [
            // Stays enabled during a per-manga scan so rejectIfBusy can toast
            // instead of the click silently doing nothing.
            tray.button("↻ Scan", {
              onClick: "msu-scan",
              size: "sm",
            }),
            tray.dropdownMenu({
              trigger: tray.button("⋮", {
                size: "sm",
                intent: "gray-subtle",
              }),
              items: [
                tray.dropdownMenuItem(tray.span("↻ Force rescan"), {
                  onClick: "msu-force",
                }),
                tray.dropdownMenuItem(tray.span("Clear exclusions"), {
                  onClick: "msu-clear-excl",
                  className: ALERT_MENU_ITEM_STYLE,
                }),
              ],
            }),
          ],
    });
    const blocks = [
      header,
      renderSyncSection(),
      renderNewOn(),
      renderResults(),
    ];
    return tray.stack(joinDividers(tray, blocks), { gap: 3 });
  });

  ctx.effect(() => {
    const newCount = results.get().filter((r) => r.isNew).length;
    if (scanning.get()) {
      tray.updateBadge({ number: newCount, intent: "info" });
      return;
    }
    tray.updateBadge(
      newCount > 0 ? { number: newCount, intent: "success" } : { number: 0 },
    );
  }, [results, scanning]);

  // `kind` tells the panel's "x/y" apart: a global scan counts MANGA, a
  // per-manga scan counts SOURCES. scanProgress has no title, so it's pulled
  // from the detail / the manga's row.
  const panelStatus = ctx.state<{
    done: number;
    total: number;
    title: string;
    cover?: string;
    mediaId: number;
    cancelling: boolean;
    kind: "library" | "sources";
  } | null>(null);
  ctx.effect(() => {
    const cancelling = cancelRequested.get();
    const g = scanStatus.get();
    if (g) {
      panelStatus.set({ ...g, cancelling, kind: "library" });
      return;
    }
    const p = scanProgress.get();
    if (p) {
      const row = results.get().find((r) => r.mediaId === p.mediaId);
      const title = detailTitle.get() || row?.title || "";
      const cover = String(detailCover.get() || "") || row?.cover;
      panelStatus.set({
        done: p.done,
        total: p.total,
        title,
        cover,
        mediaId: p.mediaId,
        cancelling,
        kind: "sources",
      });
      return;
    }
    panelStatus.set(null);
  }, [scanStatus, scanProgress, detailTitle, detailCover, cancelRequested]);

  const scanPanel = ctx.newWebview({
    slot: "fixed",
    width: "320px",
    height: "108px",
    hidden: true,
    window: { draggable: true, defaultPosition: "bottom-right" },
  });
  scanPanel.channel.sync("scan", panelStatus);
  // One flag covers every scan path: runScan and scanOneManga break on it,
  // scanOneProvider drops its result.
  scanPanel.channel.on("panel-cancel", () => {
    if (!scanning.get() && !individualScanRunning()) return;
    cancelRequested.set(true);
    status.set("Cancelling…");
  });
  scanPanel.channel.on("panel-open", (mediaId: unknown) => {
    const id = Number(mediaId ?? 0);
    if (!Number.isFinite(id) || id <= 0) return;
    if (currentMediaId.get() === id) {
      openDetail(id);
      try {
        tray.open();
      } catch {
        /* tray unavailable (not pinned) */
      }
      return;
    }
    // Also switch an open tray so it doesn't keep showing the old manga.
    ctx.screen.navigateTo("/manga/entry", { id: String(id) });
    if (trayIsOpen) openDetail(id);
  });
  scanPanel.setContent(() => scanPanelHtml);
  // Only on the visibility transition: show() each tick re-mounts the iframe
  // (reset to the 0% HTML before the sync re-pushes), the 0→N flicker.
  let panelVisible = false;
  ctx.effect(() => {
    const visible = panelStatus.get() != null;
    if (visible === panelVisible) return;
    panelVisible = visible;
    if (visible) scanPanel.show();
    else scanPanel.hide();
  }, [panelStatus]);

  // Cached probes only, no provider fetch, so it's cheap on every tray open/back.
  async function refreshProgress() {
    let col: $app.Manga_Collection;
    try {
      col = await ctx.manga.getCollection();
    } catch {
      return;
    }
    const readById: Record<number, number> = {};
    for (const list of col.lists ?? []) {
      for (const e of list.entries ?? []) {
        const m = e?.media as $app.AL_BaseManga | undefined;
        if (m)
          readById[Number(e.mediaId ?? m.id)] = Number(
            e.listData?.progress ?? 0,
          );
      }
    }
    const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
    const stored = getResults();
    const probesById = probeCache.get();
    let changed = false;
    const next = results.get().map((r) => {
      const read = readById[r.mediaId] ?? r.read;
      const probes = probesById[r.mediaId];
      let latest = r.latest;
      let sources = r.sources;
      let newSources = r.newSources;
      let kind = r.kind;
      if (probes && Object.keys(probes).length > 0) {
        const summary = buildResult(r.mediaId, r, read, gap, probes);
        latest = summary.latest;
        sources = summary.sources;
        newSources = summary.newSources;
        kind = summary.kind;
      } else if (r.sources > 0) {
        kind = classify(read, r.latest, r.sources, false, gap);
      }
      const isNew = kind === "new";
      if (
        Number(read) === Number(r.read) &&
        latest === r.latest &&
        sources === r.sources &&
        newSources === r.newSources &&
        kind === r.kind &&
        isNew === r.isNew
      ) {
        return r;
      }
      changed = true;
      const row = { ...r, read, latest, sources, newSources, kind, isNew };
      stored[String(r.mediaId)] = {
        title: row.title,
        cover: row.cover,
        latest,
        read,
        sources,
        newSources,
        kind,
        updatedAt: row.updatedAt,
        lastScannedAt: r.lastScannedAt,
      };
      return row;
    });
    if (changed) {
      setResults(stored);
      results.set(next);
    }
  }

  // Re-armed from onNavigate: SPA nav doesn't fire onMainTabReady.
  const dm = createDomDecorator(ctx);
  const headerProgress = createHeaderProgressReader(ctx);

  // All ~80 cards at once stampedes the denshi DOM bridge (silent read/append
  // failures → blank cards); fully serial is slow. 8 is a guess: lower it if
  // cards still drop, raise it if it's slow.
  const CARD_DECORATE_BATCH = 8;

  ctx.screen.onNavigate((e) => {
    const isManga = String(e.pathname ?? "").includes("/manga/");
    const raw = isManga ? e.searchParams?.id : "";
    const id = raw ? parseInt(String(raw), 10) : 0;
    const mediaId = Number.isFinite(id) ? id : 0;
    headerProgress.clearCache();
    currentMediaId.set(mediaId);
    delete lastMappingSigByMedia[mediaId];
    reconcileInactiveProviders();
    if (mediaId > 0) void syncProbesFromCache(mediaId);
    dm.arm();
  });

  tray.onClose(() => {
    trayIsOpen = false;
  });
  tray.onOpen(() => {
    trayIsOpen = true;
    void (async () => {
      const id = currentMediaId.get();
      reconcileInactiveProviders();
      for (const r of results.get()) {
        if (!r.isNew || r.mediaId === id) continue;
        await syncProbesFromCache(r.mediaId);
        $sleep(0);
      }
      await refreshProgress();
      if (id > 0) openDetail(id);
      else detailId.set(null);
      void requestSync("all", "tray opened", true);
    })();
  });

  // Static label: live status lives on the card badge and the "New on:" bar.
  const entryButton = ctx.action.newMangaPageButton({
    label: "📚",
    intent: "gray-subtle",
    tooltipText: "Manage source preferences",
  });
  entryButton.mount();
  entryButton.onClick((e) => {
    const id = Number(e.media?.id ?? 0);
    if (id > 0) {
      currentMediaId.set(id);
      openDetail(id);
    }
    try {
      tray.open();
    } catch {
      /* tray unavailable */
    }
  });

  const cardBadgeBgClass = (intent: $ui.BadgeComponentIntent): string => {
    switch (intent) {
      case "success":
        return "bg-green-500";
      case "warning":
        return "bg-orange-500";
      case "alert":
        return "bg-red-500";
      default:
        return "bg-gray-500";
    }
  };

  const cardBadgeContent = (
    mediaId: number,
    progress: number,
  ): {
    sig: string;
    row: MangaResult | undefined;
    label: string;
    intent: $ui.BadgeComponentIntent;
    tip: string;
  } => {
    const row = results.get().find((r) => r.mediaId === mediaId);
    if (!row) {
      return {
        sig: `${mediaId}:none`,
        row: undefined,
        label: "",
        intent: "gray",
        tip: "",
      };
    }
    const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
    const kind = cardBadgeKind(row, progress, gap);
    const s = statusFor({ ...row, read: progress, kind }, true);
    return {
      sig: `${mediaId}:${s.label}:${s.intent}`,
      row,
      label: s.label,
      intent: s.intent,
      tip: s.tip,
    };
  };

  // DOM-injected: seanime has no card-badge API. Unread uses the card's OWN live
  // progress so a read updates the badge with no gap.
  const decorateCard = async (el: $ui.DOMElement) => {
    let attrsCache: ReturnType<typeof readCardAttrs> | null = null;
    const cardAttrs = () => {
      if (!attrsCache) attrsCache = readCardAttrs(el);
      return attrsCache;
    };

    const { mediaId } = await cardAttrs();
    if (!mediaId) return;

    await dm.decorate(el, {
      marker: "msu-card-badge",
      lockKey: String(mediaId),
      sig: async () => {
        const { progress } = await cardAttrs();
        return cardBadgeContent(mediaId, progress).sig;
      },
      render: async (node) => {
        const { progress } = await cardAttrs();
        const { row, label, intent, tip } = cardBadgeContent(mediaId, progress);
        if (!row) {
          node.setStyle("display", "none");
          el.append(node);
          return;
        }
        const bgClass = cardBadgeBgClass(intent);
        node.setStyle("position", "absolute");
        node.setStyle("z-index", "16");
        node.setStyle("left", "0.25rem");
        node.setStyle("top", "0.5rem");
        node.setStyle("pointer-events", "none");
        node.setInnerHTML(
          `<span title="${tip}" class="UI-Badge__root inline-flex flex-none w-fit overflow-hidden justify-center items-center gap-2 group/badge text-white ${bgClass} h-7 px-1.5 text-xs font-semibold tracking-wide rounded-full shadow-md">${label}</span>`,
        );
        el.append(node);
      },
    });
  };

  // Yield between batches so the grid stays responsive while badges stream in.
  const decorateCards = async (els: $ui.DOMElement[]) => {
    for (let i = 0; i < els.length; i += CARD_DECORATE_BATCH) {
      await Promise.all(
        els.slice(i, i + CARD_DECORATE_BATCH).map((el) => decorateCard(el)),
      );
      $sleep(0);
    }
  };

  const escHtml = (s: string) =>
    String(s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/"/g, "&quot;");

  // Informational only: a plugin can't flip the reader's Source dropdown.
  // Progress is read live from the entry header, so a read updates the counts.
  const buildBarItems = async (container: $ui.DOMElement, mediaId: number) => {
    const selectedPid = await readSelectedProvider(ctx, container);
    let read = results.get().find((r) => r.mediaId === mediaId)?.read ?? 0;
    const fromHeader = await headerProgress.read();
    if (fromHeader != null) read = fromHeader;

    const key = String(mediaId);
    const probes = probeCache.get()[mediaId] ?? {};
    const excluded = getExcludedView()[key] ?? {};
    const matchesForManga = getMatches()[key] ?? {};
    const providers = ctx.manga.getProviders();
    const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
    const items = countedSources(probes, providers, excluded, gap)
      .counted.map((p) => ({ pid: p.provider, p }))
      .filter((x) => unreadChapters(read, x.p.latest) > 0)
      .map((x) => ({
        pid: x.pid,
        name: String(providers[x.pid] ?? x.p.providerName ?? x.pid),
        unread: unreadChapters(read, x.p.latest),
        latest: x.p.latest,
        // "" | "different" | "missing"
        warn: matchDivergence(matchesForManga[x.pid]).reason,
      }))
      .sort((a, b) => b.latest - a.latest || a.name.localeCompare(b.name));

    const sig = items.length
      ? `${selectedPid ?? ""}|${items.map((i) => `${i.pid}+${i.unread}${i.warn ? `!${i.warn}` : ""}`).join(",")}`
      : "none";

    return { items, selectedPid, sig };
  };

  const decorateBar = async (container: $ui.DOMElement) => {
    const mediaId = currentMediaId.get();
    if (!mediaId) return;

    await dm.decorate(container, {
      marker: "msu-bar",
      lockKey: "bar",
      sig: async () => (await buildBarItems(container, mediaId)).sig,
      scope: container,
      render: async (node) => {
        const { items, selectedPid } = await buildBarItems(container, mediaId);
        const headers = await container.query(
          "[data-chapter-list-header-container]",
        );
        const anchor = headers?.[0];
        if (!anchor) return;
        if (!items.length) {
          node.setStyle("display", "none");
          anchor.after(node);
          return;
        }
        node.setStyle("display", "flex");
        node.setStyle("flex-wrap", "wrap");
        node.setStyle("gap", "8px");
        node.setStyle("align-items", "center");
        node.setInnerHTML(
          `<span class="text-sm text-[--muted]">New on:</span>` +
            items
              .map((i) => {
                const warnNote = i.warn
                  ? ` · manual match ${i.warn === "different" ? "differs" : "missing"} across your devices`
                  : "";
                const title = `${escHtml(i.name)}: ${i.unread} unread chapter${i.unread === 1 ? "" : "s"}${warnNote}`;
                const label = `${escHtml(i.name)} +${i.unread}${i.warn ? " ⚠" : ""}`;
                const intentClass = selectedPid?.includes(i.pid)
                  ? "text-green bg-green-50 border-green-500 dark:text-green-300"
                  : "text-blue bg-blue-50 border-blue-500 dark:text-blue-300";

                return `<span title="${title}" class="UI-Badge__root inline-flex flex-none w-fit overflow-hidden justify-center items-center gap-2 group/badge ${intentClass} border border-opacity-40 dark:bg-opacity-10 h-6 px-2 text-xs font-semibold tracking-wide rounded-full">${label}</span>`;
              })
              .join(""),
        );
        anchor.after(node);
      },
    });
  };

  // Explicit passes cover cards mounted before the observers ran. Coalesced, or
  // near-simultaneous triggers each sweep the SAME ~80 cards concurrently.
  let cardsSweeping = false;
  let cardsDirty = false;
  const redecorateCards = async () => {
    if (cardsSweeping) {
      cardsDirty = true;
      return;
    }
    cardsSweeping = true;
    try {
      do {
        cardsDirty = false;
        reconcileInactiveProviders();
        const cards = await ctx.dom.query(
          '[data-media-entry-card-container][data-media-type="manga"]',
        );
        await decorateCards(cards ?? []);
      } while (cardsDirty);
    } catch (e) {
      log.warn("redecorateCards failed:", e);
    } finally {
      cardsSweeping = false;
    }
  };
  const redecorateBar = async () => {
    try {
      const cont = (await ctx.dom.query("[data-chapter-list-container]"))?.[0];
      if (cont) {
        void decorateBar(cont);
        void hookRefreshSourceButton(cont);
      }
    } catch {
      /* not on an entry page */
    }
  };

  // seanime's dialogs carry no data-* of their own, so they're told apart by title.
  const dialogTitle = async (dialog: $ui.DOMElement): Promise<string> => {
    const titleEl = (await dialog.query(".UI-Modal__title"))[0];
    return titleEl
      ? String((await titleEl.getText()) ?? "")
          .trim()
          .toLowerCase()
      : "";
  };

  // Newer seanime: a "Refresh source" header button that fires at once with no
  // confirm modal, so it starts the MSU scan of THIS manga directly. The attr
  // stamp stops re-fires double-attaching; a re-mounted header is re-hooked.
  const hookRefreshSourceButton = async (container: $ui.DOMElement) => {
    if (!currentMediaId.get()) return;
    let buttons: $ui.DOMElement[] = [];
    try {
      buttons =
        (await container.query(
          "[data-chapter-list-header-container] button",
        )) ?? [];
    } catch {
      return;
    }
    for (const btn of buttons) {
      try {
        const text = String((await btn.getText()) ?? "")
          .trim()
          .toLowerCase();
        if (text !== "refresh source") continue;
        if (await btn.hasAttribute("data-msu-refresh-source-hooked")) return;
        btn.setAttribute("data-msu-refresh-source-hooked", "1");
        btn.addEventListener("click", () => {
          if (!syncNativeButtons()) return;
          const id = currentMediaId.get();
          if (id <= 0) return;
          if (rejectIfBusy()) return;
          void probeMangaDetail(id);
        });
      } catch {
        /* couldn't hook this button */
      }
      return;
    }
  };

  // Older seanime: the header button only OPENS a "Reload sources" confirm modal
  // (which refetches just the SELECTED source), so hook its confirm button.
  const hookReloadModal = async (dialog: $ui.DOMElement) => {
    if (!currentMediaId.get()) return;
    try {
      if ((await dialogTitle(dialog)) !== "reload sources") return;
      // DOM order is Reload, Cancel, close (X).
      const btn = (await dialog.query("button:not(.UI-Modal__close)"))[0];
      if (!btn) return;
      if (await btn.hasAttribute("data-msu-reload-hooked")) return;
      btn.setAttribute("data-msu-reload-hooked", "1");
      btn.addEventListener("click", () => {
        if (!syncNativeButtons()) return;
        const id = currentMediaId.get();
        if (id <= 0) return;
        if (rejectIfBusy()) return;
        void probeMangaDetail(id);
      });
    } catch {
      /* couldn't hook this render */
    }
  };

  const watchManualMatchDialog = async (dialog: $ui.DOMElement) => {
    const mediaId = currentMediaId.get();
    if (mediaId <= 0) return;
    try {
      if ((await dialogTitle(dialog)) !== "manual match") return;

      const html = String(dialog.innerHTML ?? "");
      if (isManualMatchConfirmDialog(html)) return;

      const sig = mappingSigFromHtml(html);
      if (sig === null) return;

      const provider = await readSelectedProvider(ctx);
      if (!provider) return;

      // Recorded on every observed state, not only on change, so an
      // already-matched manga is captured on open (resolveMatchAction is
      // idempotent). Each instance owns its own leaf.
      const now = Date.now();
      const matches = getMatches();
      const action = resolveMatchAction(
        sig,
        matches[String(mediaId)]?.[provider]?.[myInstanceId],
      );
      if (action.type === "tombstone") {
        setMatches(
          tombstoneMatch(matches, mediaId, provider, myInstanceId, now),
        );
        livePush(["matches"]);
      } else if (action.type === "upsert") {
        setMatches(
          upsertMatch(
            matches,
            mediaId,
            provider,
            myInstanceId,
            action.mappedId,
            now,
          ),
        );
        livePush(["matches"]);
      }

      // The rescan is expensive: only when the mapping actually CHANGED.
      const prev = lastMappingSigByMedia[mediaId];
      lastMappingSigByMedia[mediaId] = sig;
      if (prev === undefined || prev === sig) return;

      void scanOneProvider(mediaId, provider).then(() => {
        dm.refresh();
        void redecorateBar();
      });
    } catch {
      /* modal parse failed */
    }
  };

  // A ctx.dom listener can't cancel seanime's own "Start refresh" handler (the
  // event reaches the plugin long after React ran), so MSU injects its own card
  // into the "Refresh manga sources" modal instead. The RadioGroup mounts only
  // in the idle mode-select state, so a running job parks a hidden marker.
  // Function replacers so a `$` in the value isn't read as a `$&` pattern.
  const MSU_CARD_HTML = refreshCardHtml
    .replace("__MANIFEST_ICON__", () => escHtml(String(__MANIFEST_ICON__)))
    .replace("__MANIFEST_NAME__", () => escHtml(String(__MANIFEST_NAME__)));

  const hookSourceRefreshModal = async (dialog: $ui.DOMElement) => {
    if (!syncNativeButtons()) return;
    try {
      if ((await dialogTitle(dialog)) !== "refresh manga sources") return;
    } catch {
      return;
    }
    await dm.decorate(dialog, {
      marker: "msu-refresh-modal",
      lockKey: "refresh-modal",
      scope: dialog,
      sig: async () =>
        (await dialog.query(".UI-RadioGroup__root"))?.[0] ? "idle" : "busy",
      render: async (node) => {
        // `dialog` IS `.UI-Modal__content` (radix stamps role="dialog" on the
        // Content element), so header/body/footer are its direct children and
        // querying for content (descendant-only) would miss the node it's on.
        const footer = (await dialog.query(".UI-Modal__footer"))?.[0];
        const group = (await dialog.query(".UI-RadioGroup__root"))?.[0];
        if (!footer || !group) {
          node.setStyle("display", "none");
          dialog.append(node);
          return;
        }
        node.setAttribute(
          "class",
          "rounded-xl border border-brand-500/40 bg-brand-500/5 p-3 space-y-2",
        );
        node.setInnerHTML(MSU_CARD_HTML);
        const btn = (await node.query("[data-msu-scan-btn]"))?.[0];
        btn?.addEventListener("click", () => requestConfirm("scan"));
        // Content-level sibling → inherits `.UI-Modal__content`'s grid gap-4.
        footer.before(node);
      },
    });
  };

  // A read changes the header's progress with no nav/scan/state change; push it
  // into `results` so everything rendering from state reacts, not just the DOM.
  const applyProgressFromDom = async (badgeEl?: $ui.DOMElement) => {
    const id = currentMediaId.get();
    if (!id) return;
    const read = await headerProgress.read(badgeEl);
    if (read == null) return;
    headerProgress.setCache(read);
    const cur = results.get().find((r) => r.mediaId === id);
    if (!cur || Number(cur.read) === read) return;
    const gap = Number($getUserPreference("farBehindGap") ?? "10") || 10;
    const probes = probeCache.get()[id];
    if (probes && Object.keys(probes).length) {
      syncRow(id, buildResult(id, cur, read, gap, probes));
    } else {
      const kind = classify(read, cur.latest, cur.sources, false, gap);
      syncRow(id, { ...cur, read, kind });
    }
  };

  // Cards: observe the grid (bulk add/remove) AND each card (the virtualized
  // grid reuses card elements in place).
  dm.observe(
    "[data-media-card-grid], [data-media-card-lazy-grid]",
    () => void redecorateCards(),
  );
  dm.observe(
    '[data-media-entry-card-container][data-media-type="manga"]',
    (els) => {
      void decorateCards(els ?? []);
    },
    { withInnerHTML: true },
  );
  dm.observe(
    "[data-chapter-list-container]",
    (els) => {
      const c = els[0];
      if (c) {
        void decorateBar(c);
        void hookRefreshSourceButton(c);
      }
    },
    { withInnerHTML: true },
  );
  // Dialogs are document-root radix portals, so they're observed on their own.
  dm.observe(
    "[role='dialog']",
    (els) => {
      for (const el of els ?? []) {
        void hookReloadModal(el);
        void hookSourceRefreshModal(el);
        void watchManualMatchDialog(el);
      }
    },
    { withInnerHTML: true },
  );
  dm.observe("[data-media-page-header-progress-badge-progress]", (els) => {
    void (async () => {
      await applyProgressFromDom(els?.[0]);
      await redecorateBar();
    })();
  });
  dm.pass(redecorateCards);
  dm.pass(redecorateBar);

  // A scan changes plugin state but NOT seanime's DOM, so nudge a repaint.
  ctx.effect(() => {
    results.get();
    probeCache.get();
    scanProgress.get();
    currentMediaId.get();
    dm.refresh();
  }, [results, probeCache, scanProgress, currentMediaId]);

  // A state-driven view swap, not tray.modal: a controlled tray.modal didn't
  // reliably close on Cancel/confirm.
  function renderGlobalConfirm(kind: ConfirmKind): unknown {
    const cfg = CONFIRM[kind];
    const head = trayHeader(tray, {
      title: cfg.title,
      subtitle: cfg.subtitle,
    });
    const actionRow = tray.flex(
      [
        tray.button("Cancel", {
          onClick: "msu-gconfirm-close",
          size: "sm",
          intent: "gray-subtle",
        }),
        tray.button(cfg.button, {
          onClick: "msu-gconfirm-run",
          size: "sm",
          intent: "primary",
        }),
      ],
      { gap: 2, style: { alignItems: "center", justifyContent: "flex-end" } },
    );
    return tray.stack(joinDividers(tray, [head, actionRow]), { gap: 3 });
  }

  const autoSync = ($getUserPreference("autoSync") ?? "false") === "true";
  if (autoSync && hasSync()) {
    const mins = Math.max(
      5,
      Number($getUserPreference("syncIntervalMinutes") ?? "30") || 30,
    );
    // cron minute field is 0-59; for >= 60 min use an hour-step expression.
    const expr =
      mins < 60 ? `*/${mins} * * * *` : `0 */${Math.round(mins / 60)} * * *`;
    try {
      ctx.cron.add("msu-auto-sync", expr, () => {
        void requestSync("all", "auto", true);
      });
      ctx.cron.start();
    } catch (e) {
      ctx.toast.error(`Auto-sync schedule failed: ${(e as Error).message}`);
    }
  }

  // No state writes in register itself: the batch timer would render on another
  // goroutine mid-register (Panic in Register). onNavigate replies after it.
  dm.start();
  ctx.screen.loadCurrent();
};
