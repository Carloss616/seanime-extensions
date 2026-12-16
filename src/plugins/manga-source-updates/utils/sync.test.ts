import { describe, expect, test } from "bun:test";
import { encodeMediaId } from "../../../_utils/custom-source-id";
import { GistClient } from "../../../_utils/gist/client";
import {
  SYNC_FILE_DIGEST,
  SYNC_FILE_EXCLUSIONS,
  SYNC_FILE_MATCHES,
  SYNC_FILE_PINS,
  SYNC_FILE_PROBES,
} from "./constants";
import type { SourceMap } from "./sources";
import {
  ALL_SYNC_FILES,
  effTs,
  emptyLocalMaps,
  ensureGist,
  filesToWireMaps,
  keepLocalEdits,
  type LocalMaps,
  localizeWireMaps,
  localOnlyPairs,
  mergeLocalBack,
  mergeMaps,
  omitCells,
  purgeTombstones,
  reinjectCells,
  stripLocalOnly,
  syncMsu,
  toWireMaps,
  type WireMaps,
  wireMapsToFiles,
} from "./sync";
import type { ProviderProbe } from "./types";

const log = console;

describe("effTs", () => {
  test("is max(updatedAt, deletedAt)", () => {
    expect(effTs({ updatedAt: 5 })).toBe(5);
    expect(effTs({ updatedAt: 5, deletedAt: 9 })).toBe(9);
    expect(effTs({ updatedAt: 9, deletedAt: 5 })).toBe(9);
    expect(effTs({} as { updatedAt: number })).toBe(0);
  });
});

describe("mergeMaps", () => {
  test("per-record LWW: newer updatedAt wins (2-level)", () => {
    const local: WireMaps = {
      ...emptyLocalMaps(),
      exclusions: { "1": { p: { reason: "outdated", updatedAt: 10 } } },
    };
    const remote: WireMaps = {
      ...emptyLocalMaps(),
      exclusions: { "1": { p: { reason: "other", updatedAt: 20 } } },
    };
    expect(mergeMaps(local, remote).exclusions["1"].p.reason).toBe("other");
  });

  test("tombstone newer than an edit wins", () => {
    const local: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 30 } } },
    };
    const remote: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 10, deletedAt: 40 } } },
    };
    expect(mergeMaps(local, remote).pins["1"].p.deletedAt).toBe(40);
  });

  test("edit newer than a tombstone resurrects", () => {
    const local: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 50 } } },
    };
    const remote: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 10, deletedAt: 40 } } },
    };
    expect(mergeMaps(local, remote).pins["1"].p.deletedAt).toBeUndefined();
  });

  test("one-level digest merges by effTs", () => {
    const local: WireMaps = {
      ...emptyLocalMaps(),
      digest: {
        "1": {
          title: "L",
          latest: 1,
          read: 0,
          sources: 1,
          kind: "new",
          updatedAt: 5,
        },
      },
    };
    const remote: WireMaps = {
      ...emptyLocalMaps(),
      digest: {
        "1": {
          title: "R",
          latest: 2,
          read: 0,
          sources: 1,
          kind: "new",
          updatedAt: 9,
        },
      },
    };
    expect(mergeMaps(local, remote).digest["1"].title).toBe("R");
  });

  test("tie on effTs → remote wins (converges instead of ping-ponging)", () => {
    const local: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 10 } } },
    };
    const remote: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 5, deletedAt: 10 } } }, // effTs also 10
    };
    // Remote wins the tie → local adopts it, so the next push is byte-equal.
    expect(mergeMaps(local, remote).pins["1"].p.deletedAt).toBe(10);
  });

  test("union of keys from both sides", () => {
    const local: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { a: { updatedAt: 1 } } },
    };
    const remote: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "2": { b: { updatedAt: 1 } } },
    };
    expect(Object.keys(mergeMaps(local, remote).pins).sort()).toEqual([
      "1",
      "2",
    ]);
  });
});

