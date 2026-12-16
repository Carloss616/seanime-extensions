import type { GistClient } from "../../../_utils/gist/client";
import {
  PURGE_AFTER_MS,
  SYNC_FILE_DIGEST,
  SYNC_FILE_EXCLUSIONS,
  SYNC_FILE_MATCHES,
  SYNC_FILE_PINS,
  SYNC_FILE_PROBES,
} from "./constants";
import type { ManualMatch } from "./matches";
import type { SourceMap } from "./sources";
import { fromWireKey, toWireKey } from "./sync-keys";
import type {
  DigestWire,
  ExcludedRecord,
  PinRecord,
  ProviderProbe,
  StoredResult,
  TimestampMeta,
} from "./types";

// Field names match the K_* $storage keys and the gist file names. LocalMaps is
// keyed by this instance's mediaId, WireMaps by universal wire keys (see
// sync-keys.ts): same shape, distinct aliases to keep push/pull legible.
export interface LocalMaps {
  digest: Record<string, StoredResult>;
  exclusions: Record<string, Record<string, ExcludedRecord>>;
  pins: Record<string, Record<string, PinRecord>>;
  probes: Record<string, Record<string, ProviderProbe>>;
  // Per-instance leaves, never merged into one shared value (see matches.ts).
  matches: Record<string, Record<string, Record<string, ManualMatch>>>;
}
export type WireMaps = LocalMaps;

export type SyncSection = keyof LocalMaps;

export function emptyLocalMaps(): LocalMaps {
  return { digest: {}, exclusions: {}, pins: {}, probes: {}, matches: {} };
}

// One file per map so no single file grows huge. `level` = key depth.
export const SYNC_FILES: Array<{
  section: keyof LocalMaps;
  file: string;
  level: 1 | 2 | 3;
}> = [
  { section: "digest", file: SYNC_FILE_DIGEST, level: 1 },
  { section: "exclusions", file: SYNC_FILE_EXCLUSIONS, level: 2 },
  { section: "pins", file: SYNC_FILE_PINS, level: 2 },
  { section: "probes", file: SYNC_FILE_PROBES, level: 2 },
  { section: "matches", file: SYNC_FILE_MATCHES, level: 3 },
];
export const ALL_SYNC_FILES = SYNC_FILES.map((s) => s.file);

// Cells are keyed `${mediaId}\0${provider}` (neither contains \0). omitCells
// keeps instance-relative probes off the wire; reinjectCells restores them
// after the merge so write-back keeps this instance's own values.
export function omitCells<T>(
  map: Record<string, Record<string, T>>,
  pairs: Set<string>,
): Record<string, Record<string, T>> {
  if (pairs.size === 0) return map;
  const out: Record<string, Record<string, T>> = {};
  for (const [mid, inner] of Object.entries(map)) {
    const keep: Record<string, T> = {};
    for (const [pid, v] of Object.entries(inner)) {
      if (!pairs.has(`${mid}\0${pid}`)) keep[pid] = v;
    }
    out[mid] = keep;
  }
  return out;
}

export function reinjectCells<T>(
  target: Record<string, Record<string, T>>,
  source: Record<string, Record<string, T>>,
  pairs: Set<string>,
): Record<string, Record<string, T>> {
  if (pairs.size === 0) return target;
  const out: Record<string, Record<string, T>> = { ...target };
  for (const pair of pairs) {
    const sep = pair.indexOf("\0");
    const mid = pair.slice(0, sep);
    const pid = pair.slice(sep + 1);
    const val = source[mid]?.[pid];
    if (val === undefined) continue;
    out[mid] = { ...(out[mid] ?? {}), [pid]: val };
  }
  return out;
}

