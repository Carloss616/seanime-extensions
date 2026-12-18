import { describe, expect, test } from "bun:test";
import {
  type CatalogTombstone,
  catalogsEqual,
  coerceTitle,
  diffCatalog,
  mergeCatalog,
  PURGE_AFTER_MS,
  parseCatalog,
  parseTombstones,
  remoteCoversLocal,
  replaceCatalog,
  resolveUserPreferred,
  serializeCatalog,
} from "./catalog.ts";

const log = {
  log() {},
  info() {},
  warn() {},
  error() {},
  debug() {},
} as unknown as Console;

describe("parseCatalog", () => {
  test("reads manga + anime arrays; coerces string title to object", () => {
    const out = parseCatalog(
      {
        version: 2,
        manga: [{ id: 1, title: "A" }],
        anime: [{ id: 9, title: "B" }],
      },
      log,
    );
    expect(out.manga).toHaveLength(1);
    expect(out.manga[0].id).toBe(1);
    expect(out.manga[0].title).toEqual({ userPreferred: "A", english: "A" });
    expect(out.anime).toHaveLength(1);
    expect(out.anime[0].id).toBe(9);
  });

  test("bare array → manga, empty anime", () => {
    const out = parseCatalog([{ id: 5, title: "B" }], log);
    expect(out.manga.map((e) => e.id)).toEqual([5]);
    expect(out.anime).toEqual([]);
  });

  test("JSON string input; bad JSON → empty doc", () => {
    const ok = parseCatalog(
      '{"version":2,"manga":[{"id":1,"title":"A"}]}',
      log,
    );
    expect(ok.manga.map((e) => e.id)).toEqual([1]);
    const bad = parseCatalog("not json", log);
    expect(bad).toEqual({ manga: [], anime: [] });
  });

  test("skips invalid ids", () => {
    const out = parseCatalog(
      [
        { id: 0, title: "zero" },
        { id: -1, title: "neg" },
        { title: "noid" },
        { id: 2, title: "ok" },
      ],
      log,
    );
    expect(out.manga.map((e) => e.id)).toEqual([2]);
  });

  test("skips entries with no resolvable title", () => {
    const out = parseCatalog(
      [{ id: 1 }, { id: 2, title: "" }, { id: 3, title: { english: "x" } }],
      log,
    );
    expect(out.manga.map((e) => e.id)).toEqual([3]);
  });

  test("dedupes by id, last wins", () => {
    const out = parseCatalog(
      [
        { id: 1, title: "first" },
        { id: 1, title: "second" },
      ],
      log,
    );
    expect(out.manga).toHaveLength(1);
    expect(out.manga[0].title).toEqual({
      userPreferred: "second",
      english: "second",
    });
  });

  test("coerces a numeric-string id", () => {
    const out = parseCatalog([{ id: "5", title: "S" }], log);
    expect(out.manga[0].id).toBe(5);
  });

  test("preserves per-record updatedAt", () => {
    const out = parseCatalog([{ id: 1, title: "A", updatedAt: 123 }], log);
    expect(out.manga[0].updatedAt).toBe(123);
  });

  test("survives null / non-object items", () => {
    const out = parseCatalog([null, 5, "x", { id: 1, title: "ok" }], log);
    expect(out.manga.map((e) => e.id)).toEqual([1]);
  });

  test("garbage parsed input → empty doc", () => {
    expect(parseCatalog(null, log)).toEqual({ manga: [], anime: [] });
    expect(parseCatalog(42, log)).toEqual({ manga: [], anime: [] });
    expect(parseCatalog({}, log)).toEqual({ manga: [], anime: [] });
  });
});

describe("coerceTitle", () => {
  test("string → { userPreferred, english }", () => {
    expect(coerceTitle("  Hi  ")).toEqual({
      userPreferred: "Hi",
      english: "Hi",
    });
  });
  test("object fills userPreferred from priority chain", () => {
    expect(coerceTitle({ english: "E", romaji: "R" })).toEqual({
      english: "E",
      romaji: "R",
      userPreferred: "E",
    });
  });
  test("non-title → empty object", () => {
    expect(coerceTitle(null)).toEqual({});
    expect(coerceTitle(42)).toEqual({});
  });
});

describe("resolveUserPreferred", () => {
  test("string title trims, blank → undefined", () => {
    expect(resolveUserPreferred("  Hello  ")).toBe("Hello");
    expect(resolveUserPreferred("   ")).toBeUndefined();
  });
  test("object prefers userPreferred → english → romaji → native", () => {
    expect(resolveUserPreferred({ userPreferred: "U", english: "E" })).toBe(
      "U",
    );
    expect(resolveUserPreferred({ english: "E", romaji: "R" })).toBe("E");
    expect(resolveUserPreferred({ native: "N" })).toBe("N");
    expect(resolveUserPreferred({})).toBeUndefined();
  });
  test("non-string/non-object → undefined", () => {
    expect(resolveUserPreferred(null)).toBeUndefined();
    expect(resolveUserPreferred(42)).toBeUndefined();
  });
});