describe("per-file serialize / parse", () => {
  test("wireMapsToFiles produces one canonical file per map, digest first", () => {
    const files = wireMapsToFiles(emptyLocalMaps());
    expect(Object.keys(files)).toEqual([
      SYNC_FILE_DIGEST,
      SYNC_FILE_EXCLUSIONS,
      SYNC_FILE_PINS,
      SYNC_FILE_PROBES,
      SYNC_FILE_MATCHES,
    ]);
    expect(files[SYNC_FILE_DIGEST]).toBe("{}");
  });

  test("ALL_SYNC_FILES lists digest first", () => {
    expect(ALL_SYNC_FILES[0]).toBe(SYNC_FILE_DIGEST);
    expect(ALL_SYNC_FILES).toHaveLength(5);
  });

  test("serialization is stable regardless of key insertion order", () => {
    const a: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "2": { b: { updatedAt: 1 } }, "1": { a: { updatedAt: 1 } } },
    };
    const b: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { a: { updatedAt: 1 } }, "2": { b: { updatedAt: 1 } } },
    };
    expect(wireMapsToFiles(a)[SYNC_FILE_PINS]).toBe(
      wireMapsToFiles(b)[SYNC_FILE_PINS],
    );
  });

  test("digest file carries ONLY invariant fields (derived counts never hit the wire)", () => {
    const maps: WireMaps = {
      ...emptyLocalMaps(),
      digest: {
        "1": {
          title: "T",
          cover: "c.png",
          latest: 120,
          read: 100,
          sources: 5,
          newSources: 2,
          kind: "new",
          updatedAt: 3,
        },
      },
    };
    const parsed = JSON.parse(wireMapsToFiles(maps)[SYNC_FILE_DIGEST]);
    expect(Object.keys(parsed["1"]).sort()).toEqual([
      "cover",
      "title",
      "updatedAt",
    ]);
    // Different provider sets and progress must serialize the same bytes.
    const other: WireMaps = {
      ...emptyLocalMaps(),
      digest: {
        "1": {
          ...maps.digest["1"],
          latest: 80,
          read: 42,
          sources: 3,
          kind: "up-to-date",
        },
      },
    };
    expect(wireMapsToFiles(maps)[SYNC_FILE_DIGEST]).toBe(
      wireMapsToFiles(other)[SYNC_FILE_DIGEST],
    );
  });

  test("empty inner map drops out (so it doesn't look changed vs. an absent key)", () => {
    const withEmpty: WireMaps = { ...emptyLocalMaps(), pins: { "5": {} } };
    expect(wireMapsToFiles(withEmpty)[SYNC_FILE_PINS]).toBe("{}");
  });

  test("files round-trip back to maps (updatedAt preserved)", () => {
    const maps: WireMaps = {
      ...emptyLocalMaps(),
      digest: {
        "1": {
          title: "T",
          latest: 0,
          read: 0,
          sources: 0,
          kind: "new",
          updatedAt: 3,
        },
      },
      probes: {
        "9": {
          p: {
            provider: "x",
            providerName: "X",
            latest: 1,
            count: 1,
            matched: true,
            errored: false,
            updatedAt: 7,
          },
        },
      },
    };
    const back = filesToWireMaps(wireMapsToFiles(maps));
    expect(back.digest["1"].updatedAt).toBe(3);
    expect(back.probes["9"].p.updatedAt).toBe(7);
  });

  test("filesToWireMaps tolerates empty / malformed files", () => {
    expect(filesToWireMaps({})).toEqual(emptyLocalMaps());
    expect(filesToWireMaps({ [SYNC_FILE_DIGEST]: "not json" })).toEqual(
      emptyLocalMaps(),
    );
  });

  test("filesToWireMaps drops a non-numeric deletedAt (untrusted content)", () => {
    const raw = JSON.stringify({
      "1": { p: { updatedAt: 5, deletedAt: "oops" } },
    });
    const back = filesToWireMaps({ [SYNC_FILE_PINS]: raw });
    expect(back.pins["1"].p.deletedAt).toBeUndefined();
    expect(effTs(back.pins["1"].p)).toBe(5);
  });
});

