export const SHARED_LIB_NAME = __MANIFEST_ID__;

// The sibling `mangaupdates` custom-source renders its own MU link, so the
// plugin skips its entries.
export const SOURCE_PREFIX = "ext_custom_source_mangaupdates|END|";

// $store channel between onPreUpdateEntry (write) and onPostUpdateEntry (read).
export const MU_PENDING_PREFIX = "mu_pending_";

export function muPendingKey(mediaId: number): string {
  return `${MU_PENDING_PREFIX}${mediaId}`;
}
