import type { ExcludeReason } from "./types";

export const K_DIGEST = "digest";
export const K_EXCLUSIONS = "exclusions";
export const K_MATCHES = "matches";
export const K_PINS = "pins";
export const K_PROBES = "probes";

// Local only, never in the gist.
export const K_SOURCES = "sources";
export const K_INSTANCE_ID = "instanceId";
export const K_OAUTH_TOKEN = "oauthToken";
export const K_GIST_ID = "gistId";
export const K_SYNCED_AT = "syncedAt";

export const LOCAL_CATALOG_ID = "local-catalog";

// GitHub titles a gist with its alphabetically-first file, so the digest is
// named to sort first. It's also the file ensureGist discovers and seeds by.
export const SYNC_FILE_DIGEST = "seanime-msu-digest.json";
export const SYNC_FILE_EXCLUSIONS = "seanime-msu-exclusions.json";
export const SYNC_FILE_MATCHES = "seanime-msu-matches.json";
export const SYNC_FILE_PINS = "seanime-msu-pins.json";
export const SYNC_FILE_PROBES = "seanime-msu-probes.json";

// Manual and auto exclusions share these labels. Dropdown order = key order.
export const REASONS: Record<
  ExcludeReason,
  { menu: string; badge: string; intent: $ui.BadgeComponentIntent }
> = {
  outdated: { menu: "Behind / outdated", badge: "behind", intent: "warning" },
  // Sources that mangle numbering: fake gaps, invented far-future numbers,
  // duplicate chapters under different numbers, etc.
  "bad-numbering": {
    menu: "Wrong chapter numbers",
    badge: "bad numbers",
    intent: "warning",
  },
  "not-matched": { menu: "No match", badge: "no match", intent: "warning" },
  "error-found": { menu: "Fetch error", badge: "error", intent: "alert" },
  other: { menu: "Other", badge: "manual", intent: "gray" },
};

export const reasonLabel = (key: ExcludeReason) => REASONS[key].badge;
export const reasonIntent = (key: ExcludeReason) => REASONS[key].intent;

export const AUTO_RECHECK_DAYS = 7;
// A source this many far-behind gaps above the others' median is suspicious.
export const SUSPICIOUS_FACTOR = 2;
export const ERROR_MAX_LEN = 200;
// Sync tombstones older than this are dropped: every device has seen them.
export const PURGE_AFTER_MS = 90 * 86_400_000;