describe("toWireMaps / localizeWireMaps / mergeLocalBack", () => {
  const csMediaId = encodeMediaId(7, 42);
  const sources: SourceMap = {
    [String(csMediaId)]: {
      manifestId: "mangaupdates",
      localId: 42,
      extId: 7,
      updatedAt: 1,
    },
  };

  test("toWireMaps translates keys and drops untranslatable custom-source ids", () => {
    const local: LocalMaps = {
      ...emptyLocalMaps(),
      pins: {
        "12345": { p: { updatedAt: 1 } }, // native
        [String(csMediaId)]: { p: { updatedAt: 1 } }, // translatable
        [String(encodeMediaId(7, 99))]: { p: { updatedAt: 1 } }, // no ref
      },
    };
    const { maps, dropped } = toWireMaps(local, sources);
    expect(Object.keys(maps.pins).sort()).toEqual([
      "12345",
      "cs:mangaupdates:42",
    ]);
    expect(dropped).toEqual([encodeMediaId(7, 99)]);
  });

  test("toWireMaps drops a local-catalog id the catalog no longer has", () => {
    const stale = encodeMediaId(8, 3);
    const refs: SourceMap = {
      [String(stale)]: {
        manifestId: "local-catalog",
        localId: 3,
        extId: 8,
        updatedAt: 1,
      },
    };
    const local: LocalMaps = {
      ...emptyLocalMaps(),
      digest: { [String(stale)]: { updatedAt: 1 } as never },
    };
    const { maps, dropped } = toWireMaps(local, refs, () => false);
    expect(maps.digest).toEqual({});
    expect(dropped).toEqual([stale]);
  });

  test("localizeWireMaps maps wire keys back to this instance's mediaIds", () => {
    const maps: WireMaps = {
      ...emptyLocalMaps(),
      pins: {
        "12345": { p: { updatedAt: 1 } },
        "cs:mangaupdates:42": { p: { updatedAt: 1 } },
      },
    };
    const { maps: out, unresolved } = localizeWireMaps(maps, (m) =>
      m === "mangaupdates" ? 9 : null,
    );
    expect(Object.keys(out.pins).sort()).toEqual([
      "12345",
      String(encodeMediaId(9, 42)),
    ]);
    expect(unresolved).toEqual([]);
  });

  test("localizeWireMaps passes the key's localId to the resolver as a seed", () => {
    const seeds: number[] = [];
    const maps: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "cs:mangaupdates:42": { p: { updatedAt: 1 } } },
    };
    localizeWireMaps(maps, (_m, seedLocalId) => {
      seeds.push(seedLocalId);
      return 9;
    });
    expect(seeds).toEqual([42]);
  });

  test("localizeWireMaps collects unresolvable manifests", () => {
    const maps: WireMaps = {
      ...emptyLocalMaps(),
      pins: { "cs:other:1": { p: { updatedAt: 1 } } },
    };
    const { maps: out, unresolved } = localizeWireMaps(maps, () => null);
    expect(out.pins).toEqual({});
    expect(unresolved).toEqual(["cs:other:1"]);
  });

  test("mergeLocalBack keeps untranslatable local keys, localized wins collisions", () => {
    const existing: LocalMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 1 } }, "2": { p: { updatedAt: 5 } } },
    };
    const localized: LocalMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { p: { updatedAt: 9 } } },
    };
    const out = mergeLocalBack(existing, localized);
    expect(out.pins["1"].p.updatedAt).toBe(9);
    expect(out.pins["2"].p.updatedAt).toBe(5);
  });
});

// Scripted GistClient: routes by "METHOD path" and returns/records per call.
function scriptedClient(scripts: Record<string, () => unknown>) {
  const calls: { url: string; method: string; body?: string }[] = [];
  const fn = (async (url: string, init: FetchOptions) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    const key = `${init?.method ?? "GET"} ${url.split("?")[0]}`;
    const payload = (scripts[key] ?? (() => ({})))();
    return {
      ok: true,
      status: 200,
      json: () => payload,
      text: () => JSON.stringify(payload),
    } as FetchResponse;
  }) as unknown as typeof fetch;
  return { client: new GistClient("tok", fn), calls };
}

