# SiteNote V1 specification

## Product and scope

SiteNote is a hosted review notebook for a developer and a client reviewing a working website. The developer connects a public preview URL or a local development server. The client opens a shareable link, browses the site, draws on the visible preview, and adds a note. The developer sees feedback live, marks an item fixed, and the client reviews the before and after images and confirms it with **Looks good**.

The notebook interface is monochrome black and white, with custom SVG icons, no emoji, and no orange or purple gradients. Support desktop and touch input, accessible controls, visible focus, and a text alternative for feedback.

This document defines the target V1. Existing demo code predates this specification and must be assessed against it during implementation.

## Architecture and traffic

- The notebook serves the UI, stores review data, and hosts the relay. A developer's bridge opens one authenticated outbound WebSocket to `/relay/:sessionId`. Hosted connections use WSS. The backend forwards HTTP requests under `/preview/:sessionId/` to the matching bridge. Each request has an ID so several assets can be loaded in parallel.
- The bridge requests the matching path on the selected `127.0.0.1` port and returns the response status, relevant headers, and body. Bodies use base64 in WebSocket messages to preserve bytes. The bridge removes upstream framing restrictions, rewrites common root-relative HTML and CSS references and redirects, and inserts the scroll helper into HTML. Preview traffic uses backend bandwidth. Public Live URL previews still load directly from their original host.
- Relayed documents run in a sandbox with an opaque origin. The backend withholds notebook credentials and upstream cookies from relay traffic. The demo supports ordinary HTTP requests, forms, and binary assets. Upstream WebSocket upgrades, streaming responses, applications requiring cookies or browser origin storage, and arbitrary absolute URLs constructed by site code have compatibility limits.
- The relay buffers up to 4 MiB per request and 16 MiB per response and permits 32 concurrent requests per bridge. Requests time out after 20 seconds. The server cancels work when its caller disconnects and uses WebSocket heartbeats to detect dead bridges.
- Notebook updates use a separate WebSocket. The SQLite store persists review keys, notes, and WebP evidence in one database. Existing JSON and WebPs migrate once on startup. Relay connections are process-local. A multi-instance deployment needs shared relay routing and durable storage.

## Starting a session

Choose **Client Review** for client feedback and approval, or **Flight Deck** for private developer notes and coding agent handoff. Both modes support either preview source and the developer’s MCP connection. Flight Deck issues no client link. The developer writes notes and takes the approval or reopening actions after checking the agent’s work. Approval still requires an after snapshot.

1. The developer chooses **Live URL** or **Local project**. A Live URL must use public HTTPS. An installed staging widget supports on-page review. The iframe fallback requires the site to allow embedding.
2. For a local project, keep the website running, enter its port, and run the command from the owner review. The bridge uses Node.js and the backend URL, with no additional tunnel software.
3. The bridge authenticates with the owner key. Reviewers open their separate guest link, which grants access to that session's preview and notes. Keep both bearer links private according to their roles. Hosted access requires a publicly reachable HTTPS SiteNote deployment.
4. If the bridge stops, the review shows the preview as offline. Rerun the same command to reconnect without changing the review links or losing feedback.
5. The developer can end client access, which closes client sessions and revokes the client and relayed preview links. The developer link, bridge, and saved review history remain available. A new invitation uses a new client link and can expire in 1, 7, or 30 days. Expiry also blocks access to relay preview URLs issued to that invitation.

## Notebook and marking

The workspace contains a preview, a Browse/Marker switch, and a thread of review items. Both participants see live session updates. The preview can be refreshed to load the developer's latest work.

