# Changelog

All notable changes to this extension are documented here.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [1.9.4] - 2026-12-16

### Fixed
- Sync no longer pushes Local Catalog manga the catalog no longer has, so an outdated device can't write them back to the gist.

## [1.9.3] - 2026-12-16

### Fixed
- The plugin still sometimes failed to load on app start ("Panic in Register", missing from the tray). Library badges and the chapter-list bar now start only after seanime finishes loading the plugin.

## [1.9.2] - 2026-12-15

### Fixed
- The plugin no longer sometimes fails to load on app start, missing from the tray with "Panic in Register" in the logs. Work that reacts to the current page now starts only after the plugin has finished loading.

## [1.9.1] - 2026-12-09

### Fixed
- Opening seanime no longer raises "render function is not set": the tray's render function is now set before anything can trigger a render.

## [1.9.0] - 2026-11-28

### Added
- A source that failed shows why: an ⓘ next to it in the source detail carries the error message.
- A source whose chapter numbering runs far ahead of the others (more than twice the far-behind gap above their median) is marked ⚠ # in the detail and left out of the `+N`, the card badge and the "New on" bar.
- Auto-exclusions are no longer forever: one 7 days old or more is checked again on the next scan of that manga, and dropped if the source recovered.

### Changed
- A fetch error only auto-excludes a source when it fails on two scans in a row; one network hiccup no longer drops it.
- A whole-list scan starts with the manga checked longest ago, so a cancelled scan still reaches the ones that waited most.
- Sources are read through a pool of `parallelBatch` reads: a slow source no longer holds up the rest of its batch.
- Failures stay on the device where they happened: a failed read and an auto-exclusion for fetch errors no longer sync to your other devices. Exclusions you make by hand still do.
- Sync drops removal records older than 90 days, so the gist stops growing forever.

### Fixed
- Excluding or including a source while a scan was running could be undone when that scan finished.
- A sync could undo an exclusion, pin or scan result written while it was waiting on GitHub.
- Scanning a long reading list wrote the whole per-source cache once per source; it's now once per manga.

## [1.8.8] - 2026-07-22

### Fixed
- The whole-list source refresh stopped triggering an MSU scan on newer seanime. seanime replaced the library's **Refresh sources** dropdown item with a **Refresh manga sources** modal, and the plugin was still listening for the old menu — so running a native refresh no longer scanned your list for new chapters.

### Added
- MSU now appears inside seanime's **Refresh manga sources** modal as its own card (plugin icon, name, and a **Scan all sources** button) that runs a whole-list plugin scan independently of seanime's own refresh.

## [1.8.7] - 2026-07-16

### Fixed
- Scanning a manga that isn't in your **reading** list from its entry page no longer adds it to the plugin's list. Only manga in your reading list belong in the update summary — a planned/paused/completed manga you scan for its per-source details now shows those details without leaking into the general list.

### Changed
- In-progress scan buttons (**Scan this manga**, the per-source rescan icon) now show a native spinner instead of an hourglass label, matching the rest of the UI.

## [1.8.6] - 2026-07-16

### Fixed
- Library-card update badges render more reliably and load progressively. They were injected by firing a decoration at every card at once, which overwhelmed the desktop DOM bridge — under load a card's read came back empty and it silently stayed blank, so a full library sometimes showed only a few badges. Cards are now decorated in small bounded batches that stream in, and overlapping refresh triggers are coalesced into a single sweep instead of several concurrent ones fighting over the same cards.

## [1.8.5] - 2026-07-16

### Fixed
- Triggering a scan from seanime's **Refresh source** button on the manga entry page works again. A newer seanime version replaced the old "Reload sources" confirmation dialog with a "Refresh source" button placed directly in the chapter-list header, which MSU wasn't hooking — so refreshing a source no longer kicked off a scan. (Requires **Sync with native buttons** to be enabled.)

## [1.8.4] - 2026-07-16

### Changed
- Reading progress is no longer pushed to the Gist sync. It's re-read from seanime's own collection on each instance instead, so reading a chapter no longer triggers a sync — this cuts the number of Gist writes sharply. Progress for AniList-tracked manga still syncs across devices through seanime/AniList as before; progress for custom-source manga is now local per device.

## [1.8.3] - 2026-07-13

### Fixed
- Opening a manga's **sources & details** view no longer crashes the plugin ("Fatal error: expected string, got nil"). The per-source status/warning pills were being rendered in a way that broke the tray render.

## [1.8.2] - 2026-07-13

### Changed
- The **Clear exclusions** action in the ⋮ menu is now styled as a destructive (red) item, and the menu trigger uses the standard `⋮` icon.

## [1.8.1] - 2026-07-12

### Changed
- The Sync section now shows connection state as a badge (Connected / Synced · via GitHub login | PAT) beside the "Sync" label, and its actions ("Sync now", Disconnect) moved into a ⋮ menu to the right of the status.

### Fixed
- Disconnect now updates the tray immediately — it previously appeared to do nothing until you closed and reopened the tray.
- Disconnect is no longer offered when connected only via a PAT (a PAT is cleared in the config field, not from the tray).

## [1.8.0] - 2026-07-12