function gistFilesResponse(files: Record<string, string>) {
  const out: Record<string, { content: string }> = {};
  for (const [name, content] of Object.entries(files)) out[name] = { content };
  return { files: out };
}

describe("ensureGist", () => {
  test("returns the stored id without any network call", async () => {
    const { client, calls } = scriptedClient({});
    let stored: string | undefined = "existing";
    const id = await ensureGist({
      client,
      getGistId: () => stored,
      setGistId: (v) => (stored = v),
    });
    expect(id).toBe("existing");
    expect(calls.length).toBe(0);
  });

  test("discovers by the head filename when no id is stored", async () => {
    const { client } = scriptedClient({
      "GET https://api.github.com/gists": () => [
        { id: "found", files: { [SYNC_FILE_DIGEST]: {} } },
      ],
    });
    let stored: string | undefined;
    const id = await ensureGist({
      client,
      getGistId: () => stored,
      setGistId: (v) => (stored = v),
    });
    expect(id).toBe("found");
    expect(stored).toBe("found");
  });

  test("creates a gist (head file only) when none exists", async () => {
    const { client, calls } = scriptedClient({
      "GET https://api.github.com/gists": () => [],
      "POST https://api.github.com/gists": () => ({
        id: "new",
        owner: { login: "me" },
      }),
    });
    let stored: string | undefined;
    const id = await ensureGist({
      client,
      getGistId: () => stored,
      setGistId: (v) => (stored = v),
    });
    expect(id).toBe("new");
    expect(stored).toBe("new");
    const post = calls.find((c) => c.method === "POST");
    const body = JSON.parse(post?.body ?? "{}");
    expect(Object.keys(body.files)).toEqual([SYNC_FILE_DIGEST]);
  });
});

describe("syncMsu round-trip (multi-file)", () => {
  test("merges remote into local, PATCHes only changed files, returns write-back", async () => {
    const remotePins = JSON.stringify({ "222": { p: { updatedAt: 100 } } });
    const { client, calls } = scriptedClient({
      "GET https://api.github.com/gists/gid": () =>
        gistFilesResponse({ [SYNC_FILE_PINS]: remotePins }),
      "PATCH https://api.github.com/gists/gid": () => ({}),
    });
    const local: LocalMaps = {
      ...emptyLocalMaps(),
      pins: { "111": { p: { updatedAt: 50 } } },
    };
    const res = await syncMsu({
      client,
      gistId: "gid",
      local,
      sources: {},
      extIdForManifest: () => null,
      log,
    });
    expect(res.pushed).toBe(true);
    expect(Object.keys(res.writeBack.pins).sort()).toEqual(["111", "222"]);
    const patch = calls.find((c) => c.method === "PATCH");
    expect(Object.keys(JSON.parse(patch?.body ?? "{}").files)).toEqual([
      SYNC_FILE_PINS,
    ]);
    expect(res.changedFiles).toEqual([SYNC_FILE_PINS]);
  });

  test("skips the PATCH when merged equals remote (no-op)", async () => {
    const pins = JSON.stringify({ "111": { p: { updatedAt: 50 } } });
    const { client, calls } = scriptedClient({
      "GET https://api.github.com/gists/gid": () =>
        gistFilesResponse({ [SYNC_FILE_PINS]: pins }),
      "PATCH https://api.github.com/gists/gid": () => ({}),
    });
    const res = await syncMsu({
      client,
      gistId: "gid",
      local: { ...emptyLocalMaps(), pins: { "111": { p: { updatedAt: 50 } } } },
      sources: {},
      extIdForManifest: () => null,
      log,
    });
    expect(res.pushed).toBe(false);
    expect(res.changedFiles).toEqual([]);
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
  });
});

