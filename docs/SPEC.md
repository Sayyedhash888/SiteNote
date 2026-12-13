# SiteNote V1 specification

## Product and scope

SiteNote is a hosted notebook where developers and clients review working websites. The developer connects a public preview URL or a local development server. The client opens a shareable link, browses the site, draws on the visible preview, and adds a note. The developer sees feedback live, marks an item fixed, and the client checks the updated site, views the shared before and after images when available, and confirms it with **Looks good**.

The notebook interface is monochrome black and white, with custom SVG icons, no emoji, and no orange or purple gradients. Support desktop and touch input, accessible controls, visible focus, and a text alternative for feedback.

This document defines the target V1. Existing demo code predates this specification and must be assessed against it during implementation.

## Architecture and traffic

- The notebook serves the UI, stores review data, and hosts the relay. A developer's bridge opens one authenticated outbound WebSocket to `/relay/:sessionId`. Hosted connections use WSS. The backend forwards HTTP requests under `/preview/:sessionId/` to the matching bridge. Each request has an ID so several assets can be loaded in parallel.
- The bridge requests the matching path on the selected `127.0.0.1` port and returns the response status, relevant headers, and body. Bodies use base64 in WebSocket messages to preserve bytes. The bridge removes upstream framing restrictions, rewrites common root-relative HTML and CSS references and redirects, and inserts the scroll helper into HTML. Preview traffic uses backend bandwidth. Public Live URL previews still load directly from their original host.
- Local Bridge redirects stay inside their own preview and configured loopback origin. Relative navigation and base URLs are resolved against the local page, including when parent segments reach the preview root. External links may open directly, but an external or different-port redirect is not relayed. The preview namespace limits forwarded cookies to that exact preview, and non-framing CSP directives remain in force.
- Hosted Local Bridge can carry development WebSockets for the private owner preview when the port-mode CLI opts in with `SITENOTE_BRIDGE_HMR=1`. The bridge connects only to the configured local port and recognized Vite, Next.js, or Webpack routes. Guest links, file previews, and the standalone HTTP relay do not gain development socket access. Frames are bounded text, and browser cookies, origins, and notebook credentials are not forwarded. When unsupported, the preview remains usable with manual refresh.
- Relayed documents run in a sandbox with an opaque origin. The backend withholds notebook credentials and forwards only server-set cookies previously scoped to that preview. The relay supports ordinary HTTP requests, forms, and binary assets. Upstream WebSocket upgrades, streaming responses, JavaScript cookie access, persistent browser origin storage, and arbitrary absolute URLs constructed by site code have compatibility limits.
- The relay buffers up to 4 MiB per request and 16 MiB per response and permits 32 concurrent requests per bridge. Requests time out after 20 seconds. The server cancels work when its caller disconnects and uses WebSocket heartbeats to detect dead bridges.
- Notebook updates use a separate WebSocket. In the Workers runtime, a SQLite-backed Durable Object owns each room’s review metadata and both WebSocket endpoints. In the Node runtime, SQLite persists all review metadata and relay connections are process-local. Bounded WebPs are stored in SQLite and cached by the browser in IndexedDB.
- The developer’s coding agent can connect to `/mcp` over Streamable HTTP. A personal API token from Home Settings grants access to the account’s notebook tools. A review owner credential grants access to that room’s review tools. The developer panel also provides a local stdio launcher.
- On the Cloudflare Worker, `/mcp` accepts the SiteNote personal API/agent token (`sn_agent_…`), legacy developer key (`sn_dev_…`), or notebook owner key. Prefer `Authorization: Bearer <token>`; `X-API-Key` and `?token=` are also accepted, in that order. Avoid putting credentials in URLs when the client can send a header, since URLs can be recorded in logs and history. Missing or invalid credentials return JSON with HTTP 401 and `WWW-Authenticate: Bearer`, not a sign-in page. For cross-origin browser MCP clients, configure the Worker variable `MCP_ALLOWED_ORIGINS` as a comma-separated list of exact trusted origins (for example, `https://mcp-client.example`). External browser clients must supply a token; Clerk cookies are not used across origins.

MCP agents can claim any Open managed-notebook note for a limited time; per-review claims still require an inbox entry. The room persists each claim atomically, excludes expired claims from inbox metadata, and accepts a claimed note’s MCP fix only from the current claimant. Claims do not change the note version. On an unclaimed managed note, an authorized developer key or personal API token can record the claim in transition history and mark the note Fixed in one write without leaving a lease. The developer credential authorizes forced release.

New managed leases bind the agent label to the authenticated credential, so the same label on a different credential cannot release or resolve the claim. `get_ai_inbox` still shows queued Open notes in queue order by default; it also accepts state, claim, priority/recency ordering, and bounded pagination within a notebook. Only the owner can set note priority. Replies can reference an existing reply in the same note. A fix can include an agent-reported verification outcome and summary; this is recorded in history and never replaces the real after snapshot required for guest approval.

## Starting a session

Choose **Zephyr** for client feedback and approval, or **Slate** for private developer notes and coding agent handoff. Both modes support all three preview sources and the developer’s MCP connection. Slate is private. The developer writes notes and takes the approval or reopening actions after checking the agent’s work. Approval requires a recorded after snapshot ID.

