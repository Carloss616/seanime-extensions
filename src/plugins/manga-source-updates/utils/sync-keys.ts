import {
  decodeLocalId,
  encodeMediaId,
  isCustomSourceId,
  stableCustomSourceKey,
} from "../../../_utils/custom-source-id";
import { LOCAL_CATALOG_ID } from "./constants";
import type { SourceMap } from "./sources";

// `cs:<manifestId>:<localId>`; manifest ids contain no ":", so one split after
// the prefix is unambiguous, and the prefix can't collide with an AniList id.
export const WIRE_CS_PREFIX = "cs:";

// A custom-source mediaId embeds this install's extId, which must never reach
// the wire. Without a live K_SOURCES ref it returns null and the id is skipped
// until the next scan records its ref. A local-catalog id the catalog no
// longer serves is skipped too, or a stale install pushes it back.
export function toWireKey(
  mediaId: number,
  sources: SourceMap,
  inLocalCatalog?: (mediaId: number) => boolean,
): string | null {
  if (!isCustomSourceId(mediaId)) return String(mediaId);
  const ref = sources[String(mediaId)];
  if (!ref || ref.deletedAt != null) return null;
  if (
    ref.manifestId === LOCAL_CATALOG_ID &&
    inLocalCatalog &&
    !inLocalCatalog(mediaId)
  ) {
    return null;
  }
  return `${WIRE_CS_PREFIX}${stableCustomSourceKey(ref.manifestId, decodeLocalId(mediaId))}`;
}

// The key's localId seeds the extId probe, so a manifest with no local manga
// still resolves. Null (unresolvable or malformed) is dropped from write-back.
export function fromWireKey(
  key: string,
  extIdForManifest: (manifestId: string, seedLocalId: number) => number | null,
): number | null {
  if (key.indexOf(WIRE_CS_PREFIX) !== 0) {
    const n = Number(key);
    return Number.isFinite(n) ? n : null;
  }
  const rest = key.slice(WIRE_CS_PREFIX.length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  const manifestId = rest.slice(0, sep);
  const localId = Number(rest.slice(sep + 1));
  if (!Number.isFinite(localId)) return null;
  const extId = extIdForManifest(manifestId, localId);
  if (extId == null) return null;
  return encodeMediaId(extId, localId);
}
