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

function parseNamespace<T extends { id: number; title?: unknown }>(
  list: unknown[],
  log: Console,
): T[] {
  const byId = new Map<number, T>();
  for (const item of list) {
    const entry = item as Partial<T>;
    if (!entry || typeof entry !== "object") continue;
    const id = Number(entry.id);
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
  manga: MangaCatalogEntry[],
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

// Last-write-wins by `updatedAt`, tie → local. Entries are NOT copies: spread
// before mutating.
export function mergeCatalog(
  local: MangaCatalogEntry[],
  remote: MangaCatalogEntry[],
): MangaCatalogEntry[] {
  const byId = new Map<number, MangaCatalogEntry>();
  for (const e of remote) byId.set(e.id, e);
  for (const e of local) {
    const r = byId.get(e.id);
    if (!r || (e.updatedAt ?? 0) >= (r.updatedAt ?? 0)) byId.set(e.id, e);
  }
  return Array.from(byId.values()).sort((a, b) => a.id - b.id);
}

// Canonicalizes both sides so a $storage-rehydrated local (undefined → null)
// matches a parsed remote. Linking flags drift whenever both sides are
// non-empty; this keeps re-linking a clean gist from pausing sync forever.
export function catalogsEqual(
  a: MangaCatalogEntry[],
  b: MangaCatalogEntry[],
): boolean {
  if (a.length !== b.length) return false;
  const norm = (list: MangaCatalogEntry[]) =>
    JSON.stringify([...list].sort((x, y) => x.id - y.id).map(canonicalizeKeys));
  return norm(a) === norm(b);
}

// True when merging local into remote changes nothing: taking remote then
// loses no local entry or edit, so a reload can adopt it without asking.
export function remoteCoversLocal(
  local: MangaCatalogEntry[],
  remote: MangaCatalogEntry[],
): boolean {
  return catalogsEqual(mergeCatalog(local, remote), remote);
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
