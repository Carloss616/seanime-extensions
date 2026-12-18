// The file formats this extension writes. Only a breaking change bumps one,
// so a file at a higher version is read but never written over.
export const CATALOG_VERSION = 2;
export const PROGRESS_VERSION = 1;

export const NEWER_FORMAT =
  "The local catalog was written by a newer app. Update to sync it.";

/** A file's `version`; 0 for one without (a bare array, a missing file). */
export function fileVersion(text: string): number {
  try {
    const data = JSON.parse(text) as { version?: unknown } | null;
    return typeof data?.version === "number" ? data.version : 0;
  } catch {
    return 0;
  }
}

/** Throws before a write over a file a newer app's format wrote. */
export function assertWritable(text: string, known: number): void {
  if (fileVersion(text) <= known) return;
  // A flag, not a class: each module bundles its own copy of this file.
  throw Object.assign(new Error(NEWER_FORMAT), { newerFormat: true });
}

export const isNewerFormat = (e: unknown): boolean =>
  !!(e as { newerFormat?: boolean } | null)?.newerFormat;
