import {
  decodeExtId,
  decodeLocalId,
  isCustomSourceId,
  parseCustomSourceManifestId,
} from "../../../_utils/custom-source-id";
import { K_SOURCES } from "./constants";
import type { TimestampMeta } from "./types";

// Native AniList entries get no ref: their mediaId is already stable.
export interface CustomSourceRef extends TimestampMeta {
  manifestId: string; // stable across instances
  localId: number; // stable across instances
  extId: number; // per instance, 1..1023
}

export type SourceMap = Record<string, CustomSourceRef>;

export function buildSourceRef(
  mediaId: number,
  siteUrl: string | undefined,
  now: number,
): CustomSourceRef | undefined {
  if (!isCustomSourceId(mediaId)) return undefined;
  const manifestId = parseCustomSourceManifestId(siteUrl);
  if (!manifestId) return undefined;
  return {
    manifestId,
    localId: decodeLocalId(mediaId),
    extId: decodeExtId(mediaId),
    updatedAt: now,
  };
}

// localId/extId decode from the key, so a live prior ref is always current and
// only a new or tombstoned one is rewritten (no updatedAt churn).
export function upsertSourceRef(
  map: SourceMap,
  mediaId: number,
  ref: CustomSourceRef,
): { map: SourceMap; changed: boolean } {
  const key = String(mediaId);
  const prev = map[key];
  if (prev && prev.deletedAt == null && prev.manifestId === ref.manifestId) {
    return { map, changed: false };
  }
  return { map: { ...map, [key]: ref }, changed: true };
}

export function getSources(): SourceMap {
  const raw = $storage.get<SourceMap>(K_SOURCES);
  return raw && typeof raw === "object" ? raw : {};
}

export function setSources(map: SourceMap): void {
  $storage.set(K_SOURCES, map);
}