- In **Browse**, the iframe receives pointer and keyboard input for normal navigation and scrolling. In **Marker**, a transparent drawing layer above the iframe accepts mouse, pen, and touch input, while the underlying page does not receive pointer events. Offer undo, clear, cancel, and a short text note. A note can be submitted without drawing for accessibility.
- Store each stroke point as a percentage of the visible preview viewport width and height, bounded from 0 to 100. Store viewport aspect ratio and dimensions as context, never raw pixel drawing coordinates. Render against the same aspect ratio where possible and label mismatches. Normalize at capture time so the saved drawing scales with its review image.
- The local bridge helper associates markup with a page path, element, and nearby content. Markup returns when the same content is visible, including when visitors return to a slide or tab that reuses the same elements. The live draft card and saved note can jump to the page and scroll to the target when the relevant content is open. Reviewers may need to select the matching slide or tab if it has no URL of its own. Page paths omit query strings. For public URL previews, previews that block the helper, older anchors without content identity, or elements that can no longer be located, reviewers use the sketch or annotated before image as their reference. The before image stays fixed as the live page changes.
- A submitted item includes an ID, author role, note, percentage strokes, an optional before WebP snapshot, creation timestamp, current state, and append-only transition history. The developer receives the saved item via WebSocket after the server commits it. A reconnect fetches the latest durable state and reconciles events by ID. Show offline, saving, saved, and error states. Retain unsent drafts locally when practical and never claim a failed submission is saved.
- Navigating or resizing must allow new markup while keeping earlier marks separate. A new snapshot includes markup visible in that view. Anchored marks may reappear in their original view, and untracked marks must stay off unrelated pages.

## Before and after snapshots

Selecting **Send note** from a local preview or staging widget attempts to capture the page DOM at the current viewport and upload a bounded, cropped WebP. It saves the review note and marks even if the image is unavailable. The notebook labels missing evidence and offers manual image upload with client-side crop, confirmation, and WebP conversion. The public iframe remains cross-origin and uses the manual path when evidence is needed. No screen or tab sharing is used.

The staging widget records the page path and element location when a reviewer marks an element. Its script tag uses a public identifier. Submitting requires a separate guest credential and a request from the configured staging origin.

For after evidence, the developer can capture the visible local preview or attach a cropped image. Dev MCP can request a replay of the saved local page, viewport, and anchor. This uses a fresh Chromium context through the authenticated relay and can fail when login, redirects, outside resources, or a matching anchor are needed. Replayed evidence is labeled in the activity log. A failed replay can record the fix summary and defer after evidence. Approval still requires a saved after WebP.

## Item state machine

| Current | Action | Actor | Next | Required effect |
| --- | --- | --- | --- | --- |
| Open | Mark fixed | Owner | Fixed | Commit the transition and after WebP atomically. Dev MCP may record a summary and defer evidence. |
| Fixed, awaiting evidence | Attach after snapshot | Owner | Fixed | Commit the evidence at the current version and enable approval. |
| Fixed | Looks good | Guest | Approved | Record approval against the current after image and timestamp |
| Fixed | Needs more work | Guest | Open | Record the feedback and retain prior snapshots and history |

New submitted items start Open. Approved is terminal in V1. Further changes use a new note. Store every transition and snapshot version, including who acted and when. Enforce role, current state, and expected version on the server. Reject invalid or stale transitions with the latest state so concurrent requests and retries cannot silently overwrite a decision. Use idempotency IDs for submitted writes and broadcast only committed changes. A guest approval records a self-reported name. The notebook does not verify the reviewer’s identity.

## Edge cases and acceptance

- A preview blocks iframe embedding, redirects to another origin, requires login, or breaks due to third-party cookies. Explain the possible limitation and allow opening the URL separately. Do not bypass its policy or proxy it.
- If the bridge disconnects or the local port is unavailable, show an offline or upstream error and preserve the session history.
- Viewports differ, the page scrolls or changes between capture and review, or a mark is off-screen. Show the immutable before snapshot with its marks, preserve its aspect ratio, and do not pretend its coordinates attach to a live DOM element.
- When DOM capture cannot produce WebP, the note can be saved with markup and no before image. Keep work as a draft if saving fails, and offer manual crop and conversion. Record no successful snapshot until it is committed.
- A reviewer disconnects or simultaneous transitions occur. Resync on reconnect, retain committed data, enforce state versioning, and report rejected stale actions.
- A session URL is malformed, points to HTTP, or is inaccessible. Validate the URL without server-side fetching. Explain that availability and frame compatibility are browser-dependent.
- Two sessions with the same local port stay isolated. Their JSON, WebPs, guest links, and owner actions never cross sessions.
- End-to-end acceptance covers both URL and local bridge paths, live mark delivery, snapshot upload and comparison, Open → Fixed → Approved, rejection and reopening, reconnect, permissions, and verification that local requests reach only their authenticated bridge and live URL requests go directly to the target.
