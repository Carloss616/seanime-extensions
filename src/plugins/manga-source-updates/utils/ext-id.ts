import {
  encodeMediaId,
  MAX_EXT_ID,
  parseCustomSourceManifestId,
} from "../../../_utils/custom-source-id";
import type { SourceMap } from "./sources";

// A tombstoned ref's extId is stale.
export function buildManifestExtIdIndex(
  sources: SourceMap,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const ref of Object.values(sources)) {
    if (ref.deletedAt != null) continue;
    if (out[ref.manifestId] == null) out[ref.manifestId] = ref.extId;
  }
  return out;
}

export interface ProbeDeps {
  getManga: (mediaId: number) => { siteUrl?: string } | null | undefined;
  sleep: (ms: number) => void;
}

// Fallback for a manifest with no local manga; `localId` comes from a remote
// record. Linear probe, 1-3s worst case, cached per sync run by the caller.
export function probeExtId(
  manifestId: string,
  localId: number,
  deps: ProbeDeps,
): number | null {
  for (let extId = 1; extId <= MAX_EXT_ID; extId++) {
    if (extId % 64 === 0) deps.sleep(0);
    try {
      const m = deps.getManga(encodeMediaId(extId, localId));
      if (m?.siteUrl && parseCustomSourceManifestId(m.siteUrl) === manifestId) {
        return extId;
      }
    } catch (_) {
      // getManga throws for unknown mediaIds.
    }
  }
  return null;
}