1. The developer chooses **Live URL**, **Localhost**, or **File / folder**. A Live URL must use public HTTPS. An installed staging widget supports on-page review. The iframe fallback requires the site to allow embedding.
2. Enter a running port for **Localhost**, or use the bridge setup in the owner review to choose a local file or static folder. The bridge uses Node.js and the backend URL, with no additional tunnel software. File and folder modes start a read-only server on an OS-assigned loopback port. The bridge relays source bytes on demand without uploading the source files to storage. Review snapshots use the existing snapshot storage.
3. The bridge authenticates with the owner key. Reviewers open their separate guest link, which grants access to that session's preview and notes. Keep both bearer links private according to their roles. Hosted access requires a publicly reachable HTTPS SiteNote deployment.
4. If the bridge stops, the review shows the preview as offline. Rerun the same command to reconnect without changing the review links or losing feedback.
5. The developer can end client access, which closes client sessions and revokes the client and relayed preview links. The developer link, bridge, and saved review history remain available. A new invitation uses a new client link and can expire in 1, 7, or 30 days. Expiry also blocks access to relay preview URLs issued to that invitation.

On capability links, a stale browser sign-in cookie does not block a valid client link or substitute for the managed notebook owner sign-in. An explicitly supplied invalid credential is not ignored; a bearer room key must match the key in a review API path. Browser mutations require an exact same-origin request unless a separately scoped interface, such as the configured staging widget, explicitly permits another origin.

The hosted Worker applies separate 60-second Cloudflare rate limits to room creation (20 anonymous or 60 per verified account), review writes (90), auth and link probes (120), Cloud Render (24), and preview requests (900). Creation and capture use a verified account when available; public traffic uses Cloudflare’s ingress IP, not a forwarded browser header or a share key. The Cloudflare limit is per location and approximate. Guest Cloud Render also keeps its durable six-per-minute room limit. Rate-limited responses return HTTP 429 with `Retry-After`.

Anonymous temporary Slate rooms have a one-hour lifetime. The optional Worker variable `TEMPORARY_ROOM_TTL_SECONDS` may shorten it (integer 1–3600; otherwise 3600). Notes and snapshots remain in memory. A Durable Object alarm closes the room and later removes its temporary storage after an equally long retry grace period. A request during that grace receives HTTP 410; an expired key never regains access. Saving the room into a signed-in account removes the expiry marker; the temporary cleanup never deletes a persisted notebook. Guest invitation expiry is independent of room expiry.

Use `--file` to share a single HTML, PDF, PNG, JPEG, WebP, or SVG file. Use `--dir` for a static site and its assets. Share a folder containing only files reviewers may access. The folder opens its `index.html` at the root. `--pick` opens the system file picker or asks for a path in the terminal. PDF pages render in order with the packaged PDF.js viewer. Image previews offer fit-to-screen and 100% zoom.

A downloaded `bridge.js` also runs directly. For example, `node bridge.js --dir ./dist OWNER_KEY NOTEBOOK_ORIGIN` shares a built static site. The numeric port syntax remains `node bridge.js PORT OWNER_KEY NOTEBOOK_ORIGIN`.

## Notebook and marking

The workspace contains a preview, Browse, Marker, and Text tools, and a thread of review items. Both participants see live session updates. The preview can be refreshed to load the developer's latest work.

- In **Browse**, the iframe receives pointer and keyboard input for normal navigation and scrolling. In **Marker**, a transparent drawing layer above the iframe accepts mouse, pen, and touch input, while the underlying page does not receive pointer events. Offer undo, clear, cancel, and a short text note. A note can be submitted without drawing for accessibility.
- Client links open with a full-viewport preview in Browse mode. On desktop, the original review bar includes **Shapes** and **Arrow** alongside the primary markup controls. **More drawing tools** gives access to selection, highlighter, eraser, comment pins, and laser. On phones, reviews opened from a client link keep the original **Browse**, **Mark**, **Text**, and **Notes** pill and display saved drawings on the preview. Zephyr and Slate keep draft edits in the current browser. Returning to **Browse** with a changed draft finalizes and shares it. A clean or fully undone draft is a silent no-op.
- Keep strokes and text in one normalized draft and render them again on tool changes and canvas resize. Store each submitted stroke point as a percentage of the visible preview viewport width and height, bounded from 0 to 100. Store viewport aspect ratio and dimensions as context, never raw pixel drawing coordinates. Render against the same aspect ratio where possible and label mismatches. Normalize at capture time so the saved drawing scales with its review image.
- The local bridge helper associates markup with a page path, element, and nearby content. Markup returns when the same content is visible, including when visitors return to a slide or tab that reuses the same elements. A saved note can jump to the page and scroll to the target when the relevant content is open. Reviewers may need to select the matching slide or tab if it has no URL of its own. Page paths omit query strings. A cross-origin preview without a helper uses the configured URL as its initial drawing route. The sketch and annotated before image remain available as references as the live page changes.
- A submitted item includes an ID, author role, note, percentage strokes, before snapshot metadata, creation timestamp, current state, and append-only transition history. The developer receives the saved item via WebSocket after the server commits it. A reconnect fetches the latest durable state and reconciles events by ID. Show offline, saving, saved, and error states. Retain unsent drafts locally when practical and never claim a failed submission is saved.
- Navigating or resizing must allow new markup while keeping earlier marks separate. Markup visible in the captured view is saved with its snapshot metadata and rendered as an overlay. Anchored marks may reappear in their original view, and untracked marks must stay off unrelated pages.
- A Live URL with the SiteNote widget tracks document scrolling and renders markup only on its saved route. With an active, cropped SiteNote tab share, an iframe without scroll tracking can use local preview stills to match recently marked content in Browse. Browsers with Element Capture isolate the preview from notebook overlays. Visual matches stay in the current tab and are hidden when the content cannot be identified. Notes retain the markup and any captured evidence.

