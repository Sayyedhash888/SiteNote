# Changelog

## 0.6.0 - 2026-12-22

- Local Bridge prepares a screenshot on the first mark and lets you browse while the note saves. Clearing the last edit also clears the prepared screenshot.
- Recover failed notes on their original page. A damaged browser record no longer blocks later notes, and display errors after a successful save no longer trigger another upload.
- Keep review tools and notes accessible on compact screens and after rotating a phone.
- Enable development updates through Local Bridge for owner previews with `SITENOTE_BRIDGE_HMR=1`.
- Coding agents can inspect cropped evidence, filter the inbox, and record verification results. New claims are tied to the credential that made them.

## 0.5.0 - 2026-12-12

- Signed-in owners can use Cloud Render for full-page Live URL snapshots. SiteNote checks framing headers and remembers blocked hosts for seven days.
- Pin elements by selector, role and name. The original point and bounded WebP travel with the review note.
- Inspect capture quality and diagnostic signals, reveal raw logs on demand, or retry without cached data.

## 0.4.9 - 2026-12-12

- Verify Before/After capture through Local Bridge, approved capture-enabled previews, and supported desktop tab sharing.
- Reconnect an approved page capture helper that loads after the preview. Keep phone draft text visible above the keyboard.
- Plain cross-origin phone previews can still save and reopen pins and markup. Show **Draft · No snapshot** before sharing when the browser cannot capture the page.

## 0.4.6 - 2026-12-04

- Live URL marks follow the matching content in Browse during a supported tab share. If SiteNote cannot match the first marked view after sharing starts, it keeps that view visible until you choose **Browse** again.
- Home Settings brings together the Streamable HTTP endpoint, one-click MCP config copying, personal API tokens, and browser-local notebook defaults.
- The account MCP server can create and list notebooks, add and read notes, mark notes fixed, and retrieve current client links. Every tool declares its read-only and destructive hints.

## 0.4.5 - 2026-12-03

- Share keeps annotations on their original preview until you return to Browse. Open the note or select **Locate pin** to see its own saved evidence.
- SiteNote tries DOM capture first, then captures one still from the selected SiteNote tab when needed. Browser capture preserves the rendered page and composites the annotations into a WebP.
- If capture fails, the note retains its own sketch. Select **Retry capture** while the original view is held to add the image to that note.

## 0.4.4 - 2026-12-03

- Sharing a note automatically tries to capture the preview through the Local Bridge or an opted-in staging widget. Notes still share with their markup when capture is unavailable. An optional screenshot can be added from **Draft options**.
- The mobile developer view has a compact header, a taller preview, and touch-friendly controls. Recovered draft actions dock below the preview.
- The temporary notebook notice can be dismissed until the page reloads.
- The signed-out homepage skips Clerk startup when there is no sign-in route or existing session to check.
- Text can be dragged in Text mode, including by a move handle while typing. Saved Live URL drawings stay in Notes when the preview cannot track their page position.
- Notes with drawings show their own saved sketch when automatic preview capture is unavailable.

## 0.4.3 - 2026-12-03

- Added Clerk sign-in and account-synced notebooks, with guest access through review invitations.
- Added a way to link sign-in methods for the same notebook library and recover notebooks saved with a Developer Key.
- Temporary private notebooks can be saved to an account or moved into a shareable notebook after signing in.
- Added public privacy and terms pages, and preserved Clerk dashboard variables during Worker deployments.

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

## 0.3.7 - 2026-11-30

- Made client text editing, live draft updates, and countdowns lighter on mobile.
- Hardened the cross-platform Local Bridge launcher after the release.

## 0.3.6 - 2026-11-30

- Added timed saves for client marks, owner settings, and Local Bridge support for a server, file, or static folder.
- Used a session-scoped proxy for Live URL previews at this stage; version 0.4.0 changed Live URLs to load directly.
- Added DOM context and on-demand MCP snapshots during the preceding development work.

## 0.3.5 - 2026-11-29

- Commit `2992c31` introduced Cloudflare Workers, SQLite-backed Durable Objects for review rooms, and the hosted preview relay.

## 0.3.0 - 2026-11-29

- Early Checkpoint 2, commit `ada3ad3` and tag `early-checkpoint-2`, included the SiteNote review workflow, local bridge, annotations, snapshots, and MCP integration.

## 0.2.0 - 2026-11-29

- Commit `d03ab4d` implemented the SiteNote review workflow, including text annotations, review exports, and MCP integration.

## 0.1.0 - 2026-11-28

- Early stage 1, commit `360b2df`, captured the initial ScopeShield notebook, relay, review workflow, and tests. The project was subsequently renamed SiteNote.

## Other checkpoints

- **Pre-0.3.8 rollback point** (2026-11-30): `safepoint/pre-v0.3.8-phase1`, at commit `9c76365`, after the bridge launcher improvements.
