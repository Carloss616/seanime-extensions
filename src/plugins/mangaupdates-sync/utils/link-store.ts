// $storage.set expands an object into dotted leaf keys (mu_link_<id>.cover, …)
// and keys() returns those leaves plus the parent. listMULinkIds therefore
// matches only `mu_link_<digits>`: parseInt("159441.cover") would duplicate rows.

import type { MULink } from "./types";

export type { MULink, MUResult } from "./types";

const LINK_PREFIX = "mu_link_";

export function getMULink(mediaId: number | string): MULink | undefined {
  return $storage.get<MULink>(`${LINK_PREFIX}${mediaId}`);
}

export function setMULink(mediaId: number | string, link: MULink): void {
  $storage.set(`${LINK_PREFIX}${mediaId}`, link);
}

// Removing the parent key deletes the whole nested subtree.
export function removeMULink(mediaId: number | string): void {
  $storage.remove(`${LINK_PREFIX}${mediaId}`);
}

export function listMULinkIds(): number[] {
  const seen: Record<string, boolean> = {};
  const ids: number[] = [];
  for (const k of $storage.keys()) {
    if (k.indexOf(LINK_PREFIX) !== 0) continue;
    const rest = k.slice(LINK_PREFIX.length);
    if (!/^\d+$/.test(rest)) continue;
    if (seen[rest]) continue;
    seen[rest] = true;
    ids.push(parseInt(rest, 10));
  }
  return ids;
}
