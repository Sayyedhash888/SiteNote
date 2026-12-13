# Build plan

These milestones define the SiteNote V1 delivery and verification criteria.

## 1. Foundation and session access

Run the Cloudflare Worker on HTTPS with one durable SQLite database per review room. Keep the Node runtime available for local and self-hosted reviews. Define owner and guest credentials, session records, expiration and limits. Implement session creation for public HTTPS URLs and separate owner and guest links. Verify isolation, authorization, and restart persistence.

## 2. Direct preview and optional local bridge

Load the URL directly in a notebook iframe and explain embedding limitations. Build the one-line bridge flow with documented prerequisites, port validation, authenticated WebSocket relay registration, connection errors, and reconnect using the same session. Verify two simultaneous sessions using identical local ports and inspect network requests to verify isolation and preview routing.

## 3. Notebook and live feedback

Build the monochrome responsive workspace with custom SVGs, Browse and Marker modes, touch support, percentage-based stroke storage, note submission, and live WebSocket delivery. Add durable state, reconnect reconciliation, drafts, and access checks. Verify drawing on multiple viewport sizes and session isolation.

## 4. Snapshot and resolution loop

Implement DOM-first preview capture through the local relay or opted-in staging widget, browser tab capture when DOM capture is unavailable, preview-only cropping, WebP compression, file attachment, and cross-device comparison and download in the thread. Keep each note’s markup in an unsent draft when capture fails and support retry or manual attachment from the held view. Implement Open → Fixed → Approved and Fixed → Open with durable history, optimistic concurrency, role authorization, and idempotency. Write and run state transition tests for allowed, invalid, concurrent, and retried actions.

## 5. End-to-end readiness

Exercise both connection paths with a real embeddable site and the self-hosted relay from another device or network. Test framing failures, capture denial, offline and reconnect, missing bridge prerequisites, bad URLs, and storage failures. Verify preview HTTP routing, review metadata sync and shared WebP downloads, permission boundaries, keyboard and touch use, and a full mark → fix → Looks good review. Document deployment and any remaining limitations before presenting V1 as ready.

## Capture, staging widget, and storage

- Commit bounded WebPs with the note or fix and cache them in IndexedDB. Keep manual cropping and preserve access to old notes saved with markup alone.
- The MCP inbox supports durable per-note claims, TTL expiry, explicit release, and filtering by active claim status. Node and Workers share the same lease rules.
- Keep the MCP fix summary path. Attach evidence from the notebook browser before approval.
- Support the HTTPS staging widget, optional client invite expiry, and self-reported approval names.

## Earlier verification

- `npm test` covers transition permissions and versions, concurrent and retried writes, rollback when storage fails, persistence across restart, older reviews, and matching relay isolation with two active sessions on the same local port.
- Chromium browser checks exercised local bridge setup, navigation, binary images, disconnect and reconnect, and a full review including reopening and approval. A separate Chromium run loaded an embeddable public HTTPS site directly and completed touch feedback and approval. It also exercised a site that refused framing and a denied capture using the manual image workflow.
- A local HTTPS reverse proxy passed both WebSocket upgrades and recovered from a missing local port. Browser retry checks restored the confirmed snapshot and request ID after a failed save.
- Public iframes that opt in through the staging widget can capture automatically. Repeat the relay test from another device on the hosted Worker before opening it to reviewers.