describe("omitCells / reinjectCells", () => {
  const map = {
    "1": { asura: { latest: 100 }, comick: { latest: 5 } },
    "2": { mangadex: { latest: 9 } },
  };
  const pairs = new Set(["1\0asura"]);

  test("omitCells drops only the listed (mediaId, provider) cells", () => {
    expect(omitCells(map, pairs)).toEqual({
      "1": { comick: { latest: 5 } },
      "2": { mangadex: { latest: 9 } },
    });
  });

  test("omitCells with empty set returns the map untouched", () => {
    expect(omitCells(map, new Set())).toBe(map);
  });

  test("reinjectCells restores omitted cells from the source, overwriting", () => {
    const merged = {
      "1": { asura: { latest: 50 }, comick: { latest: 5 } }, // asura wrong
      "2": { mangadex: { latest: 9 } },
    };
    expect(reinjectCells(merged, map, pairs)["1"].asura).toEqual({
      latest: 100,
    });
  });

  test("reinjectCells skips a pair absent from the source", () => {
    const merged = { "2": { mangadex: { latest: 9 } } };
    expect(reinjectCells(merged, {}, pairs)).toEqual(merged);
  });
});

const pr = (o: Partial<ProviderProbe> = {}): ProviderProbe => ({
  provider: "a",
  providerName: "A",
  latest: 20,
  count: 20,
  matched: true,
  errored: false,
  updatedAt: 1,
  ...o,
});
const failed = { errored: true, matched: false, count: 0, latest: 0 };

describe("local-only cells", () => {
  const maps = {
    probes: { "1": { a: pr(failed), b: pr({ provider: "b" }) } },
    exclusions: {
      "1": {
        a: { reason: "error-found" as const, updatedAt: 1 },
        b: { reason: "error-found" as const, updatedAt: 1 },
        c: { reason: "error-found" as const, updatedAt: 1 },
        d: { reason: "outdated" as const, updatedAt: 1 },
      },
    },
    pins: {
      "1": { b: { updatedAt: 1 }, c: { updatedAt: 1, deletedAt: 2 } },
    },
  };

  test("errored probes and unpinned error-found exclusions stay local", () => {
    const lo = localOnlyPairs(maps);
    expect([...lo.probes]).toEqual(["1\0a"]);
    expect([...lo.exclusions].sort()).toEqual(["1\0a", "1\0c"]);
  });

  test("stripLocalOnly drops only those cells", () => {
    const out = stripLocalOnly({ ...emptyLocalMaps(), ...maps });
    expect(Object.keys(out.probes["1"])).toEqual(["b"]);
    expect(Object.keys(out.exclusions["1"]).sort()).toEqual(["b", "d"]);
  });

  test("syncMsu ignores another device's failures", async () => {
    const { client } = scriptedClient({
      "GET https://api.github.com/gists/gid": () =>
        gistFilesResponse({
          [SYNC_FILE_PROBES]: JSON.stringify({ "222": { a: pr(failed) } }),
          [SYNC_FILE_EXCLUSIONS]: JSON.stringify({
            "222": { a: { reason: "error-found", updatedAt: 1 } },
          }),
        }),
      "PATCH https://api.github.com/gists/gid": () => ({}),
    });
    const res = await syncMsu({
      client,
      gistId: "gid",
      local: emptyLocalMaps(),
      sources: {},
      extIdForManifest: () => null,
      log,
    });
    expect(res.writeBack.probes["222"]?.a).toBeUndefined();
    expect(res.writeBack.exclusions["222"]?.a).toBeUndefined();
    expect(res.changedFiles).toEqual([]);
  });
});

