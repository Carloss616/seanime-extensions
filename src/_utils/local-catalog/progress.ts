// Entries are Manga_/Anime_EntryListData plus an epoch-ms `updatedAt` for
// last-write-wins; `score` is the AniList RAW (POINT_100) value.

export const EMPTY_DOC: LocalProgress = {
  version: 1,
  updatedAt: 0,
  manga: {},
  anime: {},
};

function emptyDoc(): LocalProgress {
  return { version: 1, updatedAt: 0, manga: {}, anime: {} };
}

// Spread so future EntryListData fields survive; only `updatedAt` is forced
// numeric, the one field the LWW merge needs.
function parseEntries<T extends { updatedAt: number }>(
  src: unknown,
  log: Console,
  label: string,
): Record<string, T> {
  const out: Record<string, T> = {};
  if (!src || typeof src !== "object") return out;
  for (const [k, v] of Object.entries(
    src as Record<string, Record<string, unknown>>,
  )) {
    if (!v || typeof v !== "object") continue;
    const updatedAt = typeof v.updatedAt === "number" ? v.updatedAt : 0;
    if (typeof v.updatedAt !== "number") {
      log.warn(`${label} entry ${k} missing updatedAt, treating as 0`);
    }
    // Legacy entries stored the score as `scoreRaw`: fold it into `score`
    // (which wins) and drop the key. 0 is AniList's "un-rated", so a legacy
    // `scoreRaw: 0` must not become a phantom rating.
    const { scoreRaw, ...rest } = v;
    if (scoreRaw != null && Number(scoreRaw) > 0 && rest.score == null) {
      rest.score = scoreRaw;
    }
    out[k] = { ...rest, updatedAt } as unknown as T;
  }
  return out;
}

export function parseProgress(
  raw: string | unknown,
  log: Console,
): LocalProgress {
  if (raw == null || raw === "") return emptyDoc();
  let data: Partial<LocalProgress> = raw as Partial<LocalProgress>;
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
    log.warn(`progress.json version ${data.version} unknown, keeping entries`);
  }
  return {
    version: typeof data.version === "number" ? data.version : 1,
    updatedAt: typeof data.updatedAt === "number" ? data.updatedAt : 0,
    manga: parseEntries<MangaProgressEntry>(data.manga, log, "progress"),
    anime: parseEntries<AnimeProgressEntry>(data.anime, log, "anime"),
  };
}

// Local ids ascending, then other apps' `<source>:<id>` keys: Number() of
// those is NaN, which breaks a numeric sort's order.
function compareProgressKeys(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  const aNum = Number.isFinite(na);
  const bNum = Number.isFinite(nb);
  if (aNum && bNum) return na - nb;
  if (aNum !== bNum) return aNum ? -1 : 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

// Nested objects too: another app's fields (`trackers`) also come back from
// $storage in random order.
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!value || typeof value !== "object") return value;
  const obj = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(obj).sort()) {
    if (obj[k] === null || obj[k] === undefined) continue;
    out[k] = sortKeys(obj[k]);
  }
  return out;
}

// Canonical key order: $storage's Go map order is random, and GitHub makes a
// new gist revision for any body change, key order included. Stable bytes let
// redundant pushes no-op.
function serializeEntries(
  map: Record<string, Record<string, unknown>>,
): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = {};
  const ids = Object.keys(map).sort(compareProgressKeys);
  for (const id of ids) {
    const e = map[id];
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(e).sort()) {
      const val = e[k];
      // null: $storage round-trips blanks to null, which JSON.stringify keeps.
      // score 0: AniList's "un-rated"; emitting it adds phantom ratings.
      if (val === null || val === undefined) continue;
      if (k === "score" && Number(val) === 0) continue;
      sorted[k] = sortKeys(val);
    }
    out[id] = sorted;
  }
  return out;
}

export function serializeProgress(doc: LocalProgress): string {
  const stable = {
    version: doc.version ?? 1,
    updatedAt: doc.updatedAt ?? 0,
    manga: serializeEntries(
      doc.manga as unknown as Record<string, Record<string, unknown>>,
    ),
    anime: serializeEntries(
      (doc.anime ?? {}) as unknown as Record<string, Record<string, unknown>>,
    ),
  };
  return JSON.stringify(stable, null, 2);
}

// Last-write-wins by updatedAt; a same-ms tie goes to the higher progress
// (reads are monotonic), then to local.
function mergeEntries<T extends { updatedAt?: number; progress?: number }>(
  local: Record<string, T>,
  remote: Record<string, T>,
): Record<string, T> {
  const out: Record<string, T> = {};
  const ids = new Set<string>([...Object.keys(local), ...Object.keys(remote)]);
  for (const id of ids) {
    const l = local[id];
    const r = remote[id];
    // Copies, so callers writing into the result can't mutate the inputs.
    if (!l) {
      out[id] = { ...(r as T) };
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

// The caller passes Date.now() so tests stay deterministic.
export function mergeProgress(
  local: LocalProgress,
  remote: LocalProgress,
  now = 0,
): LocalProgress {
  return {
    version: 1,
    updatedAt: now,
    manga: mergeEntries(local.manga, remote.manga),
    anime: mergeEntries(local.anime ?? {}, remote.anime ?? {}),
  };
}

// Skips the top-level updatedAt (mergeProgress always bumps it) so an
// unchanged sync doesn't push a noise gist revision. Manga only: there is no
// anime sync yet. String()/Number(): one side may be goja-wrapped ($storage),
// and wrapped primitives aren't === to JS ones.
export function progressMangaEquals(
  a: Record<string, MangaProgressEntry>,
  b: Record<string, MangaProgressEntry>,
): boolean {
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
    if (String(ae.startedAt ?? "") !== String(be.startedAt ?? "")) return false;
    if (String(ae.completedAt ?? "") !== String(be.completedAt ?? "")) {
      return false;
    }
    if (String(ae.status ?? "") !== String(be.status ?? "")) return false;
  }
  return true;
}

export function diffProgress(
  local: LocalProgress,
  remote: LocalProgress,
): { localOnly: number; remoteOnly: number; conflicts: number } {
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
