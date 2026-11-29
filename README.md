# SiteNote

SiteNote is a shared website review notebook for developers and clients. Share a working preview, leave feedback directly on the page, and review fixes with before-and-after snapshots. Client Review has separate developer and client links. Flight Deck is private to the developer and their coding agent.

## Run locally

Use Node.js 22.13 or newer for the notebook server.

```sh
npm install
npm start
```

Open [SiteNote on localhost](http://localhost:3000). Enter a project name and choose a preview source.

| Preview source | How it works |
| --- | --- |
| **Live URL** | Enter a public HTTPS URL that allows embedding. Each reviewer's browser loads the site directly. |
| **Local project** | Enter the port of a site running on your computer. SiteNote's terminal bridge connects that site to the review. |

After creating the review, bookmark the developer page. Select **Invite client** → **Copy client link** to share client access. To invite someone outside your computer, open the review on a SiteNote deployment they can reach over HTTPS.

Use **Invite client → End client access** to close every active client tab and invalidate the link. The developer keeps access to saved notes, snapshots, and the local bridge. Choose an optional expiry, then **Create new client link** when you want to invite a client again. A public Live URL remains accessible directly according to the website's own settings.

### Connect a local project

1. Start the website you want to review and keep it running.
2. In the developer review, select **Show bridge setup** when the preview is offline. You can also open **Notes** → **Connect your local project**.
3. Check **Local port**, select **Copy command**, and paste the command into a separate terminal on the computer running the website. Leave that terminal open while reviewing.
4. Wait for **Bridge connected**. If the bridge stops, rerun the same command to reconnect using the existing review links. Saved notes remain available while the preview is offline.

For a quick local test, start SiteNote and a website on port 3210, then run `node demo.js 3210`. The script creates the review, starts the bridge, and prints both review links.

## Preview and annotation tools

| Tool | What you can do |
| --- | --- |
| **Browse** | Navigate the website, open menus, and scroll normally. |
| **Marker** | Draw with a mouse, pen, or touch. Choose **Fine**, **Medium**, or **Bold**, undo the last stroke, clear the drawing, or cancel and return to Browse. |
| **Text** | Click or tap the site and type directly on it. Place multiple labels in one draft. Drag a label to move it, double-click or double-tap to edit it, or select it and use the trash button to remove it. |
| **Add note** | Open the note composer and describe a change in words. Use the note by itself, combine it with marks, or let an on-page text label supply the note text. |
| **Notes** | Open or close the review panel. Filter saved notes by **All**, **Open**, **Fixed**, or **Approved**. Search becomes available at five notes and searches note text, text labels, and feedback history. |
| **Preview controls** | Switch between **Fit** and **Mobile (390 px)**, reload the preview, or select **Open site** to open it in another tab. |
| **Fullscreen preview** | Keep the site and bottom review toolbar in view. Use the toolbar button or press **F** three times quickly while focus is in the notebook. Exit with the bottom toolbar button, **Esc**, or the same shortcut. |

With a text label focused, press the arrow keys to move it, **Enter** to edit it, or **Delete** to remove it. Press **Esc** or **Ctrl/Cmd+Enter** to finish editing.

### See feedback live

The developer sees the client's marker strokes, on-page labels, and typed notes while the client drafts. For local previews, SiteNote places anchored feedback over the corresponding element in the developer's preview, even when the two people scroll independently. If the element is offscreen, the dropdown is closed, or the page or layout differs, the developer sees the feedback in a **Live client draft** sketch. Public Live URL previews use the sketch.

Live drafts are temporary. Choose **Send note** to add an item to the shared review history. Unsent feedback and pending saves can be restored on reload in the same tab when browser storage is available. If a restored drawing has lost its page placement, redraw it on the current preview.

## Send a note and review a fix

1. **Add feedback.** Place an annotation or write a short description of what should change. Select **Send note**. The item starts **Open**.
2. **Add evidence.** Sending from a local preview attempts to save a still WebP of the visible page. From a Live URL iframe, or when DOM capture misses part of the page, use **Attach image** to crop and confirm a PNG, JPEG, or WebP. Notes can be saved without an image.
3. **Send a fix.** The developer reloads the updated site, selects **Mark fixed**, and attaches an after snapshot. **Send for approval** moves the item to **Fixed**.
4. **Review the result.** The client selects **Compare snapshots** and verifies the change. **Looks good** asks a client for their name on first approval in that browser and records it as self-reported. **Needs more work** asks for follow-up feedback and reopens the note. **Activity** keeps earlier fixes, feedback, actors, and timestamps. For further changes after approval, create a new note.

Snapshots preserve the proportions of the captured preview. Saved strokes and labels are stored as percentages of that viewport and displayed over the before image. Both review links receive saved updates, and reconnecting reloads the latest committed state.

You can keep drawing after leaving a marked page. Marks from other views stay out of the current snapshot. Tracked local marks can reappear when you return to the original page and viewport. Use **Discard hidden marks** when you no longer need the old draft marks.

Open notes stay on their matching local preview page while their anchors are visible. When their markup is offscreen, find the note and its snapshot in **Notes**. **Clear canvas** clears your draft drawings and canvas text and dismisses saved markup on the current page in this tab. **Undo clear** is available for ten seconds or until you start new markup. Use **Show on site** to bring dismissed markup back. The developer can choose **Delete note** to permanently remove a note, its snapshots, and its activity history.

## Connect a coding agent with Dev MCP

In the developer review, open **Notes → Connect a coding agent**. A review opened on the SiteNote host through `localhost` fills in the installed launcher path. Otherwise, select **Download standalone MCP launcher**, save `sitenote-mcp.cjs` on the computer that runs the MCP client, and enter its full path. The standalone launcher needs Node.js 22 or newer and works without a SiteNote checkout or `npm install`.

Select **Generic JSON** or **Codex TOML**, then **Copy MCP config**. Add the entry to your MCP client’s settings. If the client uses a different wrapper or a form, enter the same `node` command, launcher path as its sole argument, and `SITENOTE_REVIEW_URL` environment variable. Keep the config private because the URL grants developer access. See [Codex MCP configuration](https://developers.openai.com/codex/mcp).

```toml
[mcp_servers.sitenote]
command = "node"
args = ["/absolute/path/to/SiteNote/mcp-server.js"]
env = { SITENOTE_REVIEW_URL = "http://localhost:3000/owner/YOUR_DEVELOPER_KEY" }
```

From a SiteNote checkout with dependencies installed, you can also run `npm run --silent mcp` with `SITENOTE_REVIEW_URL` set, or pass `--review-url` to either launcher. For separate settings, use `SITENOTE_BASE_URL` and `SITENOTE_DEV_TOKEN`. The developer key is the review identifier for these requests. Use HTTPS for hosted SiteNote and keep credential-bearing configs out of source control.

- `get_notebook_overview` reports the project, preview mode, bridge status, and note counts.
- `list_notes` filters saved notes by `all`, `open`, `fixed`, or `approved` and includes each note’s version.
- `get_note_context` returns the note, labels, viewport, captured DOM anchor data, activity history, and WebP image blocks. SiteNote draws the saved annotations into the before image and returns the after image as captured.
- **Send to AI** saves the active draft, attempts the before snapshot automatically, and puts the note in the MCP inbox. `get_ai_inbox` returns the latest handoff and its WebPs in one call. Clients that expose MCP prompts can use `review_ai_inbox` to retrieve it.
- Developer note cards show **Saved**, **Queued in MCP**, or **Accepted by OpenCode**. Acceptance means the chat API accepted the turn. The **Fixed** status and after screenshot show when the agent recorded its work.
- For direct OpenCode delivery, run the OpenCode session with a loopback API listener and set `SITENOTE_OPENCODE_PORT`, `SITENOTE_OPENCODE_SESSION` (the exact `ses_…` chat), and `SITENOTE_OPENCODE_OWNER` (the matching notebook owner credential) in the SiteNote server environment. Set `OPENCODE_SERVER_PASSWORD` and optionally `OPENCODE_SERVER_USERNAME` if the API is authenticated. The OpenCode API starts the turn, and MCP supplies the note and evidence. The inbox remains available if OpenCode is unreachable.
- `mark_fix_ready` takes a note ID, its current `version`, a `fixSummary`, and either `autoSnapshot: true` or a cropped `after` WebP as raw base64. Automatic capture uses a fresh browser with the saved local page, viewport and anchor. If it cannot reproduce the view, the note is Fixed and waits for evidence. Attach the image later from the developer UI or send it using the latest version. The client approves in Client Review. The developer approves in Flight Deck.

## Review directly on a staging site

Create a Client Review for the staging HTTPS URL. Under **Invite client → Review on your staging site**, install the script tag on that site and share the separate widget invitation privately. The script tag contains a public identifier. The invitation carries the guest credential in its URL fragment, and the widget keeps it for navigation in that tab. Select **SiteNote feedback**, optionally mark a page element, and send the note. It appears in the notebook with its page and element anchor. Use the notebook client link to compare and approve fixes.

The staging site must allow scripts and API connections to the notebook in its CSP and allow the widget styles. Only the configured staging origin can submit widget notes. The iframe is available when the staging site allows embedding.

## Download a Feedback Packet

When the last client tab disconnects, SiteNote waits 10 seconds. Returning during that window cancels the download. If saved notes changed since the previous packet, the developer’s browser downloads a ZIP with `packet.json`, `NOTES.md`, and the current before and after WebPs for each note that has them. The before images include saved marks and labels. Unsent drafts stay out of the export.

Use **Auto-download packet on client leave** in the developer toolbar to turn this off. **Notes → Download packet** is available at any time. Browsers may block an automatic save, so the ready banner also offers a one-click download. SiteNote treats a completed archive transfer as the downloaded version. A network drop starts the grace period once the server detects that the last connection is gone.

## Browser compatibility and troubleshooting

| What you see | What to do |
| --- | --- |
| **Local preview is offline** | Start the website on the configured port and run the bridge command from the developer review. If the bridge is connected but the preview shows a port error, check the website's port and reload the preview. |
| **Next.js development preview stays on its loading screen** | For Next.js versions that use the React development debug channel, set `experimental.reactDebugChannel: false` in the local app's Next.js config and restart it. The relay carries HTTP assets, while Next.js hot reload uses a separate WebSocket. Use the notebook's refresh button after edits. |
| **Live URL is blank or sign-in fails** | The site may restrict embedding or depend on cookies that the browser blocks inside an iframe. Use **Open site** and attach a manually cropped screenshot. |
| **No snapshot or missing page details** | DOM capture can miss cross-origin resources and complex rendering. Use **Attach image**, then **Choose image** to crop and confirm an existing screenshot. |
| **A mark is outside the current view or the viewport changed** | Return to the marked area and original preview size before capturing, or redraw the annotation in the current view. A saved snapshot remains available for comparison. |
| **A save failed or the notebook went offline** | Reconnect and retry from the same tab. A previously confirmed snapshot can be reused when the matching pending save is still available. |

Local previews run in a sandbox with an opaque origin. Ordinary HTTP pages, forms, and binary assets are supported through the relay. Features that depend on upstream WebSockets, streaming responses, cookies, or persistent origin storage can be limited. For public cross-origin previews, SiteNote has limited access to page navigation, DOM, and scroll position.

## Access and data

- The developer link, client link, and bridge command are credentials. Share only the client link with reviewers. Anyone holding a review link can act in that role while the link is valid. A new client link can expire in 1, 7, or 30 days. Approval records a decision in the notebook without verifying the reviewer's identity.
- Sending a note from a local preview or widget opts in to a crop of the visible page. Evidence uses bounded still WebPs and lightweight review JSON.
- Note and decision changes are checked on the server against role, status, and version. Writes persist atomically, and a retry of the same operation can return its earlier committed result.

## Self-host SiteNote

- Run a single Node.js process behind a publicly reachable HTTPS reverse proxy. Preserve the public `Host` and forward HTTP and WebSocket upgrades, including `/__sitenote_notebook/live` for review updates and `/relay/:sessionId` for local bridges.
- Set `PORT` to change the default port of 3000. Set `DATA_FILE` to a base path in a private, writable persistent directory. The default database is `data.json.sqlite`. On first startup SiteNote imports existing `data.json` sessions and their `data.json.snapshots/` WebPs into one SQLite database. It leaves the originals available as a migration backup. Back up the SQLite file with SiteNote stopped. Run one notebook writer because relay connections and active session indexes live in process memory.
- For MCP auto snapshots, install Chrome or set `SITENOTE_CHROMIUM` to a compatible Chromium executable. Keep Chromium sandboxing enabled. For hosted deployments, restrict the capture process network access to the notebook relay. Replay uses a fresh browser without the reviewer’s login, and blocks external requests, redirects, and WebSockets.
- Keep credential-bearing review, preview, API, and WebSocket URLs out of logs. Apply traffic limits before exposing review creation publicly.
- The relay allows 32 concurrent requests per bridge, with 4 MiB request and 16 MiB response limits and a 20-second timeout. A confirmed snapshot is limited to 768 KiB and 1600 pixels per side. Reviews support up to 200 notes and 50 status transitions per note, subject to storage quotas.

## Development

SiteNote uses Node.js, Express, and `ws`, with HTML, CSS, and browser JavaScript. The notebook serves the review UI and persists notes and images. A local bridge opens an outbound authenticated WebSocket and forwards preview requests to the selected loopback port. Saved review changes and live drafts use a separate WebSocket connection.

```sh
npm test
```

The suite covers local relay isolation, binary assets, live draft delivery, review permissions, concurrent and retried decisions, persistence across restarts, MCP tools over stdio, WebP and ZIP exports, and the client disconnect grace period. See the [product specification](docs/SPEC.md), [build plan and verification notes](PLANS.md), and [architecture diagram](docs/architecture.svg) for more detail.