describe("purgeTombstones", () => {
  const D = 86_400_000;
  const now = 200 * D;
  const maxAge = 90 * D;

  test("drops tombstones older than maxAge at every level", () => {
    const maps: LocalMaps = {
      ...emptyLocalMaps(),
      digest: {
        "1": { title: "x", updatedAt: 0, deletedAt: now - 91 * D } as never,
      },
      pins: {
        "1": {
          old: { updatedAt: 0, deletedAt: now - 91 * D },
          recent: { updatedAt: 0, deletedAt: now - 89 * D },
          live: { updatedAt: 0 },
        },
      },
      matches: {
        "1": {
          a: {
            i1: { mappedId: "m", updatedAt: 0, deletedAt: now - 91 * D },
          },
        },
      } as never,
    };
    const out = purgeTombstones(maps, now, maxAge);
    expect(out.digest["1"]).toBeUndefined();
    expect(Object.keys(out.pins["1"]).sort()).toEqual(["live", "recent"]);
    expect(out.matches["1"].a).toEqual({});
  });

  test("syncMsu doesn't push just to purge an old remote tombstone", async () => {
    const { client } = scriptedClient({
      "GET https://api.github.com/gists/gid": () =>
        gistFilesResponse({
          [SYNC_FILE_EXCLUSIONS]: JSON.stringify({
            "222": {
              a: { reason: "other", updatedAt: 0, deletedAt: now - 91 * D },
            },
          }),
        }),
      "PATCH https://api.github.com/gists/gid": () => ({}),
    });
    const res = await syncMsu({
      client,
      gistId: "gid",
      local: emptyLocalMaps(),
      sources: {},
      extIdForManifest: () => null,
      log,
      now,
    });
    expect(res.changedFiles).toEqual([]);
    expect(res.writeBack.exclusions["222"]?.a).toBeUndefined();
  });
});

describe("mixed 1.8 / 1.9 instances", () => {
  test("a newer remote failure doesn't make 1.9 push its older good probe", async () => {
    const { client } = scriptedClient({
      "GET https://api.github.com/gists/gid": () =>
        gistFilesResponse({
          [SYNC_FILE_PROBES]: JSON.stringify({
            "222": { a: pr({ ...failed, updatedAt: 9 }) },
          }),
        }),
      "PATCH https://api.github.com/gists/gid": () => ({}),
    });
    const res = await syncMsu({
      client,
      gistId: "gid",
      local: { ...emptyLocalMaps(), probes: { "222": { a: pr() } } },
      sources: {},
      extIdForManifest: () => null,
      log,
    });
    expect(res.changedFiles).toEqual([]);
    expect(res.writeBack.probes["222"].a.errored).toBe(false);
  });
});

describe("keepLocalEdits", () => {
  test("a cell changed locally during the round-trip beats the write-back", () => {
    const before: LocalMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { a: { updatedAt: 1 } } },
      exclusions: { "1": { x: { reason: "other", updatedAt: 1 } } },
      digest: { "1": { title: "t", updatedAt: 1, lastScannedAt: 1 } as never },
    };
    const after: LocalMaps = {
      ...before,
      pins: { "1": { a: { updatedAt: 1 }, b: { updatedAt: 5 } } },
      exclusions: {
        "1": { x: { reason: "other", updatedAt: 5, deletedAt: 5 } },
      },
      digest: { "1": { title: "t", updatedAt: 1, lastScannedAt: 9 } as never },
    };
    const writeBack: LocalMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { a: { updatedAt: 1 } }, "2": { c: { updatedAt: 3 } } },
      exclusions: { "1": { x: { reason: "other", updatedAt: 1 } } },
      digest: { "1": { title: "t2", updatedAt: 2, lastScannedAt: 1 } as never },
    };
    const out = keepLocalEdits(writeBack, before, after);
    expect(Object.keys(out.pins["1"]).sort()).toEqual(["a", "b"]);
    expect(out.pins["2"].c.updatedAt).toBe(3);
    expect(out.exclusions["1"].x.deletedAt).toBe(5);
    expect(out.digest["1"].lastScannedAt).toBe(9);
  });

  test("an untouched cell takes the write-back", () => {
    const before: LocalMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { a: { updatedAt: 1 } } },
    };
    const writeBack: LocalMaps = {
      ...emptyLocalMaps(),
      pins: { "1": { a: { updatedAt: 7, deletedAt: 7 } } },
    };
    expect(
      keepLocalEdits(writeBack, before, before).pins["1"].a.deletedAt,
    ).toBe(7);
  });
});
