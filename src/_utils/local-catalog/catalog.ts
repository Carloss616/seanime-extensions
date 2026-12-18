// Entries are $app.AL_BaseManga / AL_BaseAnime plus a per-record `updatedAt`
// for merging.

export function resolveUserPreferred(title: unknown): string | undefined {
  if (typeof title === "string") {
    return title.trim() || undefined;
  }
  if (title && typeof title === "object") {
    const t = title as $app.AL_BaseManga_Title;
    const v = t.userPreferred || t.english || t.romaji || t.native;
    return v?.trim() || undefined;
  }
  return undefined;
}

export function coerceTitle(title: unknown): $app.AL_BaseManga_Title {
  if (typeof title === "string") {
    const t = title.trim();
    return { userPreferred: t, english: t };
  }
  if (title && typeof title === "object") {
    const t = title as $app.AL_BaseManga_Title;
    const up = t.userPreferred || t.english || t.romaji || t.native;
    return { ...t, userPreferred: up };
  }
  return {};
}

// A removed entry: kept so every app drops its copy, then purged.
export type CatalogTombstone = {
  id: number;
  updatedAt: number;
  deletedAt: number;
};
type Row = { id: number; updatedAt?: number; deletedAt?: number };

export const PURGE_AFTER_MS = 90 * 24 * 60 * 60 * 1000;

const tombstoneOf = (item: unknown): CatalogTombstone | undefined => {
  const e = item as Partial<CatalogTombstone> | null;
  const id = Number(e?.id);
  if (!e || !Number.isInteger(id) || id < 1) return undefined;
  if (typeof e.deletedAt !== "number" || !Number.isFinite(e.deletedAt))
    return undefined;
  const updatedAt =
    typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt)
      ? e.updatedAt
      : e.deletedAt;
  return { id, updatedAt, deletedAt: e.deletedAt };
};

function parseNamespace<T extends { id: number; title?: unknown }>(
  list: unknown[],
  log: Console,
): T[] {
  const byId = new Map<number, T>();
  for (const item of list) {
    const entry = item as Partial<T>;
    if (!entry || typeof entry !== "object") continue;
    const id = Number(entry.id);
    // A tombstone hides an earlier row of its id; the last item wins.
    if (tombstoneOf(item)) {
      byId.delete(id);
      continue;
    }
    if (!Number.isInteger(id) || id < 1) {
      log.warn("skipping entry with invalid id");
      continue;
    }
    if (!resolveUserPreferred(entry.title)) {
      log.warn(`skipping entry ${id} with no title`);
      continue;
    }
    if (byId.has(id)) {
      log.warn(`duplicate id ${id}, last wins`);
    }
    const out = {
      ...entry,
      id,
      title: coerceTitle(entry.title),
    } as T;
    byId.set(id, out);
  }
  return Array.from(byId.values());
}

export function parseCatalog(
  raw: string | unknown,
  log: Console,
): LocalCatalog {
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return { manga: [], anime: [] };
    }
  }
  if (Array.isArray(data)) {
    return { manga: parseNamespace(data, log), anime: [] };
  }
  if (data && typeof data === "object") {
    const doc = data as LocalCatalog;
    return {
      manga: Array.isArray(doc.manga) ? parseNamespace(doc.manga, log) : [],
      anime: Array.isArray(doc.anime)
        ? parseNamespace<AnimeCatalogEntry>(doc.anime, log)
        : [],
    };
  }
  return { manga: [], anime: [] };
}

/** The catalog's tombstones, the last item of each id winning as above. */
export function parseTombstones(raw: string | unknown): CatalogTombstone[] {
  let data: unknown = raw;
  if (typeof raw === "string") {
    try {
      data = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(data)
    ? data
    : (data as { manga?: unknown } | null)?.manga;
  if (!Array.isArray(list)) return [];
  const byId = new Map<number, CatalogTombstone>();
  for (const item of list) {
    const id = Number((item as { id?: unknown } | null)?.id);
    const tombstone = tombstoneOf(item);
    if (tombstone) byId.set(id, tombstone);
    else byId.delete(id);
  }
  return Array.from(byId.values());
}

export const isTombstone = (row: Row): row is CatalogTombstone =>
  row.deletedAt != null;

// Stable key order so a redundant gist push is byte-equal and GitHub no-ops
// instead of adding a revision. Nullish values are dropped: $storage turns
// `undefined` into `null`, which JSON.stringify keeps, and AL fields are never
// legitimately null.
function canonicalizeKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalizeKeys);
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    const head = ["id", "title"].filter((k) => k in obj);
    const rest = Object.keys(obj)
      .filter((k) => !head.includes(k))
      .sort();
    const out: Record<string, unknown> = {};
    for (const k of [...head, ...rest]) {
      if (obj[k] === null || obj[k] === undefined) continue;
      out[k] = canonicalizeKeys(obj[k]);
    }
    return out;
  }
  return value;
}

