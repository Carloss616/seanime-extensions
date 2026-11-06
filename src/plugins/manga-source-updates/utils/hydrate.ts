import { getProbes, getResults, isLive } from "./store";
import type { MangaResult, ProviderProbe } from "./types";

export function hydrateResults(): MangaResult[] {
  const stored = getResults();
  const out: MangaResult[] = [];
  for (const key of Object.keys(stored)) {
    const r = stored[key];
    if (!isLive(r)) continue;
    out.push({
      ...r,
      // A row synced from a peer has no `read` until refreshProgress runs.
      read: Number(r.read ?? 0),
      mediaId: Number(key),
      isNew: r.kind === "new",
      fromCache: true,
    });
  }
  out.sort((a, b) =>
    String(a.title ?? "").localeCompare(String(b.title ?? "")),
  );
  return out;
}

export function hydrateProbes(): Record<number, Record<string, ProviderProbe>> {
  return getProbes() as unknown as Record<
    number,
    Record<string, ProviderProbe>
  >;
}