### Added
- Manual-match divergence: when two devices matched the same source to different series (or one removed the match), the plugin now **surfaces** the disagreement instead of silently forcing one side to win — a warn pill on the source detail rows and a ⚠ on the chapter-list "New on" chips. seanime's match state is per-install and can't converge, so matches are no longer merged into one shared value.

### Changed
- Live sync: manual edits (exclude / include / clear exclusions / match) now push to the Gist the instant you make them, and scans push their maps at the end (or on cancel) — no longer only on a full sync. Pulls still merge every file.
- Manual matches are tracked per-device: removing a match on one machine is no longer resurrected by another machine that still holds its own match.
- The scan-summaries Gist file was renamed `seanime-msu-summaries.json` → `seanime-msu-digest.json` (now the head/discovery file), and only the device-invariant fields (title / cover / read) sync — a machine with a different provider set no longer churns the Gist on every scan.
- "Force rescan" and "Clear exclusions" now go through the same confirmation prompt as a full scan.

### Fixed
- Device-flow "Connect GitHub" login now works out of the box (shared public OAuth client) and shows a loading state while signing in — it was inert behind a placeholder client id.
- Library-card badges could stay invisible after scrolling: seanime remounts a card as a new element in its lazy grid, and the badge was appended to the detached node. The badge now targets the current card element.
- Sub-line badges and links (status pill, ⚠, Open ↗ / Open →) drifted below plain items in tray rows; they now align on a single centered baseline.
- A single-source rescan showed a progress bar frozen at 0% until it snapped to 100%; it now animates an indeterminate bar.
- A deleted sync Gist self-heals (re-provisions on the next sync) instead of erroring.

## [1.7.0] - 2026-07-11

### Added
- Cross-device sync: your exclusions, pins, scan summaries, per-source probes, and manual matches sync across every seanime instance where you run the plugin, through one private GitHub Gist. Each map is its own file in the gist (`seanime-msu-summaries.json`, `-exclusions`, `-pins`, `-probes`, `-matches`) so no single file grows huge; the gist is auto-discovered by filename, so a second device finds it with no manual linking.
- Automatic conflict resolution: when two devices disagree, the newer per-record timestamp wins (last-writer-wins), and a delete newer than an edit sticks. There is no manual conflict prompt, ever. Custom-source entries sync correctly even though seanime assigns them a different local id per install — they're matched across devices by a stable `manifestId:localId` identity.
- GitHub sign-in, two ways: a **Connect GitHub** button in the tray's new Sync section (browser device-flow login — enter a short code at github.com/login/device, no token typed into seanime), or a `githubPat` config field for a Personal Access Token with the `gist` scope.
- Sync section in the tray with a **↻ Sync now** button (a single pull → merge → push round-trip) and last-synced status.
- Optional auto-sync: a silent sync when the tray opens (rate-limited), plus a scheduled background sync every `syncIntervalMinutes` when `autoSync` is on.

### Changed
- New config fields: `githubPat`, `autoSync` (default off), and `syncIntervalMinutes` (default 30). Added the `cron` permission scope and a GitHub network allow-list for the sync.

## [1.6.0] - 2026-07-11

### Added
- Manual-match metadata: when you manually match a manga to a provider series, the mapping (provider + mapped id) is recorded together with a per-install instance id identifying which machine set it — groundwork for cross-device sync and "matched on another device" warnings. Captured the moment the match panel shows its state, so an already-matched manga is recorded on open, not only when the mapping changes.
- Custom-source identity: during each scan (full list and per-manga "Scan this manga"), every custom-source entry's stable cross-instance identity (manifest id + provider-local id) is recorded to `$storage` with no extra network calls — the key a future sync uses to match the same manga across machines, where seanime assigns a different local id per install.

### Changed
- All stored data (exclusions, pins, scan summaries, per-source probes, manual matches) now carries a per-record `updatedAt` timestamp plus soft-delete tombstones — the schema foundation the upcoming cross-device sync builds on. No visible change to behavior.
- Renamed the internal `$storage` keys for consistency (`exclusions`, `summaries`, `pins`, `probes`, `matches`, `sources`, `instanceId`). Existing scan cache and exclusions re-initialize on the next scan.

## [1.5.0] - 2026-07-09

### Added
- Cancel button in the floating scan panel — stops a global, per-manga, or single-source scan; the "Cancelling…" state is reflected in the panel.
- Manga cover thumbnail in the scan panel; click it to open that manga's entry (or jump straight to its source detail when you're already on the entry / the tray is open).
- Per-manga "Clear exclusions" button in the source detail view (shown only when that manga has exclusions).
- Live ⏳ indicator on each source's rescan button while that provider is being fetched in the active scan.

### Changed
- Clear exclusions (global menu item and the new per-manga button) now also clears pins and re-discovers every source from scratch (global → force rescan; per-manga → rescan that manga), so auto-exclude re-runs cleanly instead of a stale pin suppressing it.
- Scan controls in the detail view are disabled while any scan is running, including a global scan on another manga.
- Scan panel restyled to match seanime's own UI (paper card, badge, action footer), with dark + light support.

### Fixed
- Sources with no match were mislabeled "error". seanime throws the same way for "no series matched" and a genuine fetch failure, so the thrown message is now inspected — a no-match reads as "no match", and only real fetch errors read as "error".