describe("serializeCatalog", () => {
  test("v2 envelope; anime always present ([] when empty)", () => {
    const json = serializeCatalog(
      [{ id: 1, title: { userPreferred: "a" } }],
      1234,
    );
    expect(JSON.parse(json)).toEqual({
      version: 2,
      updatedAt: 1234,
      manga: [{ id: 1, title: { userPreferred: "a" } }],
      anime: [],
    });
  });
  test("includes anime when present", () => {
    const json = serializeCatalog([], 1, [
      { id: 9, title: { userPreferred: "x" } },
    ]);
    expect(JSON.parse(json).anime).toEqual([
      { id: 9, title: { userPreferred: "x" } },
    ]);
  });

  test("drops null/undefined fields (e.g. blanks round-tripped through $storage as null)", () => {
    const json = serializeCatalog(
      [
        {
          id: 1,
          title: { userPreferred: "a", english: "a", romaji: undefined },
          bannerImage: null,
          coverImage: null,
          chapters: null,
          startDate: null,
          siteUrl: "u",
        } as unknown as MangaCatalogEntry,
      ],
      0,
    );
    expect(JSON.parse(json).manga[0]).toEqual({
      id: 1,
      title: { userPreferred: "a", english: "a" },
      siteUrl: "u",
    });
  });

  test("entry keys: id + title first, rest alphabetical; byte-stable across input order", () => {
    const a = serializeCatalog(
      [
        {
          status: "RELEASING",
          siteUrl: "u",
          countryOfOrigin: "JP",
          id: 1,
          title: { userPreferred: "a" },
        } as MangaCatalogEntry,
      ],
      0,
    );
    expect(Object.keys(JSON.parse(a).manga[0])).toEqual([
      "id",
      "title",
      "countryOfOrigin",
      "siteUrl",
      "status",
    ]);
    // Same data, different input key order → byte-identical output.
    const b = serializeCatalog(
      [
        {
          id: 1,
          countryOfOrigin: "JP",
          title: { userPreferred: "a" },
          status: "RELEASING",
          siteUrl: "u",
        } as MangaCatalogEntry,
      ],
      0,
    );
    expect(b).toBe(a);
  });
});

describe("mergeCatalog (per-entry last-write-wins)", () => {
  test("disjoint ids: both survive, sorted", () => {
    const out = mergeCatalog(
      [{ id: 2, title: { userPreferred: "l" }, updatedAt: 1 }],
      [{ id: 1, title: { userPreferred: "r" }, updatedAt: 1 }],
    );
    expect(out.map((e) => e.id)).toEqual([1, 2]);
  });
  test("same id: newer updatedAt wins", () => {
    const out = mergeCatalog(
      [{ id: 1, title: { userPreferred: "local-old" }, updatedAt: 10 }],
      [{ id: 1, title: { userPreferred: "remote-new" }, updatedAt: 20 }],
    );
    expect(out[0].title?.userPreferred).toBe("remote-new");
  });
  test("same id: local newer wins", () => {
    const out = mergeCatalog(
      [{ id: 1, title: { userPreferred: "local-new" }, updatedAt: 30 }],
      [{ id: 1, title: { userPreferred: "remote-old" }, updatedAt: 10 }],
    );
    expect(out[0].title?.userPreferred).toBe("local-new");
  });
  test("missing updatedAt treated as 0; a tie goes the same from either side", () => {
    const a = { id: 1, title: { userPreferred: "local" } };
    const b = { id: 1, title: { userPreferred: "remote" } };
    expect(mergeCatalog([a], [b])[0].title?.userPreferred).toBe("remote");
    expect(mergeCatalog([b], [a])[0].title?.userPreferred).toBe("remote");
  });
  test("both empty → empty", () => {
    expect(mergeCatalog([], [])).toEqual([]);
  });
});

describe("remoteCoversLocal", () => {
  const e = (id: number, updatedAt = 1) => ({
    id,
    title: { userPreferred: `t${id}` },
    updatedAt,
  });
  test("remote ahead (added or newer entries) → covers", () => {
    expect(remoteCoversLocal([e(1)], [e(1, 5), e(2)])).toBe(true);
  });
  test("an entry remote removed → doesn't cover (never re-added silently)", () => {
    expect(remoteCoversLocal([e(1), e(2)], [e(2)])).toBe(false);
  });
  test("a newer local edit → doesn't cover", () => {
    expect(remoteCoversLocal([e(1, 9)], [e(1, 5)])).toBe(false);
  });
});

