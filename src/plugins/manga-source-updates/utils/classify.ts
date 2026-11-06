import { unreadChapters } from "./chapters";
import type { AutoBadKind, ResultKind } from "./types";

// `gap` = how far behind `read` a source must be to count as outdated.
export function classify(
  read: number,
  latest: number,
  count: number,
  errored: boolean,
  gap: number,
): ResultKind {
  if (errored) return "error-found";
  if (count === 0) return "not-matched";
  if (read > 0 && read - latest >= gap) return "outdated";
  return unreadChapters(read, latest) > 0 ? "new" : "up-to-date";
}

export function isBadKind(kind: ResultKind): kind is AutoBadKind {
  return (
    kind === "not-matched" || kind === "error-found" || kind === "outdated"
  );
}

// getChapterContainer throws both on "no series found" and on a real fetch
// failure; the message is the only way to tell them apart.
// SPIKE: strings unconfirmed against live seanime; readContainer logs the
// unmatched messages so this pattern can be widened from real output.
const NO_MATCH_RX =
  /no results|not found|no chapters|no manga|could ?n'?o?t find|not matched|no search result|0 result/i;

export function isNoMatchError(message: string): boolean {
  return NO_MATCH_RX.test(String(message));
}
