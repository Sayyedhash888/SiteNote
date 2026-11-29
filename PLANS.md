# Build plan

These milestones define the SiteNote V1 delivery and verification criteria.

## 1. Foundation and session access

Confirm the Node.js, Express, and WebSocket application can run behind HTTPS with durable hosted storage. Define owner and guest credentials, session records, expiration and limits. Implement session creation for public HTTPS URLs and separate owner and guest links. Verify isolation, authorization, and restart persistence.

## 2. Direct preview and optional local bridge

Load the URL directly in a notebook iframe and explain embedding limitations. Build the one-line bridge flow with documented prerequisites, port validation, authenticated WebSocket relay registration, connection errors, and reconnect using the same session. Verify two simultaneous sessions using identical local ports and inspect network requests to verify isolation and preview routing.

## 3. Notebook and live feedback

Build the monochrome responsive workspace with custom SVGs, Browse and Marker modes, touch support, percentage-based stroke storage, note submission, and live WebSocket delivery. Add durable state, reconnect reconciliation, drafts, and access checks. Verify drawing on multiple viewport sizes and session isolation.

## 4. Snapshot and resolution loop

Implement browser-consented capture, preview-only cropping, WebP compression, manual upload fallback, and before/after comparison in the thread. Implement Open → Fixed → Approved and Fixed → Open with durable history, optimistic concurrency, role authorization, and idempotency. Write and run state transition tests for allowed, invalid, concurrent, and retried actions.

## 5. End-to-end readiness

Exercise both connection paths with a real embeddable site and the self-hosted relay from another device or network. Test framing failures, capture denial, offline and reconnect, missing bridge prerequisites, bad URLs, and storage failures. Verify preview HTTP routing and JSON/WebP review transfers, permission boundaries, keyboard and touch use, and a full mark → fix → Looks good review. Document deployment and any remaining limitations before presenting V1 as ready.

## Capture, staging widget, and storage upgrade

- Keep local previews in the existing isolated relay. Save a local or widget note and its bounded WebP in one submission when capture succeeds. Label missing evidence and retain manual cropping.
- Replay an anchored local preview in fresh Chromium when the MCP caller requests after evidence. Keep approval blocked if capture cannot confirm the view.
- Add the HTTPS staging widget, optional client invite expiry, and self-reported approval names. Migrate legacy sessions and WebPs to SQLite in one transaction.

## Earlier verification

- `npm test` covers transition permissions and versions, concurrent and retried writes, rollback when storage fails, persistence across restart, older reviews, and matching relay isolation with two active sessions on the same local port.
- Chromium browser checks exercised local bridge setup, navigation, binary images, disconnect and reconnect, and a full review including reopening and approval. A separate Chromium run loaded an embeddable public HTTPS site directly and completed touch feedback and approval. It also exercised a site that refused framing and a denied capture using the manual image workflow.
- A local HTTPS reverse proxy passed both WebSocket upgrades and recovered from a missing local port. Browser retry checks restored the confirmed snapshot and request ID after a failed save.
- Headless Chromium did not return a usable frame from automatic capture of the public preview. Verify the real tab picker in a visible browser and repeat the relay test from another device before opening a hosted installation to reviewers.

