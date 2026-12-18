# Changelog

All notable changes to this extension are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [2.6.0] - 2026-12-18

### Added
- Deleting a manga now syncs: the catalog gist keeps a removal mark for 90 days, so other devices and apps sharing it drop the entry too instead of bringing it back. Resolving a catalog drift with "Local wins" removes the gist's extra entries the same way.
- When the gist's catalog or progress file was written in a newer app's format, the plugin still reads it but no longer writes over it, and warns once per session to update.

### Changed
- Two devices that change the same entry at the same moment now settle on the same result everywhere, instead of each keeping its own.

## [2.5.4] - 2026-12-16

### Fixed
- The repair from 2.5.3 skipped broken entries when the custom-source's id had changed since the plugin saved it (after a reinstall, for example), so the library kept crashing. It now fills a nil score or progress on any custom-source entry, leaving the fields that are set untouched, and one entry that fails no longer stops the rest.

## [2.5.3] - 2026-12-16

### Fixed
- Syncing gist progress for an unrated entry that wasn't in seanime's library yet created it with no score, which crashed seanime's manga library ("invalid memory address or nil pointer dereference" in `manga.NewCollection`). New entries now get a score and progress of 0, and entries already saved without them are repaired the next time the library loads.

## [2.5.2] - 2026-12-16

### Fixed
- Reload no longer brings back catalog entries the gist removed. When this device holds entries or edits the gist lacks, the drift banner asks which side wins instead of merging them in.
- Reading progress sync drops entries whose manga isn't in the gist's catalog, so an outdated device can't write them back.

## [2.5.1] - 2026-12-16

### Fixed
- With an unresolved gist drift saved from a previous session, the plugin could sometimes fail to load on app start ("Panic in Register", missing from the tray). The drift is now restored without triggering a render while the plugin is still loading.

## [2.5.0] - 2026-12-15

### Added
- Works with gists whose files are named `local-catalog.json` and `local-catalog-progress.json`, as anipoex names them. The older `seanime-local-*` names still work, and each write goes to whichever file the gist has. New gists get the new names.

### Changed
- New catalog entries get a random id instead of the next number, so ids from anipoex and seanime never collide.

### Fixed
- Progress entries anipoex adds for other sources, and fields such as custom lists, are kept on every sync, including when a drift is resolved as Local.
- A gist that can't be read no longer counts as empty: the write after it used to drop entries this device hadn't seen.
- A progress entry with no status is no longer added to the library as Planning.

## [2.4.2] - 2026-12-09

### Fixed
- Opening seanime no longer raises "render function is not set": the tray's render function is now set before anything can trigger a render.

## [2.4.0] - 2026-07-13

### Changed
- Gist binding management moved into a **⋮ actions menu** in the tray header — Copy raw catalog URL / Unlink / Delete when linked, Create / Link when not — replacing the old ⚙️ expand toggle.
- Linking an existing gist (paste input) and confirming a remote delete now surface as an inline banner near the top of the tray, matching the drift banner, instead of an always-expanded section and a two-click arm button.

### Fixed
- Re-linking the same gist no longer raises a false "reading progress drift".
- The drift banner now clears when you unlink or delete the gist (it used to linger).
- Fully disconnecting GitHub (no PAT fallback) now clears any pending drift instead of resurfacing it on reconnect.
- The ⋮ actions menu no longer renders opaque/disabled during a reading-progress drift — only catalog drift blocks binding management.

## [2.3.0] - 2026-07-12

### Added
- **Connect GitHub** in the tray — a browser device-flow login (enter a short code at github.com/login/device, no token pasted into seanime) as an alternative to the `githubToken` PAT config field. Either path lights up Gist mode. The tray shows a connection badge (Connected / Synced · via GitHub login | PAT) with a ⋮ menu to Disconnect (device-flow only — a PAT is cleared in config).

### Changed
- Buttons that kick off work (Reload / Create / Link / Merge / Apply / Open …) now show a native loading spinner instead of a swapped emoji label.
- Internal: `$storage` keys moved to the repo-wide camelCase convention. A one-time migration carries existing catalog / gist binding / progress / ext-id data forward on upgrade — no action needed.
- Internal: the connect UI is now the shared `github-connect` component (identical to Manga Source Updates).

## [2.2.1] - 2026-07-09

### Removed
- Command palette (the `l` keyboard shortcut with New entry / Reload catalog / Reload progress / per-entry edit). Manage entries from the tray instead.

### Changed
- Manga-page button relabeled to 🗂️ ("Edit local entry", gray-subtle).
- Internal: register and hook logic extracted into co-located, unit-tested `utils/` modules (progress sync round-trip, form parse, drift detection, ext-id resolution, client-cache keys). No change to sync/drift/catalog behavior.
