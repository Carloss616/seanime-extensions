// src/_utils/local-catalog/catalog.ts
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
  if (typeof e.deletedAt !== "number" || !Number.isFinite(e.deletedAt)) return;
  const updatedAt =
    typeof e.updatedAt === "number" && Number.isFinite(e.updatedAt)
      ? e.updatedAt
      : e.deletedAt;
  return { id, updatedAt, deletedAt: e.deletedAt };
};
function parseNamespace(list, log) {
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
    };
    byId.set(id, out);
  }
  return Array.from(byId.values());
}
function parseCatalog(raw, log) {
  let data = raw;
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
    const doc = data;
    return {
      manga: Array.isArray(doc.manga) ? parseNamespace(doc.manga, log) : [],
      anime: Array.isArray(doc.anime) ? parseNamespace(doc.anime, log) : [],
    };
  }
  return { manga: [], anime: [] };
}

// src/_utils/local-catalog/files.ts
var CATALOG_FILES = ["local-catalog.json", "seanime-local-catalog.json"];
var PROGRESS_FILES = [
  "local-catalog-progress.json",
  "seanime-local-progress.json",
];
function swapFileName(url) {
  for (const [a, b] of [CATALOG_FILES, PROGRESS_FILES]) {
    if (url.endsWith(`/${a}`)) return url.slice(0, -a.length) + b;
    if (url.endsWith(`/${b}`)) return url.slice(0, -b.length) + a;
  }
  return;
}

// src/_utils/logger.ts
function createLogger() {
  const prefix = `[${"local-catalog"}]`;
  return {
    log: (...args) => console.log(prefix, ...args),
    info: (...args) => console.info(prefix, ...args),
    warn: (...args) => console.warn(prefix, ...args),
    error: (...args) => console.error(prefix, ...args),
    debug: (...args) => console.debug(prefix, ...args),
  };
}

// src/custom-source/local-catalog/utils/lc-client.ts
var log = createLogger();
function normalizeEntry(entry) {
  const { updatedAt, ...al } = entry;
  return { ...al, type: al.type ?? "MANGA", title: coerceTitle(al.title) };
}
function matchesSearch(entry, q) {
  const t = coerceTitle(entry.title);
  const haystack = [
    t.english,
    t.romaji,
    t.native,
    t.userPreferred,
    ...(entry.synonyms || []),
  ]
    .filter((s) => typeof s === "string")
    .join(`
`)
    .toLowerCase();
  return haystack.includes(q);
}
function searchAndPaginate(entries, search, page, perPage) {
  const q = (search || "").trim().toLowerCase();
  const filtered = q ? entries.filter((e) => matchesSearch(e, q)) : entries;
  const safePage = page > 0 ? page : 1;
  const safePerPage = perPage > 0 ? perPage : filtered.length || 1;
  const start = (safePage - 1) * safePerPage;
  const slice = filtered.slice(start, start + safePerPage);
  return {
    media: slice.map(normalizeEntry),
    page: safePage,
    total: filtered.length,
    totalPages: Math.ceil(filtered.length / safePerPage),
  };
}

class LCClient {
  cache = null;
  cacheAt = 0;
  constructor(fetchFn, getPref) {
    this.fetchFn = fetchFn;
    this.getPref = getPref;
  }
  async loadCatalog() {
    const ttlMin = Number(this.getPref("cacheMinutes") ?? "10");
    const ttlMs = Number.isFinite(ttlMin) && ttlMin > 0 ? ttlMin * 60000 : 0;
    const now = Date.now();
    if (this.cache && ttlMs > 0 && now - this.cacheAt < ttlMs) {
      return this.cache;
    }
    try {
      const raw = await this.fetchRaw();
      const parsed = parseCatalog(raw, log).manga;
      this.cache = parsed;
      this.cacheAt = now;
      return parsed;
    } catch (e) {
      log.error("failed to load catalog", e);
      return this.cache ?? [];
    }
  }
  async fetchRaw() {
    const url = (this.getPref("catalogUrl") || "").trim();
    if (url) {
      let res = await this.fetchFn(url);
      const other = res.status === 404 ? swapFileName(url) : undefined;
      if (other) res = await this.fetchFn(other);
      if (!res.ok) {
        throw new Error(`catalog fetch failed: ${res.status}`);
      }
      return res.json();
    }
    const inline = (this.getPref("catalog") || "").trim();
    if (inline) {
      return JSON.parse(inline);
    }
    return { manga: [], anime: [] };
  }
}

// src/custom-source/local-catalog/code.ts
class Provider {
  client = new LCClient(fetch, $getUserPreference);
  getSettings() {
    return { supportsAnime: false, supportsManga: true };
  }
  async listManga(search, page, perPage) {
    const entries = await this.client.loadCatalog();
    return searchAndPaginate(entries, search, page, perPage);
  }
  async getManga(ids) {
    const entries = await this.client.loadCatalog();
    const wanted = new Set(ids || []);
    return entries.filter((e) => wanted.has(e.id)).map(normalizeEntry);
  }
  async getMangaDetails(id) {
    const entries = await this.client.loadCatalog();
    const entry = entries.find((e) => e.id === id);
    if (!entry) return null;
    return {
      id: entry.id,
      siteUrl: entry.siteUrl,
      genres:
        entry.genres && entry.genres.length > 0 ? entry.genres : undefined,
    };
  }
  async getAnime(_ids) {
    return [];
  }
  async getAnimeMetadata(_id) {
    return null;
  }
  async getAnimeWithRelations(_id) {
    const id = "local-catalog";
    throw new Error(`[${id}]: anime not supported`);
  }
  async getAnimeDetails(_id) {
    return null;
  }
  async listAnime(_search, _page, _perPage) {
    return { media: [], page: 1, totalPages: 0, total: 0 };
  }
}
