import { SUSPICIOUS_FACTOR } from "./constants";
import { isActiveProvider } from "./providers";
import type { ProbeMap, ProviderProbe } from "./types";

const median = (values: number[]) => {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
};

/**
 * Sources whose latest chapter runs far ahead of the median of the others: a
 * fake far-future number would otherwise set the +N. Never half or more of
 * them, or a lagging minority would flag the honest ones.
 * Rule from https://github.com/anipoex/anipoex/blob/main/src/features/manga/utils/suspicious.ts
 */
export function suspiciousSources(
  latest: Array<[id: string, latest: number]>,
  gap: number,
): Set<string> {
  const odd = new Set<string>();
  for (const [id, n] of latest) {
    const others = latest.filter(([o]) => o !== id).map(([, v]) => v);
    if (others.length >= 2 && n - median(others) > SUSPICIOUS_FACTOR * gap)
      odd.add(id);
  }
  return odd.size * 2 >= latest.length ? new Set() : odd;
}

// The sources a manga's +N is counted from, shared by the row, the chapter-list
// bar and the detail so the three never disagree.
export function countedSources(
  probes: ProbeMap,
  installed: Record<string, string>,
  excluded: Record<string, string>,
  gap: number,
): { counted: ProviderProbe[]; odd: Set<string> } {
  const live = Object.values(probes).filter(
    (p) =>
      p.matched &&
      isActiveProvider(p.provider, installed) &&
      excluded[p.provider] == null,
  );
  const odd = suspiciousSources(
    live.map((p): [string, number] => [p.provider, p.latest]),
    gap,
  );
  return { counted: live.filter((p) => !odd.has(p.provider)), odd };
}
