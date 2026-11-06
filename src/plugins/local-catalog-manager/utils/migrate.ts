// TEMPORARY: delete this file and its call in register once every device has
// loaded v2.3 (personal plugin, no other installs).
//
// Runs at the top of the register callback: init()'s loader VM has no
// $storage. The hooks skip it; the race of a hook writing a key before the
// tray loads isn't worth guarding for a one-time upgrade.

const LEGACY_TO_CURRENT: Record<string, string> = {
  lcm_gist_id: "gistId",
  lcm_owner: "owner",
  lcm_raw_url: "rawUrl",
  lcm_catalog: "catalog",
  lcm_updated_at: "updatedAt",
  lcm_next_id: "nextId",
  lcm_progress: "progress",
  lcm_progress_updated_at: "progressUpdatedAt",
  lcm_sync_paused: "syncPaused",
  lcm_drift_remote: "driftRemote",
  lcm_drift_fresh_gist: "driftFreshGist",
  lcm_progress_drift_remote: "progressDriftRemote",
  lcm_ext_id: "extId",
  lcm_oauth_token: "oauthToken",
};

export function migrateStorageKeys(): void {
  for (const oldKey of Object.keys(LEGACY_TO_CURRENT)) {
    if (!$storage.has(oldKey)) continue;
    const newKey = LEGACY_TO_CURRENT[oldKey];
    // A re-install mid-migration can leave both; the new key wins.
    if (!$storage.has(newKey)) {
      $storage.set(newKey, $storage.get(oldKey));
    }
    $storage.remove(oldKey);
  }
}