describe("diffCatalog", () => {
  test("counts localOnly / remoteOnly / conflicts", () => {
    const out = diffCatalog(
      [
        { id: 1, title: {} },
        { id: 2, title: {} },
      ],
      [
        { id: 2, title: {} },
        { id: 3, title: {} },
      ],
    );
    expect(out).toEqual({ localOnly: 1, remoteOnly: 1, conflicts: 1 });
  });
  test("empty / empty → all zero", () => {
    expect(diffCatalog([], [])).toEqual({
      localOnly: 0,
      remoteOnly: 0,
      conflicts: 0,
    });
  });
});

describe("catalogsEqual", () => {
  test("same entries, different array order → equal", () => {
    const a = [
      { id: 2, title: { userPreferred: "B" }, updatedAt: 9 },
      { id: 1, title: { userPreferred: "A" }, updatedAt: 9 },
    ];
    const b = [
      { id: 1, title: { userPreferred: "A" }, updatedAt: 9 },
      { id: 2, title: { userPreferred: "B" }, updatedAt: 9 },
    ];
    expect(catalogsEqual(a, b)).toBe(true);
  });

  test("null fields (storage round-trip) match dropped fields", () => {
    const local = [{ id: 1, title: { userPreferred: "A" }, coverImage: null }];
    const remote = [{ id: 1, title: { userPreferred: "A" } }];
    expect(catalogsEqual(local as never, remote)).toBe(true);
  });

  test("differing length / field value → not equal", () => {
    const a = [{ id: 1, title: { userPreferred: "A" } }];
    expect(catalogsEqual(a, [])).toBe(false);
    expect(catalogsEqual(a, [{ id: 1, title: { userPreferred: "Z" } }])).toBe(
      false,
    );
  });
});

describe("tombstones", () => {
  const NOW = 10 ** 12;
  const row = (id: number, updatedAt: number): MangaCatalogEntry => ({
    id,
    title: { userPreferred: `Example ${id}` },
    updatedAt,
  });
  const gone = (id: number, at: number): CatalogTombstone => ({
    id,
    updatedAt: at,
    deletedAt: at,
  });
  type Row = MangaCatalogEntry | CatalogTombstone;

  test("lists and searches skip them; a later one hides an earlier row", () => {
    const raw = { manga: [row(1, 1), row(2, 1), gone(2, 5), gone(3, 5)] };
    expect(parseCatalog(raw, log).manga.map((e) => e.id)).toEqual([1]);
    expect(parseTombstones(raw).map((e) => e.id)).toEqual([2, 3]);
    expect(parseTombstones({ manga: [gone(4, 5), row(4, 6)] })).toEqual([]);
  });

  test("merge like synced records: newer wins, a tie keeps the entry", () => {
    const merge = (l: Row[], r: Row[]) => mergeCatalog<Row>(l, r, 10);
    expect(merge([row(1, 5)], [gone(1, 6)])).toEqual([gone(1, 6)]);
    expect(merge([gone(1, 6)], [row(1, 7)])).toEqual([row(1, 7)]);
    expect(merge([gone(1, 6)], [row(1, 6)])).toEqual([row(1, 6)]);
    expect(merge([row(1, 6)], [gone(1, 6)])).toEqual([row(1, 6)]);
  });

  test("drops one older than 90 days", () => {
    const day = 24 * 60 * 60 * 1000;
    const kept = gone(1, NOW - 89 * day);
    const old = gone(2, NOW - 91 * day);
    expect(mergeCatalog<Row>([kept], [old], NOW)).toEqual([kept]);
    expect(PURGE_AFTER_MS).toBe(90 * day);
  });

  test("write as id, deletedAt, updatedAt", () => {
    const text = serializeCatalog([row(1, 1), gone(2, 5)], 9);
    expect(JSON.parse(text).manga[1]).toEqual({
      id: 2,
      deletedAt: 5,
      updatedAt: 5,
    });
    expect(parseTombstones(text)).toEqual([gone(2, 5)]);
  });

  test("a replace wins over every app, removing what it lacks", () => {
    const out = replaceCatalog(
      [row(1, 1)],
      [row(1, 9), row(2, 9), gone(3, 4)],
      20,
    );
    expect(out).toEqual([{ ...row(1, 20) }, gone(2, 20), gone(3, 4)]);
  });

  test("a tie ignores nulls, which the file never holds", () => {
    const a = { id: 1, title: { userPreferred: "Z" }, status: null };
    const b = { id: 1, title: { userPreferred: "Y" } };
    const merged = (l: object, r: object) =>
      mergeCatalog([l as MangaCatalogEntry], [r as MangaCatalogEntry], 1)[0];
    expect(merged(a, b).title?.userPreferred).toBe("Z");
    expect(merged(b, a).title?.userPreferred).toBe("Z");
  });
});