export function serializeCatalog(
  manga: (MangaCatalogEntry | CatalogTombstone)[],
  updatedAt: number,
  anime: AnimeCatalogEntry[] = [],
): string {
  const doc = {
    version: 2,
    updatedAt,
    manga: manga.map(canonicalizeKeys),
    anime: anime.map(canonicalizeKeys),
  };
  return JSON.stringify(doc, null, 2);
}

const stampOf = (row: Row) => Math.max(row.updatedAt ?? 0, row.deletedAt ?? 0);

// Keys sorted at every level, nulls dropped as the file drops them: the same
// text on every device and app.
const canonical = (value: unknown) =>
  JSON.stringify(value, (_, v) =>
    v === null
      ? undefined
      : v && typeof v === "object" && !Array.isArray(v)
        ? Object.keys(v)
            .sort()
            .reduce<Record<string, unknown>>((out, k) => {
              out[k] = v[k];
              return out;
            }, {})
        : v,
  ) ?? "";

/**
 * Whether row `a` beats `b`: the newer change (a removal included), then a
 * value over a removal, then the greater text. Every app sharing the gist
 * settles a tie the same way, whichever side is local.
 */
export function beats(a: Row, b: Row): boolean {
  if (stampOf(a) !== stampOf(b)) return stampOf(a) > stampOf(b);
  if ((a.deletedAt != null) !== (b.deletedAt != null))
    return b.deletedAt != null;
  return (
    canonical({ ...a, updatedAt: a.updatedAt ?? 0 }) >
    canonical({ ...b, updatedAt: b.updatedAt ?? 0 })
  );
}

// Union by id, settled by `beats`; tombstones older than PURGE_AFTER_MS go.
// Entries are NOT copies: spread before mutating.
export function mergeCatalog<T extends Row>(
  local: T[],
  remote: T[],
  now = Date.now(),
): T[] {
  const byId = new Map<number, T>();
  for (const e of remote) byId.set(e.id, e);
  for (const e of local) {
    const r = byId.get(e.id);
    if (!r || beats(e, r)) byId.set(e.id, e);
  }
  return Array.from(byId.values())
    .filter((e) => !isTombstone(e) || e.deletedAt > now - PURGE_AFTER_MS)
    .sort((a, b) => a.id - b.id);
}

/**
 * `rows` over `remote` whole, stamped `now` so they win on every app: each
 * remote entry they lack becomes a tombstone, and remote tombstones stay.
 */
export function replaceCatalog(
  rows: MangaCatalogEntry[],
  remote: (MangaCatalogEntry | CatalogTombstone)[],
  now: number,
): (MangaCatalogEntry | CatalogTombstone)[] {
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

// Canonicalizes both sides so a $storage-rehydrated local (undefined → null)
// matches a parsed remote. Linking flags drift whenever both sides are
// non-empty; this keeps re-linking a clean gist from pausing sync forever.
export function catalogsEqual<T extends Row>(a: T[], b: T[]): boolean {
  if (a.length !== b.length) return false;
  const norm = (list: T[]) =>
    JSON.stringify([...list].sort((x, y) => x.id - y.id).map(canonicalizeKeys));
  return norm(a) === norm(b);
}

// True when merging local into remote changes nothing: taking remote then
// loses no local entry or edit, so a reload can adopt it without asking.
export function remoteCoversLocal<T extends Row>(
  local: T[],
  remote: T[],
): boolean {
  // Keeps every tombstone: a purge would make the two differ.
  return catalogsEqual(
    mergeCatalog(local, remote, Number.NEGATIVE_INFINITY),
    remote,
  );
}

export function diffCatalog(
  local: MangaCatalogEntry[],
  remote: MangaCatalogEntry[],
): { localOnly: number; remoteOnly: number; conflicts: number } {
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