// A source can fail on one device and read fine on another (network, DNS), so
// a failure and the auto-exclusion it caused stay where they happened. A pin
// makes an error-found exclusion the user's choice, which travels.
export function localOnlyPairs(
  maps: Pick<LocalMaps, "probes" | "exclusions" | "pins">,
): { probes: Set<string>; exclusions: Set<string> } {
  const probes = new Set<string>();
  const exclusions = new Set<string>();
  for (const [mid, inner] of Object.entries(maps.probes)) {
    for (const [pid, p] of Object.entries(inner)) {
      if (p?.errored === true) probes.add(`${mid}\0${pid}`);
    }
  }
  for (const [mid, inner] of Object.entries(maps.exclusions)) {
    for (const [pid, rec] of Object.entries(inner)) {
      const pin = maps.pins[mid]?.[pid];
      const pinned = pin != null && pin.deletedAt == null;
      if (rec?.reason === "error-found" && !pinned)
        exclusions.add(`${mid}\0${pid}`);
    }
  }
  return { probes, exclusions };
}

export function stripLocalOnly(maps: WireMaps): WireMaps {
  const lo = localOnlyPairs(maps);
  return {
    ...maps,
    probes: omitCells(maps.probes, lo.probes),
    exclusions: omitCells(maps.exclusions, lo.exclusions),
  };
}

// Every device has applied a removal this old. Outer keys stay (possibly
// empty) so mergeLocalBack overwrites them instead of keeping the old inner.
export function purgeTombstones(
  maps: LocalMaps,
  now: number,
  maxAgeMs: number,
): LocalMaps {
  const old = (r: TimestampMeta | undefined) =>
    r?.deletedAt != null && now - r.deletedAt > maxAgeMs;
  const one = <T extends TimestampMeta>(m: Record<string, T>) => {
    const out: Record<string, T> = {};
    for (const [k, v] of Object.entries(m)) if (!old(v)) out[k] = v;
    return out;
  };
  const two = <T extends TimestampMeta>(
    m: Record<string, Record<string, T>>,
  ) => {
    const out: Record<string, Record<string, T>> = {};
    for (const [k, v] of Object.entries(m)) out[k] = one(v);
    return out;
  };
  const matches: LocalMaps["matches"] = {};
  for (const [k, v] of Object.entries(maps.matches)) matches[k] = two(v);
  return {
    digest: one(maps.digest),
    exclusions: two(maps.exclusions),
    pins: two(maps.pins),
    probes: two(maps.probes),
    matches,
  };
}

// The round-trip awaits the network, so a scan or a tap can write a cell
// meanwhile; writing the write-back over it would silently undo that edit.
export function keepLocalEdits(
  writeBack: LocalMaps,
  before: LocalMaps,
  after: LocalMaps,
): LocalMaps {
  const same = (a: unknown, b: unknown) =>
    JSON.stringify(a) === JSON.stringify(b);
  const level = (
    wb: Record<string, unknown>,
    b: Record<string, unknown>,
    a: Record<string, unknown>,
    depth: number,
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = { ...wb };
    for (const k of Object.keys(a)) {
      if (same(a[k], b[k])) continue;
      out[k] =
        depth > 1
          ? level(
              (wb[k] ?? {}) as Record<string, unknown>,
              (b[k] ?? {}) as Record<string, unknown>,
              a[k] as Record<string, unknown>,
              depth - 1,
            )
          : a[k];
    }
    return out;
  };
  const out = { ...writeBack } as Record<string, unknown>;
  for (const { section, level: depth } of SYNC_FILES) {
    out[section] = level(
      writeBack[section] as Record<string, unknown>,
      before[section] as Record<string, unknown>,
      after[section] as Record<string, unknown>,
      depth,
    );
  }
  return out as unknown as LocalMaps;
}

// A delete newer than an edit wins; an edit newer than a tombstone resurrects.
export function effTs(rec: TimestampMeta): number {
  return Math.max(rec.updatedAt ?? 0, rec.deletedAt ?? 0);
}

function pick<T extends TimestampMeta>(l: T | undefined, r: T | undefined): T {
  if (!l) return { ...(r as T) };
  if (!r) return { ...l };
  // Tie → remote wins, so ties converge: local adopts remote, serializes
  // byte-equal and stops pushing. Local-wins would ping-pong between instances.
  return effTs(l) > effTs(r) ? { ...l } : { ...r };
}