### Cloud Render for Live URLs

The Worker checks the signed-in account's SQLite-backed registry for `capture_mode:{hostname}` with a seven-day expiration. On a miss, probe framing headers without cookies and revalidate redirect destinations. Use direct embedding unless blocked. Detect iframe errors, timeouts, accessible blank navigations and a `sitenote:frame-blocked` message from the target frame and origin. Cross-origin failures can remain silent. Keep the manual toolbar switch available.

For a public Live URL room, use Cloud Render first when configured, on desktop and mobile, once the reviewer explicitly permits the remote server to open that room’s URL. Remember the choice for that room in session storage. Without consent, do not send render or framing-probe requests; offer supported local capture or manual attachment. Convert the returned image to WebP before attaching it. Guest requests use the active invitation as a bearer credential, must match the room URL and final landing URL exactly, and return only image data. The room allows one in-flight render and six attempts per rolling minute. A fresh render does not carry browser state. Confirm that it matches the marked view before attaching it.

The viewer uses a room-scoped IndexedDB key containing the normalized URL and requested dimensions. Map element boxes against the full page. Store the original full-page percentage point and selector, role, name and tag in the note pin. Scale the page dimensions proportionally for the existing 10,000-unit viewport limit. Keep images and raw diagnostic lists out of room metadata. A fresh retry bypasses both caches.

## Before and after snapshots

Select **Share note** from the draft controls or return to **Browse** to share a changed draft. SiteNote flushes inline input and uses Cloud Render for eligible Live URLs. For local previews or installations without Cloud Render, try the relay or staging helper first. On supported desktop browsers, choose the SiteNote tab if asked for browser pixels. SiteNote crops to the preview, takes one still on demand, and composites that note’s vector markup at the captured resolution within the WebP limits. The local tab capture track can be reused while the review is open. Closing the review or stopping tab sharing ends capture. Shared views without scroll tracking stay frozen after **Share note** until the reviewer chooses **Browse**. **Locate pin** opens that note’s saved evidence.

If capture fails, keep the note and marks as an unsent draft. Retry on the same preview, or use **Add screenshot** to attach a screenshot of that view before sharing. This is the fallback for mobile and other browsers without tab capture when a localhost preview cannot be captured by the helper.

Closing or hiding a dirty review retains its draft locally. A frozen Browse commit keeps its ID across offline retries and shares through the authenticated room. The staging widget captures when submitting and retains feedback if capture fails.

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

The developer can copy a **Review fixes** link from the invite dialog. It uses the current client invitation and opens a queue of fixed notes with a stored after image. The client compares one fix at a time, approves it or requests more work, and sees a summary of the decisions. Reloading the tab resumes the queue.

## Edge cases and acceptance

- A preview blocks iframe embedding, redirects to another origin, requires login, or breaks due to third-party cookies. Explain the possible limitation and allow opening the URL separately. Keep the interactive iframe subject to the site's policy. When configured, signed-in owners can use a separate Cloud Render still from the browser service. Never serve the remote site's executable document from the notebook origin.
- If the bridge disconnects or the local port is unavailable, show an offline or upstream error and preserve the session history.
- Viewports differ, the page scrolls or changes between capture and review, or a mark is off-screen. Show the immutable before snapshot with its marks at the original aspect ratio when the image is available. Otherwise show the saved markup in a compact sketch, or a single notice for a text-only note.
- When capture cannot produce WebP, the unsent draft retains its own markup. If the site blocks embedding, attach a screenshot of the page opened separately.
- A reviewer disconnects or simultaneous transitions occur. Resync on reconnect, retain committed data, enforce state versioning, and report rejected stale actions.
- A session URL is malformed, points to HTTP, or is inaccessible. Validate the URL without fetching at creation. For Cloud Render on public HTTPS sites, the authenticated Worker can check framing headers and request an isolated full-page capture. Explain that availability and frame compatibility are browser-dependent.
- Two sessions with the same local port stay isolated. Their review data, credentials, and owner actions stay in their own sessions.
- End-to-end acceptance covers both URL and local bridge paths, live mark delivery, cross-device snapshot storage and comparison, Open → Fixed → Approved, rejection and reopening, reconnect, permissions, and verification that local requests reach only their authenticated bridge and live URL requests go directly to the target.
