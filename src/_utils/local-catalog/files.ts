import type { GistClient } from "../gist/client";

// The files' names lost "seanime-" when a second app began sharing the gist.
// The new name comes first; the old one is read until the gist is renamed.
export const CATALOG_FILES = [
  "local-catalog.json",
  "seanime-local-catalog.json",
] as const;
export const PROGRESS_FILES = [
  "local-catalog-progress.json",
  "seanime-local-progress.json",
] as const;

// `files` maps each name to its content, "" when the gist lacks it (GitHub
// rejects empty files, so "" never means an empty file). Writes go to the
// returned name: a PATCH to a missing name creates a second file.
export function pickFile(
  files: Record<string, string>,
  names: readonly string[],
): { name: string; content: string } {
  for (const name of names) {
    if (files[name]) return { name, content: files[name] };
  }
  return { name: names[0], content: "" };
}

// A raw URL ending in one name of a pair, rewritten to end in the other.
export function swapFileName(url: string): string | undefined {
  for (const [a, b] of [CATALOG_FILES, PROGRESS_FILES]) {
    if (url.endsWith(`/${a}`)) return url.slice(0, -a.length) + b;
    if (url.endsWith(`/${b}`)) return url.slice(0, -b.length) + a;
  }
  return undefined;
}

export async function readGistFile(
  client: Pick<GistClient, "getGistFiles">,
  gistId: string,
  names: readonly string[],
): Promise<{ name: string; content: string }> {
  return pickFile(await client.getGistFiles(gistId, [...names]), names);
}