function mergeOneLevel<T extends TimestampMeta>(
  local: Record<string, T>,
  remote: Record<string, T>,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    out[k] = pick(local[k], remote[k]);
  }
  return out;
}

function mergeTwoLevel<T extends TimestampMeta>(
  local: Record<string, Record<string, T>>,
  remote: Record<string, Record<string, T>>,
): Record<string, Record<string, T>> {
  const out: Record<string, Record<string, T>> = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    out[k] = mergeOneLevel(local[k] ?? {}, remote[k] ?? {});
  }
  return out;
}

// Each instance writes only its own instanceId leaf, so per-leaf LWW never
// clobbers another instance's match.
function mergeThreeLevel<T extends TimestampMeta>(
  local: Record<string, Record<string, Record<string, T>>>,
  remote: Record<string, Record<string, Record<string, T>>>,
): Record<string, Record<string, Record<string, T>>> {
  const out: Record<string, Record<string, Record<string, T>>> = {};
  for (const k of new Set([...Object.keys(local), ...Object.keys(remote)])) {
    out[k] = mergeTwoLevel(local[k] ?? {}, remote[k] ?? {});
  }
  return out;
}

export function mergeMaps(local: WireMaps, remote: WireMaps): WireMaps {
  return {
    digest: mergeOneLevel(local.digest, remote.digest),
    exclusions: mergeTwoLevel(local.exclusions, remote.exclusions),
    pins: mergeTwoLevel(local.pins, remote.pins),
    probes: mergeTwoLevel(local.probes, remote.probes),
    matches: mergeThreeLevel(local.matches, remote.matches),
  };
}

function sortObj(o: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(o).sort()) {
    const v = o[k];
    // $storage round-trips undefined as null; don't leak those blanks.
    if (v === null || v === undefined) continue;
    out[k] =
      v && typeof v === "object" && !Array.isArray(v)
        ? sortObj(v as Record<string, unknown>)
        : v;
  }
  return out;
}

function sortMap(
  m: Record<string, Record<string, unknown>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(m).sort()) {
    const sorted = sortObj(m[k]);
    // An empty map must serialize like an absent key, or it reads as changed.
    if (Object.keys(sorted).length === 0) continue;
    out[k] = sorted;
  }
  return out;
}

function sortMap3(
  m: Record<string, Record<string, Record<string, unknown>>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(m).sort()) {
    const inner = sortMap(m[k]);
    if (Object.keys(inner).length === 0) continue;
    out[k] = inner;
  }
  return out;
}

function serializeSection(map: unknown, level: 1 | 2 | 3): string {
  const canon =
    level === 3
      ? sortMap3(map as Record<string, Record<string, Record<string, unknown>>>)
      : level === 2
        ? sortMap(map as Record<string, Record<string, unknown>>)
        : sortObj(map as Record<string, unknown>);
  // Indented for the gist UI; canonical key order keeps equal content byte-equal.
  return JSON.stringify(canon, null, 2);
}

// Only fields equal on every device and stable between reads may sync.
// latest/sources/newSources/kind derive from each instance's own providers
// (syncing them ping-ponged the digest between instances); `read` changes on
// every chapter read and AniList already syncs it. Each instance recomputes
// those locally (reconcileInactiveProviders, refreshProgress).
const DIGEST_WIRE_FIELDS = [
  "title",
  "cover",
  "updatedAt",
  "deletedAt",
] as const satisfies (keyof DigestWire)[];

function projectDigestRecord(r: DigestWire): DigestWire {
  const out: Record<string, unknown> = {};
  for (const f of DIGEST_WIRE_FIELDS) {
    if (r[f] != null) out[f] = r[f];
  }
  return out as unknown as DigestWire;
}

function projectDigest(
  map: Record<string, StoredResult>,
): Record<string, DigestWire> {
  const out: Record<string, DigestWire> = {};
  for (const [k, r] of Object.entries(map)) out[k] = projectDigestRecord(r);
  return out;
}

