# Changelog

## 0.4.2 - 2026-12-02

### Added

- A **Review fixes** link opens a queue of fixes with saved after images. Clients compare each pair, approve or reopen the fix, and see a decision summary. Reloading the same tab resumes the queue.
- **Share note** gives reviewers a visible way to submit a draft. Switching to **Browse** still shares a changed draft.

### Improved

- Developer notes dock beside the preview on wide screens. Reply forms open on demand, and the invite dialog explains which link to send at each stage.
- The mobile toolbar takes less space, and fix comparisons show **Before** and **After** side by side.
- Notes show snapshot thumbnails with direct access to the full comparison. The README is shorter, with separate guides for the product, setup, and MCP.

### Fixed

- New browser notes keep the draft private until a before image is ready. The note and its WebP commit together. Fixes likewise save their after image with the decision to mark them fixed.
- PDF and image viewer pixels appear in snapshots. Saved phone markup on Live URL previews returns after reload at a matching viewport.
- Concurrent Worker builds publish complete bridge and browser bundles. The build skips unchanged files to reduce write contention on Windows.

## 0.4.1

- Added saved notebooks, **Developer Key / Sync**, cross-device restore, and import of older notebook links.
- Added seven-day client invitations for managed notebooks, along with extension, regeneration, and session history.
- Added a persistent canvas with desktop drawing tools and a compact client toolbar on phones.
- Added visual matching and deduplicated WebP storage for managed notebook evidence.

## 0.4.0

- Live URL previews load from their original site. Compatible desktop browsers can capture a still of the embedded preview.

## 0.3.9

- Owner Settings shows the running server version. Reviews opened from client links gained a touch toolbar, a keyboard-aware notes panel, and offline connection status.

## 0.3.8

- The MCP inbox gained durable claims, expiration, release, and claim filters.
- Local Bridge gained support for quoted, shell-escaped, home-relative, and `file://` paths. Folder previews exclude Finder metadata.
- Snapshot capture skips offscreen image assets and allows more time for cold renders.
