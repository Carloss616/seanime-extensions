import type { MUResult } from "./types";

// Skips `native` (CJK) — MU titles are latin/english, so it never matches.
export function mangaTitles(manga: $app.AL_BaseManga | undefined): string[] {
  if (!manga) return [];
  const t = manga.title;
  const list = [
    t?.english,
    t?.romaji,
    t?.userPreferred,
    ...(manga.synonyms ?? []),
  ];
  return [
    ...new Set(list.map((s) => s?.trim()).filter((v): v is string => !!v)),
  ];
}

// Returns undefined below `minScore`: a missing link is fixable by hand, but a
// wrong auto-link gets cached and silently corrupts syncs.
export function pickBestMatch(
  titles: string[],
  results: MUResult[],
  minScore = 0.8,
): MUResult | undefined {
  let best: MUResult | undefined;
  let bestScore = 0;
  for (const r of results) {
    let score = 0;
    for (const t of titles)
      score = Math.max(score, $scannerUtils.compareTitles(t, r.title));
    if (score > bestScore) {
      bestScore = score;
      best = r;
    }
  }
  // Fixed 0.8 threshold; make it a userConfig field only if real titles miss it.
  return bestScore >= minScore ? best : undefined;
}