export function wireMapsToFiles(maps: WireMaps): Record<string, string> {
  const out: Record<string, string> = {};
  for (const { section, file, level } of SYNC_FILES) {
    const map =
      section === "digest" ? projectDigest(maps.digest) : maps[section];
    out[file] = serializeSection(map, level);
  }
  return out;
}

// A non-numeric deletedAt is dropped so the record reads live, not NaN.
function normalizeRecord<T extends TimestampMeta>(rec: object): T {
  const r = rec as { updatedAt?: unknown; deletedAt?: unknown };
  const parsed = {
    ...rec,
    updatedAt: typeof r.updatedAt === "number" ? r.updatedAt : 0,
  } as T;
  if (r.deletedAt !== undefined && typeof r.deletedAt !== "number") {
    delete (parsed as { deletedAt?: number }).deletedAt;
  }
  return parsed;
}

function parseMap(src: unknown): Record<string, Record<string, TimestampMeta>> {
  const out: Record<string, Record<string, TimestampMeta>> = {};
  if (!src || typeof src !== "object") return out;
  for (const [k, inner] of Object.entries(src as Record<string, unknown>)) {
    if (!inner || typeof inner !== "object") continue;
    const innerOut: Record<string, TimestampMeta> = {};
    for (const [pid, rec] of Object.entries(inner as Record<string, unknown>)) {
      if (rec && typeof rec === "object") innerOut[pid] = normalizeRecord(rec);
    }
    out[k] = innerOut;
  }
  return out;
}

function parseMatches(
  src: unknown,
): Record<string, Record<string, Record<string, ManualMatch>>> {
  const out: Record<string, Record<string, Record<string, ManualMatch>>> = {};
  if (!src || typeof src !== "object") return out;
  for (const [mid, providers] of Object.entries(
    src as Record<string, unknown>,
  )) {
    if (!providers || typeof providers !== "object") continue;
    const provOut: Record<string, Record<string, ManualMatch>> = {};
    for (const [pid, byInst] of Object.entries(
      providers as Record<string, unknown>,
    )) {
      if (!byInst || typeof byInst !== "object") continue;
      const instOut: Record<string, ManualMatch> = {};
      for (const [iid, rec] of Object.entries(
        byInst as Record<string, unknown>,
      )) {
        // Drops pre-3-level records and the char-exploded corruption they made.
        if (
          rec &&
          typeof rec === "object" &&
          typeof (rec as { mappedId?: unknown }).mappedId === "string"
        ) {
          instOut[iid] = normalizeRecord(rec);
        }
      }
      if (Object.keys(instOut).length > 0) provOut[pid] = instOut;
    }
    if (Object.keys(provOut).length > 0) out[mid] = provOut;
  }
  return out;
}

function parseResults(src: unknown): Record<string, StoredResult> {
  const out: Record<string, StoredResult> = {};
  if (!src || typeof src !== "object") return out;
  for (const [k, rec] of Object.entries(src as Record<string, unknown>)) {
    if (rec && typeof rec === "object") out[k] = normalizeRecord(rec);
  }
  return out;
}

