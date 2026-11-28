import { ERROR_MAX_LEN } from "./constants";
import type { ProviderProbe } from "./types";

// `chapter` is a Go-wrapped string; coerce before parsing.
export function latestChapter(
  chapters: $app.HibikeManga_ChapterDetails[],
): number {
  let max = 0;
  for (const ch of chapters) {
    const n = Number.parseFloat(String(ch.chapter));
    if (!Number.isNaN(n) && n > max) max = n;
  }
  return max;
}

// Floored because chapters can be 12.5: classify must share this rule, or a
// manga showing +0 stays "new".
export function unreadChapters(read: number, latest: number): number {
  return Math.max(0, Math.floor(latest - read));
}

// `chapters` null = the read threw.
export function makeProbe(
  provider: string,
  providerName: string,
  chapters: $app.HibikeManga_ChapterDetails[] | null,
  error?: string,
): ProviderProbe {
  const msg = chapters == null && error ? error.slice(0, ERROR_MAX_LEN) : "";
  return {
    provider,
    // Go-bound value; charCodeAt (avatar hash) and tray.text misbehave on it.
    providerName: String(providerName),
    latest: chapters ? latestChapter(chapters) : 0,
    count: chapters?.length ?? 0,
    matched: !!chapters && chapters.length > 0,
    errored: chapters == null,
    ...(msg ? { error: msg } : {}),
    // Stamped on persist (mergeProbeTimestamps).
    updatedAt: 0,
  };
}
