import { K_MATCHES } from "./constants";
import { isLive } from "./store";
import type { TimestampMeta } from "./types";

// seanime's manual match is per-install and a plugin can only observe it, never
// set it, so matches don't converge: each instance keeps its own and the UI
// shows where they disagree (see matchDivergence).
export type ManualMatch = TimestampMeta & {
  mappedId: string;
  mappedTitle?: string;
};

// mediaId → provider → instanceId. Each device writes only its own leaf, so a
// merge never clobbers another device's match.
export type MatchMap = Record<
  string,
  Record<string, Record<string, ManualMatch>>
>;

export function upsertMatch(
  map: MatchMap,
  mediaId: number,
  provider: string,
  instanceId: string,
  mappedId: string,
  now: number,
): MatchMap {
  const key = String(mediaId);
  const byInstance = {
    ...(map[key]?.[provider] ?? {}),
    [instanceId]: { mappedId, updatedAt: now } as ManualMatch,
  };
  return {
    ...map,
    [key]: { ...(map[key] ?? {}), [provider]: byInstance },
  };
}

export function tombstoneMatch(
  map: MatchMap,
  mediaId: number,
  provider: string,
  instanceId: string,
  now: number,
): MatchMap {
  const key = String(mediaId);
  const byInstance = { ...(map[key]?.[provider] ?? {}) };
  const prev = byInstance[instanceId];
  if (prev)
    byInstance[instanceId] = { ...prev, updatedAt: now, deletedAt: now };
  return {
    ...map,
    [key]: { ...(map[key] ?? {}), [provider]: byInstance },
  };
}

// Returns "none" when the store already reflects the panel, so re-observing it
// causes no updatedAt churn. `sig` (mappingSigFromHtml): "none"/"empty" = no
// mapping, "present" = mapping with an unparsed id, else the mapped id.
export type MatchAction =
  | { type: "upsert"; mappedId: string }
  | { type: "tombstone" }
  | { type: "none" };

export function resolveMatchAction(
  sig: string,
  existing: ManualMatch | undefined,
): MatchAction {
  const live = isLive(existing) ? existing : undefined;
  if (sig === "none" || sig === "empty") {
    return live ? { type: "tombstone" } : { type: "none" };
  }
  const mappedId = sig === "present" ? "" : sig;
  if (live && live.mappedId === mappedId) return { type: "none" };
  return { type: "upsert", mappedId };
}

// `different`: live matches to different series, so their counts don't compare.
// `missing`: one instance has a live match, another removed it.
// An instance that never observed the provider is unknown, not a disagreement.
const PRESENT_SENTINEL = "\0present";
export function matchDivergence(
  byInstance: Record<string, ManualMatch> | undefined,
): {
  diverges: boolean;
  reason: "" | "different" | "missing";
} {
  if (!byInstance) return { diverges: false, reason: "" };
  const liveIds = new Set<string>();
  let hasRemoved = false;
  for (const rec of Object.values(byInstance)) {
    if (isLive(rec))
      liveIds.add(rec.mappedId === "" ? PRESENT_SENTINEL : rec.mappedId);
    else hasRemoved = true;
  }
  if (liveIds.size >= 2) return { diverges: true, reason: "different" };
  if (liveIds.size === 1 && hasRemoved)
    return { diverges: true, reason: "missing" };
  return { diverges: false, reason: "" };
}

// A manually matched provider's probe is instance-relative, so sync keeps
// these pairs local-only; devices that matched differently would ping-pong.
export function liveLocalMatchPairs(
  matches: MatchMap,
  instanceId: string,
): Set<string> {
  const out = new Set<string>();
  for (const [mid, providers] of Object.entries(matches)) {
    for (const [pid, byInstance] of Object.entries(providers)) {
      if (isLive(byInstance[instanceId])) out.add(`${mid}\0${pid}`);
    }
  }
  return out;
}

export function getMatches(): MatchMap {
  const raw = $storage.get<MatchMap>(K_MATCHES);
  return raw && typeof raw === "object" ? raw : {};
}

export function setMatches(map: MatchMap): void {
  $storage.set(K_MATCHES, map);
}