function parseJsonObj(raw: string): unknown {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export function filesToWireMaps(files: Record<string, string>): WireMaps {
  return {
    digest: parseResults(parseJsonObj(files[SYNC_FILE_DIGEST] ?? "")),
    exclusions: parseMap(
      parseJsonObj(files[SYNC_FILE_EXCLUSIONS] ?? ""),
    ) as WireMaps["exclusions"],
    pins: parseMap(
      parseJsonObj(files[SYNC_FILE_PINS] ?? ""),
    ) as WireMaps["pins"],
    probes: parseMap(
      parseJsonObj(files[SYNC_FILE_PROBES] ?? ""),
    ) as WireMaps["probes"],
    matches: parseMatches(parseJsonObj(files[SYNC_FILE_MATCHES] ?? "")),
  };
}

function translateTwoLevel<T>(
  m: Record<string, Record<string, T>>,
  key: (mediaId: number) => string | null,
  dropped: Set<number>,
): Record<string, Record<string, T>> {
  const out: Record<string, Record<string, T>> = {};
  for (const [mediaIdStr, inner] of Object.entries(m)) {
    const wk = key(Number(mediaIdStr));
    if (wk == null) {
      dropped.add(Number(mediaIdStr));
      continue;
    }
    out[wk] = inner;
  }
  return out;
}

function translateOneLevel<T>(
  m: Record<string, T>,
  key: (mediaId: number) => string | null,
  dropped: Set<number>,
): Record<string, T> {
  const out: Record<string, T> = {};
  for (const [mediaIdStr, rec] of Object.entries(m)) {
    const wk = key(Number(mediaIdStr));
    if (wk == null) {
      dropped.add(Number(mediaIdStr));
      continue;
    }
    out[wk] = rec;
  }
  return out;
}

export function toWireMaps(
  local: LocalMaps,
  sources: SourceMap,
  inLocalCatalog?: (mediaId: number) => boolean,
): { maps: WireMaps; dropped: number[] } {
  const dropped = new Set<number>();
  const key = (mediaId: number) => toWireKey(mediaId, sources, inLocalCatalog);
  const maps: WireMaps = {
    digest: translateOneLevel(local.digest, key, dropped),
    exclusions: translateTwoLevel(local.exclusions, key, dropped),
    pins: translateTwoLevel(local.pins, key, dropped),
    probes: translateTwoLevel(local.probes, key, dropped),
    matches: translateTwoLevel(local.matches, key, dropped),
  };
  return { maps, dropped: [...dropped] };
}

export function localizeWireMaps(
  maps: WireMaps,
  extIdForManifest: (manifestId: string, seedLocalId: number) => number | null,
): { maps: LocalMaps; unresolved: string[] } {
  const unresolved = new Set<string>();
  const key = (wireKey: string) => {
    const mediaId = fromWireKey(wireKey, extIdForManifest);
    if (mediaId == null) {
      unresolved.add(wireKey);
      return null;
    }
    return String(mediaId);
  };
  const relTwo = <T>(m: Record<string, Record<string, T>>) => {
    const out: Record<string, Record<string, T>> = {};
    for (const [wk, inner] of Object.entries(m)) {
      const lk = key(wk);
      if (lk != null) out[lk] = inner;
    }
    return out;
  };
  const relOne = <T>(m: Record<string, T>) => {
    const out: Record<string, T> = {};
    for (const [wk, rec] of Object.entries(m)) {
      const lk = key(wk);
      if (lk != null) out[lk] = rec;
    }
    return out;
  };
  const out: LocalMaps = {
    digest: relOne(maps.digest),
    exclusions: relTwo(maps.exclusions),
    pins: relTwo(maps.pins),
    probes: relTwo(maps.probes),
    matches: relTwo(maps.matches),
  };
  return { maps: out, unresolved: [...unresolved] };
}

// Takes the merge's synced fields but keeps the row's local-only ones. `wire`
// may still carry derived fields in memory (stripped only at serialize), so
// projectDigestRecord picks the synced ones. A merge without a tombstone is a
// resurrection, hence the explicit deletedAt drop.
function applyDigestWire(prev: StoredResult, wire: DigestWire): StoredResult {
  const out: StoredResult = { ...prev, ...projectDigestRecord(wire) };
  if (wire.deletedAt == null) delete out.deletedAt;
  return out;
}

// `localized` wins per key; ids that never reached the wire (custom-source
// with no ref) are kept as-is. The digest overlays instead, so its local-only
// derived fields survive (see applyDigestWire).
export function mergeLocalBack(
  existing: LocalMaps,
  localized: LocalMaps,
): LocalMaps {
  const mergeMap = <T>(
    e: Record<string, T>,
    l: Record<string, T>,
  ): Record<string, T> => {
    const out: Record<string, T> = { ...e };
    for (const [k, v] of Object.entries(l)) out[k] = v;
    return out;
  };
  const digest: Record<string, StoredResult> = { ...existing.digest };
  for (const [k, wire] of Object.entries(localized.digest)) {
    const prev = existing.digest[k];
    // performSync runs reconcileInactiveProviders next, filling derived fields.
    digest[k] = prev ? applyDigestWire(prev, wire) : wire;
  }
  return {
    digest,
    exclusions: mergeMap(existing.exclusions, localized.exclusions),
    pins: mergeMap(existing.pins, localized.pins),
    probes: mergeMap(existing.probes, localized.probes),
    matches: mergeMap(existing.matches, localized.matches),
  };
}

export interface EnsureGistDeps {
  client: GistClient;
  getGistId: () => string | undefined;
  setGistId: (id: string) => void;
}

export async function ensureGist(deps: EnsureGistDeps): Promise<string> {
  const existing = deps.getGistId();
  if (existing) return existing;
  const found = await deps.client.findGistByFilename(SYNC_FILE_DIGEST);
  if (found) {
    deps.setGistId(found);
    return found;
  }
  // The other files are created on the first push.
  const info = await deps.client.createGist(
    SYNC_FILE_DIGEST,
    "{}",
    "Seanime manga source updates sync",
  );
  deps.setGistId(info.id);
  return info.id;
}

export interface SyncDeps {
  client: GistClient;
  gistId: string;
  local: LocalMaps; // raw, tombstones included
  sources: SourceMap;
  inLocalCatalog?: (mediaId: number) => boolean;
  // Synchronous so the pure localize step can run inline.
  extIdForManifest: (manifestId: string, seedLocalId: number) => number | null;
  log: Console;
  // Limits only the PUSH; pull/merge/write-back cover every section. Lets a
  // manual edit push its own file live while scans push digest/probes later.
  pushSections?: Set<SyncSection>;
  now?: number;
}

export interface SyncResult {
  pushed: boolean;
  changedFiles: string[];
  writeBack: LocalMaps;
  dropped: number[]; // custom-source mediaIds with no ref or entry, not pushed
  unresolved: string[]; // remote keys not localizable here, not written back
}

export async function syncMsu(deps: SyncDeps): Promise<SyncResult> {
  const now = deps.now ?? Date.now();
  // Local too: mergeLocalBack keeps digest keys the merge no longer carries.
  const local = purgeTombstones(deps.local, now, PURGE_AFTER_MS);
  const { maps: wireLocal, dropped } = toWireMaps(
    local,
    deps.sources,
    deps.inLocalCatalog,
  );
  if (dropped.length > 0) {
    deps.log.warn(
      `msu-sync: skipped ${dropped.length} custom-source id(s) with no source ref or entry from push`,
    );
  }

  let remoteFiles: Record<string, string> = {};
  try {
    remoteFiles = await deps.client.getGistFiles(deps.gistId, ALL_SYNC_FILES);
  } catch (_) {
    remoteFiles = {};
  }
  const remote = filesToWireMaps(remoteFiles);
  const purge = (m: WireMaps) => purgeTombstones(m, now, PURGE_AFTER_MS);
  // The push decision keeps the cells this version ignores and compares
  // purged with purged: a 1.8.x peer re-adds both, so dropping them here would
  // push on every sync from both sides.
  const mergedFiles = wireMapsToFiles(purge(mergeMaps(wireLocal, remote)));
  const remoteCanon = wireMapsToFiles(purge(remote));
  const merged = purge(mergeMaps(wireLocal, stripLocalOnly(remote)));
  const changed: Record<string, string> = {};
  for (const { section, file } of SYNC_FILES) {
    if (deps.pushSections && !deps.pushSections.has(section)) continue;
    if (mergedFiles[file] !== remoteCanon[file])
      changed[file] = mergedFiles[file];
  }
  const changedFiles = Object.keys(changed);
  const pushed = changedFiles.length > 0;
  if (pushed) {
    await deps.client.updateGistFiles(deps.gistId, changed);
  }

  const { maps: localized, unresolved } = localizeWireMaps(
    merged,
    deps.extIdForManifest,
  );
  if (unresolved.length > 0) {
    deps.log.warn(
      `msu-sync: ${unresolved.length} remote key(s) not localizable on this instance`,
    );
  }
  const writeBack = mergeLocalBack(local, localized);
  return { pushed, changedFiles, writeBack, dropped, unresolved };
}
