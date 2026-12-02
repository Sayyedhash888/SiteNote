# SiteNote

SiteNote is a shared website review notebook for developers and clients. Share a working preview, leave feedback directly on the page, and review fixes with before-and-after snapshots. Client Review has separate developer and client links. Flight Deck is private to the developer and their coding agent.

Use the hosted notebook at [sitenote.dpdns.org](https://sitenote.dpdns.org/).

## Version 0.4.1

- The Worker landing page lists saved notebooks and matches typed project names and preview sources. **Developer Key / Sync** restores the list on another device. Opening a legacy developer URL imports that notebook while keeping its notes and evidence.
- A Client Review link lasts seven days. Resuming the notebook keeps the same link. **Extend +7 days** preserves it, and **Regenerate link** immediately ends access through the previous link.
- Session History includes route and viewport context, cropped thumbnails, and the original annotated view. A direct cross-origin preview needs user-consented tab capture for a visual comparison. Relayed sites can try DOM and visual matching as they render.
- The Worker stores context and crop WebPs as deduplicated SQLite BLOBs and retries uploads separately from text. File / folder previews use the local bridge, including after a browser re-grants access to a remembered folder.
- SiteNote on port 3000 remembers owner links opened in the current browser. Use the arrow next to **Project name** to resume a notebook. The full drawing toolbar is available in desktop reviews, and phones keep the familiar client pill.

## Version 0.4.0

- Live URLs load directly from the original site. Desktop Chrome and Edge can save a still of the embedded preview with a note.

## Version 0.3.9

- Owner Settings shows the version running on the connected SiteNote server.
- Client reviews use a compact touch toolbar, a keyboard-aware notes sheet, and visible connection status when offline.

## Version 0.3.8

- The MCP inbox supports durable claims, expiration, release, and filtering by claim status.
- Local Bridge accepts quoted paths, macOS shell escapes, file URLs, and home-relative paths. Folder previews exclude Finder metadata.
- Gallery snapshots skip offscreen image assets and give cold captures more time to finish.

## Run locally

Use Node.js 22.13 or newer for the notebook server.

```sh
npm install
npm start
```

Open [SiteNote on localhost](http://localhost:3000). This is the only SiteNote server you need for local use. Enter a project name and choose a preview source. With **Localhost**, the website being reviewed still runs on its own port.

| Preview source | How it works |
| --- | --- |
| **Live URL** | Enter a public HTTPS URL. The browser opens it directly in the preview. Sites control whether they can be embedded. |
| **Localhost** | Enter the port of a running local server and use the terminal bridge to connect it to the review. |
| **File / folder** | Create the notebook, then use bridge setup to pick a local file or enter a path to a file or static folder. |

After creating the review, bookmark the developer page. Select **Invite client** → **Copy client link** to share client access. To invite someone outside your computer, open the review on a SiteNote deployment they can reach over HTTPS.

Use **Invite client → End client access** to close every active client tab and invalidate the link. The developer keeps access to saved notes and the local bridge. For a Worker notebook, choose **Generate new 7-day link** when you want to invite a client again. The Express runtime offers an optional expiry. A public Live URL remains accessible directly according to the website's own settings.

### Connect a localhost server

1. Start the website you want to review and keep it running.
2. In the developer review, select **Show bridge setup** when the preview is offline. You can also open **Settings → Preview & Local Bridge → Connect your localhost server**.
3. Check **Local port**, select **Copy command**, and paste the command into a separate terminal on the computer running the website. Leave that terminal open while reviewing.
4. Wait for **Bridge connected**. The bridge retries after a network interruption. If the process stops, rerun the same command using the existing review links. Saved notes remain available while the preview is offline.

For a quick local test, start SiteNote and a website on port 3210, then run `node demo.js 3210`. The script creates the review, starts the bridge, and prints both review links.

### Connect a file or folder

With **File / folder** selected as the preview source, create the notebook and select **Show bridge setup**. Choose the system file picker, enter a file path, or enter a folder path. Copy the command and run it on the computer that holds the files. If you chose the picker, it opens when you run the command.

You can paste a quoted path, a shell-escaped macOS path, or a `file://` URL. The bridge expands `~/` on the machine that runs it. A static folder opens its `index.html`. Folder previews exclude `.DS_Store` and AppleDouble `._*` files.

The file preview supports HTML, PDF, PNG, JPEG, WebP, and SVG. `.designcraft` files are not supported; export to one of these formats first. On macOS, allow the terminal access to Desktop or Documents in **System Settings → Privacy & Security → Files and Folders** if access is denied.

## Preview and annotation tools

| Tool | What you can do |
| --- | --- |
| **Browse** | Navigate the website, open menus, and scroll normally. |
| **Marker / Mark** | Draw with a mouse, pen, or touch. The desktop style panel adjusts freehand strokes. |
| **Text** | Click or tap the site and type directly on it. Place multiple labels in one draft. Drag a label to move it, double-click or double-tap to edit it, or select it and use the trash button to remove it. |
| **Shapes and Arrow** | Insert a shape or draw an arrow from the desktop review bar. Open **More drawing tools** for selection, highlighter, eraser, comment pins, and laser. |
| **Add note** | Open the note composer and describe a change in words. Use the note by itself, combine it with marks, or let an on-page text label supply the note text. |
| **Notes** | Open or close the review panel. Filter saved notes by **All**, **Open**, **Fixed**, or **Approved**. Search saved notes, on-page labels, replies, names, and feedback history. |
| **Preview controls** | Switch between **Fit** and **Mobile (390 px)**, reload the preview, or select **Open site** to open it in another tab. |
| **Fullscreen preview** | The developer’s tools float over the preview in a pill, like the client’s dock. Use the toolbar button or press **F** three times quickly while focus is in the notebook. Exit with the dock button, **Esc**, or the same shortcut. |

With a text label focused, press the arrow keys to move it, **Enter** to edit it, or **Delete** to remove it. While editing, press **Shift+Enter** for a new line and **Enter** or **Esc** to finish.

### See feedback live

On phones the client uses the original **Browse**, **Mark**, **Text**, and **Notes** pill. Select **Browse** to share a changed drawing draft. Unsent feedback and pending saves can be restored on reload in the same tab when browser storage is available.

## Send a note and review a fix

1. **Add feedback.** Place an annotation or write a short description of what should change. Select **Send note**. The item starts **Open**.
2. **Share the draft.** Select **Browse** or press **I** outside a text field. SiteNote attempts to capture the preview with its vector markup. On a Live URL, choose **This Tab** when a compatible browser prompts. Owners can also crop and confirm an existing PNG, JPEG, or WebP with **Attach image**.
3. **Send a fix.** The developer reloads the updated site, selects **Mark fixed**, and attaches an after snapshot. **Send for approval** moves the item to **Fixed**.
4. **Review the result.** The client checks the updated site and can select **Compare snapshots** to see the shared images. **Looks good** asks a client for their name on first approval in that browser and records it as self-reported. **Reopen note** asks for follow-up feedback and reopens the note. **Activity** keeps earlier fixes, feedback, actors, and timestamps. For further changes after approval, create a new note.

Snapshots preserve the proportions of the captured preview. Saved strokes and labels are stored as percentages of that viewport and displayed over the before image. Both review links can fetch WebPs saved in the review room. Browsers cache them in IndexedDB. **Download WebP** saves a separate file. Missing images leave the text and markup visible.

You can keep drawing after leaving a marked page. Marks from other views stay out of the current snapshot. Anchored marks can reappear when you return to the original page and viewport. Use **Discard hidden marks** when you no longer need the old draft marks.

Open notes stay on their matching preview page while their anchors are visible. When their markup is offscreen, find the note and its snapshot in **Notes**. **Clear canvas** clears your draft drawings and canvas text and dismisses saved markup on the current page in this tab. **Undo clear** is available for ten seconds or until you start new markup. Use **Show on site** to bring dismissed markup back. The developer can choose **Delete note** to permanently remove a note, its history, and its shared snapshots.

## Connect a coding agent with Dev MCP

In the developer review, open **Settings → Workflow → Connect a coding agent**. Select **Generic JSON** or **Codex TOML**, then **Copy MCP config**.

For a Worker notebook, download `sitenote-mcp.cjs` and replace the example path in the copied config. It uses `SITENOTE_API_URL` and the private `SITENOTE_DEV_KEY` to follow the notebook focused in your browser. Choose **Pin to this notebook only** to add `SITENOTE_NOTEBOOK_ID`. The launcher provides `sitenote_list_notebooks`, `sitenote_select_notebook`, `sitenote_get_feedback`, `sitenote_get_annotation_screenshot`, `sitenote_reply_annotation`, `sitenote_resolve_annotation`, and `sitenote_get_share_link`.

The per-review Streamable HTTP config uses `/mcp` with `Authorization: Bearer <ownerToken>` or the token URL. Keep credential-bearing configs private. [Codex MCP configuration](https://developers.openai.com/codex/mcp)

For an existing per-review integration or the Express server, set `SITENOTE_REVIEW_URL` to the developer review URL. The launcher still accepts it and writes a deprecation notice to stderr. The following Codex example uses the script in a SiteNote checkout.

```toml
[mcp_servers.sitenote]
command = "node"
args = ["/absolute/path/to/SiteNote/mcp-server.js"]
env = { SITENOTE_REVIEW_URL = "http://localhost:3000/owner/YOUR_DEVELOPER_KEY" }
```

From a SiteNote checkout with dependencies installed, you can also run `npm run --silent mcp` with `SITENOTE_REVIEW_URL` set, or pass `--review-url` to either launcher. For separate settings, use `SITENOTE_BASE_URL` and `SITENOTE_DEV_TOKEN`. The developer key is the review identifier for these requests. Use HTTPS for hosted SiteNote and keep credential-bearing configs out of source control.

- `get_notebook_overview` reports the project, preview mode, bridge status, and note counts.
- `list_notes` filters saved notes by `all`, `open`, `fixed`, or `approved` and includes versions, available DOM context, and snapshot availability flags.
- `get_note_context` returns the note, labels, viewport, captured DOM anchor data, activity history, markers, and snapshot metadata. The notebook renders the before image with the saved vector overlay.
- `get_annotation_snapshot` retrieves an image on demand. Pass the note ID as `annotation_id` and `type` as `before` or `after`. The other read tools do not return WebP image data.
- **Send to AI** saves the active draft, attempts the before snapshot automatically, and puts the note in the MCP inbox. `get_ai_inbox` returns the latest handoff and its snapshot metadata at the top level and all queued Open notes in `notes`. Pass `claimStatus: "unclaimed"` or `"claimed"` to filter both results. Active leases include `claimedBy`, `claimedAt`, and `leaseExpiresAt`. Clients that expose MCP prompts can use `review_ai_inbox` to retrieve it.
- Developer note cards show **Saved**, **Queued in MCP**, or **Accepted by OpenCode**. Acceptance means the chat API accepted the turn. The **Fixed** status shows when the agent recorded its work.
- For direct OpenCode delivery on the Node server, run the OpenCode session with a loopback API listener and set `SITENOTE_OPENCODE_PORT`, `SITENOTE_OPENCODE_SESSION` (the exact `ses_…` chat), and `SITENOTE_OPENCODE_OWNER` (the matching notebook owner credential) in the SiteNote server environment. Set `OPENCODE_SERVER_PASSWORD` and optionally `OPENCODE_SERVER_USERNAME` if the API is authenticated. The OpenCode API starts the turn, and MCP supplies the note and snapshot metadata. The inbox remains available if OpenCode is unreachable.
- `claim_note` takes a `noteId`, a distinct `agentId` (up to 80 letters, digits, underscores, dots, or hyphens), and optional `ttlSeconds` (1–3600, default 300). A repeat from the same agent returns its existing lease. Use `release_note` with the same note and agent ID to release it early, or pass `force: true` to override ownership. Agents coordinate with these IDs under the same developer credential.
- `mark_fix_ready` takes a note ID, its current `version`, and a `fixSummary`. On a claimed note, include the same `agentId` before the lease expires. A successful fix clears the lease. Attach after evidence from the notebook browser before approval.

## Review directly on a staging site

Create a Client Review for the staging HTTPS URL. Under **Invite client → Review on your staging site**, install the script tag on that site and share the separate widget invitation privately. The script tag contains a public identifier. The invitation carries the guest credential in its URL fragment, and the widget keeps it for navigation in that tab. Select **SiteNote feedback**, optionally mark a page element, and send the note. It appears in the notebook with its page and element anchor. Use the notebook client link to compare and approve fixes.

The staging site must allow scripts and API connections to the notebook in its CSP and allow the widget styles. Only the configured staging origin can submit widget notes. The iframe is available when the staging site allows embedding. Widget captures are shared with the notebook and cached under the staging origin. Use **Download WebP** in the widget to save a copy.

For Local Bridge marks and staging-widget element selections, saved anchors can include a CSS selector, element text and attributes, bounding box, viewport, computed styles, and a sanitized HTML snippet. DOM context may contain page content and is shared with the review and its developer MCP connection. Live URL stills contain the rendered pixels of the preview and retain markup for comparison.

## Download a Feedback Packet

When the last client tab disconnects, SiteNote waits 10 seconds. Returning during that window cancels the download. If saved notes changed since the previous packet, the developer’s browser downloads a ZIP with `packet.json` and `NOTES.md` containing feedback, markers, and snapshot metadata. Download individual WebPs from their review previews. Unsent drafts stay out of the export.

Under **Settings → Export & Data**, turn off automatic downloads or choose **Download feedback packet** at any time. Browsers may block an automatic save, so the ready banner also offers a one-click download. SiteNote treats a completed archive transfer as the downloaded version. A network drop starts the grace period once the server detects that the last connection is gone.

## Browser compatibility and troubleshooting

| What you see | What to do |
| --- | --- |
| **Local preview is offline** | Start the website on the configured port and run the bridge command from the developer review. If the bridge is connected but the preview shows a port error, check the website's port and reload the preview. |
| **Next.js development preview stays on its loading screen** | For Next.js versions that use the React development debug channel, set `experimental.reactDebugChannel: false` in the local app's Next.js config and restart it. The relay carries HTTP assets, while Next.js hot reload uses a separate WebSocket. Use the notebook's refresh button after edits. |
| **Live URL is blank or sign-in fails** | The site may restrict embedding, redirect to a different origin, or depend on cookies. Use **Open site** to browse separately. For a local copy of the project, use Local Bridge. |
| **No snapshot or missing page details** | Choose **This Tab** when a Live URL review prompts for capture on returning to **Browse**. Owners can use **Attach image** to crop an existing screenshot. |
| **A mark is outside the current view or the viewport changed** | Return to the marked area and original preview size before capturing, or redraw the annotation in the current view. A saved snapshot remains available for comparison. |
| **A save failed or the notebook went offline** | Reconnect and retry from the same tab. A previously confirmed snapshot can be reused when the matching pending save is still available. |

Local Bridge previews run in a sandbox with an opaque origin and relay ordinary HTTP requests, forms, and binary assets. Features that depend on upstream WebSockets, streaming responses, cookies, or persistent origin storage can be limited. Live URL previews keep the website's origin and respect its embedding rules. On supported browsers, Live URL clients choose how to save after marking. Full-screen and other-tab selections are rejected. Only the cropped WebP is sent to SiteNote.

## Access and data

- The developer link, client link, and bridge command are credentials. Share only the client link with reviewers. Anyone holding a review link can act in that role while the link is valid. A new client link can expire in 1, 7, or 30 days. Approval records a decision in the notebook without verifying the reviewer's identity.
- Review previews and the staging widget can capture the visible page. Bounded still WebPs are shared with authorized reviewers. Live updates use JSON.
- Note and decision changes are checked on the server against role, status, and version. Writes persist atomically, and a retry of the same operation can return its earlier committed result.

## Deploy on Cloudflare Workers

For Cloudflare-specific development, run `npm ci` and `npm run dev:cf`, then open [SiteNote on Wrangler](http://127.0.0.1:8787). Regenerate binding types with `npx wrangler types --include-runtime false`. Run `npx wrangler deploy --dry-run` to check the bundle and `npm run deploy` from a Cloudflare-authenticated terminal to deploy.

The GitHub Actions workflow tests and deploys with `npx wrangler deploy` on pushes to `master`. Add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` under **Settings → Secrets and variables → Actions** in GitHub. Use a token scoped to the target account with Workers Scripts edit permission. [Cloudflare GitHub Actions setup](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)

Cloudflare serves the frontend as Worker assets. Each room has its own SQLite database and hibernating WebSocket hub. A new Worker starts with fresh rooms. Reviews in an existing Node database are available through that Node installation.

## Self-host SiteNote with Node

- Run a single Node.js process behind a publicly reachable HTTPS reverse proxy. Preserve the public `Host` and forward HTTP and WebSocket upgrades, including `/__sitenote_notebook/live` for review updates and `/relay/:sessionId` for local bridges.
- Set `PORT` to change the default port of 3000. Set `DATA_FILE` to a base path in a private, writable persistent directory. The default database is `data.json.sqlite`. On first startup SiteNote imports existing `data.json` review metadata. Historical WebPs remain in their original files or databases. New WebPs use room-scoped storage and are also cached by the browser. Back up the SQLite file with SiteNote stopped. Run one notebook writer because relay connections and active session indexes live in process memory.
- Keep credential-bearing review, preview, API, and WebSocket URLs out of logs. Apply traffic limits before exposing review creation publicly.
- The relay allows 32 concurrent requests per bridge, with 4 MiB request and 16 MiB response limits and a 20-second timeout. A confirmed snapshot is limited to 120 KiB and 1280 pixels per side. Reviews support up to 200 notes and 50 status transitions per note, subject to storage quotas.

## Development

SiteNote has Workers and Node runtimes with a shared review model and browser frontend. Both persist drawings, notes, and compressed snapshots in SQLite. A local bridge opens an outbound authenticated WebSocket and forwards preview requests to the selected loopback port. Committed review changes and ephemeral laser trails use a separate room connection.

```sh
npm test
```

For the notebook interaction regressions, run `python test/notebook_ui.py` with Python Playwright and its Chromium browser installed.

With the local Worker running, run `python test/notebook_041_ui.py` to verify notebook resume, relayed and direct previews, and screenshot hydration in a fresh Chromium context. Set `SITENOTE_TEST_ORIGIN` if the Worker uses a different port.

Run `python test/canvas_ui.py` against the Worker for drawing tools, private draft recovery, Browse commits, and screenshot compositing. The private drafting test waits 31 seconds before selecting Browse.

To run the relay suite against an already running Wrangler instance in PowerShell, set `$env:SITENOTE_TEST_ORIGIN = 'http://127.0.0.1:8787'` and run `node --test test/relay.test.cjs`.

The suite covers local relay isolation, binary assets, Browse commit privacy and retries, review permissions, concurrent decisions, persistence across restarts, MCP tools over stdio, snapshot metadata and ZIP exports, and the client disconnect grace period. See the [product specification](docs/SPEC.md), [build plan and verification notes](PLANS.md), and [architecture diagram](docs/architecture.svg) for more detail.
