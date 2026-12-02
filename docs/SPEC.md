# SiteNote V1 specification

## Product and scope

SiteNote is a hosted review notebook for a developer and a client reviewing a working website. The developer connects a public preview URL or a local development server. The client opens a shareable link, browses the site, draws on the visible preview, and adds a note. The developer sees feedback live, marks an item fixed, and the client checks the updated site, views the shared before and after images when available, and confirms it with **Looks good**.

The notebook interface is monochrome black and white, with custom SVG icons, no emoji, and no orange or purple gradients. Support desktop and touch input, accessible controls, visible focus, and a text alternative for feedback.

This document defines the target V1. Existing demo code predates this specification and must be assessed against it during implementation.

## Architecture and traffic

- The notebook serves the UI, stores review data, and hosts the relay. A developer's bridge opens one authenticated outbound WebSocket to `/relay/:sessionId`. Hosted connections use WSS. The backend forwards HTTP requests under `/preview/:sessionId/` to the matching bridge. Each request has an ID so several assets can be loaded in parallel.
- The bridge requests the matching path on the selected `127.0.0.1` port and returns the response status, relevant headers, and body. Bodies use base64 in WebSocket messages to preserve bytes. The bridge removes upstream framing restrictions, rewrites common root-relative HTML and CSS references and redirects, and inserts the scroll helper into HTML. Preview traffic uses backend bandwidth. Public Live URL previews still load directly from their original host.
- Relayed documents run in a sandbox with an opaque origin. The backend withholds notebook credentials and upstream cookies from relay traffic. The demo supports ordinary HTTP requests, forms, and binary assets. Upstream WebSocket upgrades, streaming responses, applications requiring cookies or browser origin storage, and arbitrary absolute URLs constructed by site code have compatibility limits.
- The relay buffers up to 4 MiB per request and 16 MiB per response and permits 32 concurrent requests per bridge. Requests time out after 20 seconds. The server cancels work when its caller disconnects and uses WebSocket heartbeats to detect dead bridges.
- Notebook updates use a separate WebSocket. In the Workers runtime, a SQLite-backed Durable Object owns each room’s review metadata and both WebSocket endpoints. In the Node runtime, SQLite persists all review metadata and relay connections are process-local. Bounded WebPs are stored in SQLite and cached by the browser in IndexedDB.
- The developer’s coding agent can connect to `/mcp` over Streamable HTTP. The endpoint requires an owner credential for each request and uses that room’s review tools. The developer panel generates the remote config and provides a local stdio fallback.

MCP agents can claim queued Open notes for a limited time. The room persists each claim atomically, excludes expired claims from inbox metadata, and accepts a claimed note’s MCP fix only from the current claimant. Claims do not change the note version. The developer credential authorizes claims and forced release.

## Starting a session

Choose **Client Review** for client feedback and approval, or **Flight Deck** for private developer notes and coding agent handoff. Both modes support all three preview sources and the developer’s MCP connection. Flight Deck issues no client link. The developer writes notes and takes the approval or reopening actions after checking the agent’s work. Approval requires a recorded after snapshot ID.

1. The developer chooses **Live URL**, **Localhost**, or **File / folder**. A Live URL must use public HTTPS. An installed staging widget supports on-page review. The iframe fallback requires the site to allow embedding.
2. Enter a running port for **Localhost**, or use the bridge setup in the owner review to choose a local file or static folder. The bridge uses Node.js and the backend URL, with no additional tunnel software. File and folder modes start a read-only server on an OS-assigned loopback port. The bridge relays source bytes on demand without uploading the source files to storage. Review snapshots use the existing snapshot storage.
3. The bridge authenticates with the owner key. Reviewers open their separate guest link, which grants access to that session's preview and notes. Keep both bearer links private according to their roles. Hosted access requires a publicly reachable HTTPS SiteNote deployment.
4. If the bridge stops, the review shows the preview as offline. Rerun the same command to reconnect without changing the review links or losing feedback.
5. The developer can end client access, which closes client sessions and revokes the client and relayed preview links. The developer link, bridge, and saved review history remain available. A new invitation uses a new client link and can expire in 1, 7, or 30 days. Expiry also blocks access to relay preview URLs issued to that invitation.

Use `--file` to share a single HTML, PDF, PNG, JPEG, WebP, or SVG file. Use `--dir` for a static site and its assets. Share a folder containing only files reviewers may access. The folder opens its `index.html` at the root. `--pick` opens the system file picker or asks for a path in the terminal. PDF pages render in order with the packaged PDF.js viewer. Image previews offer fit-to-screen and 100% zoom.

A downloaded `bridge.js` also runs directly. For example, `node bridge.js --dir ./dist OWNER_KEY NOTEBOOK_ORIGIN` shares a built static site. The numeric port syntax remains `node bridge.js PORT OWNER_KEY NOTEBOOK_ORIGIN`.

## Notebook and marking

The workspace contains a preview, Browse, Marker, and Text tools, and a thread of review items. Both participants see live session updates. The preview can be refreshed to load the developer's latest work.

- In **Browse**, the iframe receives pointer and keyboard input for normal navigation and scrolling. In **Marker**, a transparent drawing layer above the iframe accepts mouse, pen, and touch input, while the underlying page does not receive pointer events. Offer undo, clear, cancel, and a short text note. A note can be submitted without drawing for accessibility.
- Client links open with a full-viewport preview in Browse mode. The floating controls switch between Browse, Mark, and Text and open saved notes in a drawer or bottom sheet. The first stroke or nonempty text placement starts a batch. When the browser supports Live URL capture, the client chooses when to save. Other reviews use a 20-second timer, extended while the client draws or types, or save right away when switching back to Browse. Undo discards the current batch. Browsing alone sends no note.
- Keep strokes and text in one normalized draft and render them again on tool changes and canvas resize. Store each submitted stroke point as a percentage of the visible preview viewport width and height, bounded from 0 to 100. Store viewport aspect ratio and dimensions as context, never raw pixel drawing coordinates. Render against the same aspect ratio where possible and label mismatches. Normalize at capture time so the saved drawing scales with its review image.
- The local bridge helper associates markup with a page path, element, and nearby content. Markup returns when the same content is visible, including when visitors return to a slide or tab that reuses the same elements. The live draft card and saved note can jump to the page and scroll to the target when the relevant content is open. Reviewers may need to select the matching slide or tab if it has no URL of its own. Page paths omit query strings. For public URL previews, previews that block the helper, older anchors without content identity, or elements that can no longer be located, reviewers use the sketch or annotated before image as their reference. The before image stays fixed as the live page changes.
- A submitted item includes an ID, author role, note, percentage strokes, optional before snapshot metadata, creation timestamp, current state, and append-only transition history. The developer receives the saved item via WebSocket after the server commits it. A reconnect fetches the latest durable state and reconciles events by ID. Show offline, saving, saved, and error states. Retain unsent drafts locally when practical and never claim a failed submission is saved.
- Navigating or resizing must allow new markup while keeping earlier marks separate. Markup visible in the captured view is saved with its snapshot metadata and rendered as an overlay. Anchored marks may reappear in their original view, and untracked marks must stay off unrelated pages.

## Before and after snapshots

In the owner’s local review, **Add note** starts capturing the visible preview. **Send note** can retry capture or start it when needed. The staging widget captures when sending. In public iframe reviews, **Capture preview** and **Save with snapshot** ask the reviewer to select the current SiteNote tab in a compatible desktop browser. SiteNote verifies the selected tab, restricts capture to the preview iframe, takes one still, and stops all capture tracks. Screen and window selections are rejected. The browser compresses the WebP to at most 1280 pixels per side and 120 KiB. Owners can choose and crop an image when capture is unavailable. SiteNote sends the still WebP through the authenticated review room.

The client link captures available local evidence when a mark is made, before the reviewer moves away. A batch spanning several captured views uses one WebP with the views arranged as a grid. On a Live URL with browser capture available, switching to Browse or selecting **Save with snapshot** asks to share the preview; **Save without snapshot** appears if capture fails or is denied. Denying permission keeps the draft available. Failed local captures and unsupported browsers can save markup without an image. The client attempts an immediate save when the tab closes. Timed batches also attempt to save when the tab is hidden. The browser can keep small requests running after close. An interrupted save can retry with the same operation ID while that tab's recovery data remains available.

The staging widget records the page path and element location. Its script tag uses a public identifier. Submitting requires a separate guest credential and the configured staging origin.

Before and after images are committed with their note or transition. The notebook retrieves a WebP through `/api/rooms/:roomId/snapshots/:snapshotId` using the current owner or guest bearer credential. The browser caches the file in IndexedDB and offers **Download WebP**. When older metadata has no stored file, the UI shows the available markup.

For after evidence, the developer captures the visible local preview or selects and crops a file in the notebook. Dev MCP can record a fix summary and defer evidence.

## Item state machine

| Current | Action | Actor | Next | Required effect |
| --- | --- | --- | --- | --- |
| Open | Mark fixed | Owner | Fixed | Commit the transition and after WebP atomically. Dev MCP may record a summary and defer evidence. |
| Fixed, awaiting evidence | Attach after snapshot | Owner | Fixed | Commit the WebP at the current version and enable approval. |
| Fixed | Looks good | Guest | Approved | Record approval against the current after image and timestamp |
| Fixed | Needs more work | Guest | Open | Record the feedback and retain prior snapshot references and history |

New submitted items start Open. Approved is terminal in V1. Further changes use a new note. Store every transition and snapshot metadata version, including who acted and when. Enforce role, current state, and expected version on the server. Reject invalid or stale transitions with the latest state so concurrent requests and retries cannot silently overwrite a decision. Use idempotency IDs for submitted writes and broadcast only committed changes. A guest approval records a self-reported name. The notebook does not verify the reviewer’s identity.

## Edge cases and acceptance

- A preview blocks iframe embedding, redirects to another origin, requires login, or breaks due to third-party cookies. Explain the possible limitation and allow opening the URL separately. Do not bypass its policy or proxy it.
- If the bridge disconnects or the local port is unavailable, show an offline or upstream error and preserve the session history.
- Viewports differ, the page scrolls or changes between capture and review, or a mark is off-screen. Show the immutable before snapshot with its marks at the original aspect ratio when the image is available. Otherwise show the saved markup in a compact sketch, or a single notice for a text-only note.
- When DOM capture cannot produce WebP, the note can be saved with markup and no before image. Keep work as a draft if saving fails, and offer manual crop and conversion. Commit the compressed file with its metadata.
- A reviewer disconnects or simultaneous transitions occur. Resync on reconnect, retain committed data, enforce state versioning, and report rejected stale actions.
- A session URL is malformed, points to HTTP, or is inaccessible. Validate the URL without server-side fetching. Explain that availability and frame compatibility are browser-dependent.
- Two sessions with the same local port stay isolated. Their review data, credentials, and owner actions stay in their own sessions.
- End-to-end acceptance covers both URL and local bridge paths, live mark delivery, cross-device snapshot storage and comparison, Open → Fixed → Approved, rejection and reopening, reconnect, permissions, and verification that local requests reach only their authenticated bridge and live URL requests go directly to the target.
