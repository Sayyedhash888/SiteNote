# SiteNote setup and hosting

## Start locally

Use Node.js 22.13 or newer. From the repository root, install dependencies and start the Express runtime.

```sh
npm install
npm start
```

Open [localhost:3000](http://localhost:3000). To develop against the Cloudflare runtime, configure Clerk or set `DISABLE_AUTH=true` in `.dev.vars`, run `npm run dev:cf`, and open [localhost:8787](http://localhost:8787). The Worker supports account-synced notebooks and the notebook-level MCP launcher. [Clerk setup and dev account](../README.md#set-up-clerk-on-cloudflare-workers)

## Connect a preview

| Source | Setup |
| --- | --- |
| **Live URL** | Enter a public HTTPS address. The browser loads the site directly and respects its embedding policy. |
| **Localhost** | Start the app you want to review. Enter its port and run the bridge command on that computer. |
| **File / folder** | Choose a supported file or a static folder. Run the bridge command on the computer that holds it. |

Keep the developer URL private and use **Invite client → Copy client link** for reviewers. For reviews across devices or networks, use a SiteNote deployment that reviewers can reach over HTTPS. [Product guide](PRODUCT.md)

### Which previews can save a snapshot?

- **Localhost and files** — Keep the Local Bridge connected. SiteNote isolates the preview in a sandbox under `/preview/`. When you start marking, your browser prepares a private still of the visible area. Browse returns control while the note saves. If capture fails or the view changes too soon, your draft stays private. Retry on the marked view, add a screenshot, or explicitly choose **Share this tab** on supported desktop browsers. Only the bounded WebP goes to the review room.
- **Canvas apps:** Reload the preview after updating SiteNote so the capture hook runs before the app loads its images. For images loaded through JavaScript from the local relay, SiteNote requests anonymous CORS so the browser can read the canvas. External images without CORS permission or protected video can still leave missing layers. Check the image before sending a fix. A new capture cannot recover an earlier view saved as markup alone.
- **Authorized Live URL:** A public staging page you control can [opt in to iframe capture](PRODUCT.md#review-on-your-staging-site). The helper can connect even if it loads after the iframe. The rendered image comes from that page’s current viewport, not from reopening the URL on a server.
- **Ordinary cross-origin Live URL:** Allowing an iframe does not grant access to its pixels. A configured Worker uses Cloud Render first for signed-in owners and active guests after they allow it for that room in the current tab session. Declining leaves capture on the device. When Cloud Render is unavailable, supported desktop browsers may offer **This Tab** capture. Check the page and scroll position before attaching it. Guest captures reject redirected destinations. If capture fails, the draft stays unsent. Retry on the same preview or attach an image with **Add screenshot**. A saved drawing alone is not a screenshot.
- **Direct links back to the SiteNote host:** Notebook creation rejects its own host as a Live URL. A first-party bridge preview is not permission to embed the SiteNote app, a private notebook, or an arbitrary same-host URL.

For an accurate comparison, return to the same scroll position and preview size before **Mark fixed**, check the displayed after image and confirm it. DOM-based capture omits private fields and nested frames; unsupported media or cross-origin resources can render differently.

**Chrome on Windows and This Tab capture.** Keep the entire preview visible. Chrome may supply a clipped frame when the emulated viewport exceeds the tab. SiteNote rejects frames whose aspect ratio no longer matches the preview.

Chrome 158 also showed a wheel hit-testing issue with an active `restrictTo()` track. A plain cross-origin iframe without SiteNote reproduced it at host scale 1 and emulated DPR 2. The 1070 × 628 CSS pixel frame captured correctly at 2140 × 1256. A wheel delta of 650 at iframe coordinates (25, 300) left scrollY at 0, while (25, 80) scrolled 650 pixels. Both positions worked at DPR 1 or after stopping the track. If scrolling stalls, stop tab sharing in Chrome, scroll the preview, then grant capture again if needed. SiteNote does not inject or replay wheel events into another origin.

### Run the local bridge

1. Open **Show bridge setup** in the developer review. You can also use **Settings → Preview & Local Bridge**.
2. Confirm the app’s loopback port, or choose the file picker, file path, or folder path.
3. For a running app, choose **Run the bridge in the background** to check the port and relay connection and get a process ID. Copy the generated command into a terminal on the developer’s computer. In foreground mode, keep that terminal open while people review.

For a private owner preview on the hosted Worker, set `SITENOTE_BRIDGE_HMR=1` in the bridge process environment before launching port mode. This enables recognized Vite, Next.js, and Webpack development sockets on that one local port; it does not enable them for client links or standalone reviews. A development server or page CSP can still block an upgrade. Refresh the preview manually in that case.

With the downloaded bridge script, run `node bridge.js --check PORT OWNER_KEY NOTEBOOK_URL` for a JSON diagnostic. It tests the local port and reports the hosted bridge connection, round-trip time, and observed framing response without replacing an existing tunnel or displaying the owner key. It does not claim development HMR is working unless a development channel actually opens.
4. Wait for **Bridge connected**. If the process stops, rerun the same command. The review links and notes remain available.

Paste the background command directly into PowerShell 5.1 or a POSIX shell. The single quotes protect the JavaScript argument. Keep the command private. If startup fails, check the reported download, local port or WebSocket error before retrying.

### Identifying a marked control

Use `get_note_context` with the note ID. For a local preview, `pin.dom.dom_context` can include the element tag, visible text, selector, classes and bounding box. A rectangle targets its center and an arrow targets its tip. The DOM target is a hint. Check it against the screenshot, especially when a mark spans several controls.

In `pin.marks`, `from` and `to` are the top-left and bottom-right corners of the drawing bounds. Each pair is [x, y] in percentages of the saved viewport. Arrows also have `start` and `end`. Older notes can show `bounds_source: matching_revision` when the original drawing version still exists. Missing historical DOM details cannot be reconstructed.

When `crop` is present, request `get_annotation_snapshot` with the annotation ID and `type` set to `crop`. Use `before` for the full view. The crop uploads separately and may arrive after the note.

For a quick Express demo, start your site on port 3210 and run `node demo.js 3210` with SiteNote already running. It creates a review, starts the bridge, and prints the review links.

| Bridge input | Behavior |
| --- | --- |
| A numeric port | Connects to an existing loopback HTTP server. |
| `--file` | Serves HTML/HTM, PDF, PNG, JPG/JPEG, WebP, or SVG. PDFs use the bundled viewer. |
| `--dir` | Serves a static folder, using `index.html` at its root. Share a folder containing only files reviewers may access. |
| `--pick` | Opens the system file picker when available or asks for a path in the terminal. |

The bridge accepts quoted paths, macOS shell escapes, `file://` URLs, and paths beginning with `~/`. It excludes Finder metadata from folder previews. If macOS denies access to Desktop or Documents, check the terminal’s permissions under **System Settings → Privacy & Security → Files and Folders**.

## Deploy on Cloudflare Workers

- Run `npx wrangler deploy --dry-run` to check the bundle. Use `npm run deploy` from a Cloudflare-authenticated terminal when ready. Regenerate binding types with `npx wrangler types --include-runtime false` after binding changes.
- CI uses the Wrangler version pinned by `package-lock.json` via `npm ci`. The six native rate-limit bindings require Wrangler 4.36 or later. Cloudflare's [binding documentation](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/) does not list a Workers Paid requirement. A dry run checks the bundle and config, not an individual account's deploy entitlement or live throttling. Limits are approximate and per location.
- The repository workflow runs tests and deploys on pushes to `master`. Configure `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` as GitHub Actions secrets. Scope the token to the target account and Workers deployment permissions. [Cloudflare GitHub Actions setup](https://developers.cloudflare.com/workers/ci-cd/external-cicd/github-actions/)
- The Worker serves the frontend as assets. SQLite-backed Durable Objects own each room’s notes, snapshots, and WebSockets. Existing Express reviews stay with their original Node database.

## Self-host with Node

- Run one Node process behind a publicly reachable HTTPS reverse proxy. Preserve the public `Host` header and forward WebSocket upgrades for `/__sitenote_notebook/live` and `/relay/:sessionId`.
- Set `PORT` to override port 3000. Use `DATA_FILE` to put the database in a private, writable persistent directory. The default SQLite file is `data.json.sqlite`. At first startup, SiteNote can import older `data.json` metadata. Back up the database with SiteNote stopped.
- Keep credential-bearing review, API, and WebSocket URLs out of shared logs. Apply traffic limits before exposing public review creation.

The relay supports 32 concurrent requests per bridge, a 20-second timeout, and limits of 4 MiB per request and 16 MiB per response. Review snapshots support up to 4096 pixels per side, with a 512 KiB limit for managed notebooks and 120 KiB for standalone review rooms. Reviews support up to 200 notes and 50 transitions per note, subject to storage quotas. [Architecture diagram](architecture.svg)

## Troubleshooting

| What you see | What to try |
| --- | --- |
| **Local preview is offline** | Start the site on the configured port and run the bridge command again. If the bridge connects and the preview still reports a port error, verify the app’s port and reload. |
| **Local site shows its own 404 for `/preview/…`** | Restart with the latest bridge and refresh the preview. The bridge translates common `location.pathname` reads in relayed scripts to the local route. Code that parses the full browser URL separately or runs from an external CDN can still see the preview prefix. |
| **Local app waits on development WebSockets** | The relay carries HTTP assets, forms, and preview-scoped server cookies. Upstream WebSockets, streaming, JavaScript cookie access, and persistent origin storage can be limited. If your Next.js configuration uses the React development debug channel, try disabling `experimental.reactDebugChannel`. Reload from SiteNote after edits. |
| **Live URL is blank or sign-in fails** | Check the site’s framing rules, redirects, and cookie requirements. **Open site** opens the original site separately. |
| **The browser cannot capture the preview** | Choose **This Tab** if prompted. If the browser cannot capture the preview, choose an existing PNG, JPEG, or WebP and crop it to the marked view. |
| **A mark is offscreen or the layout changed** | Return to the original preview area or open the saved before snapshot from the note. |
| **A save failed** | Reconnect and retry from the same tab so SiteNote can reuse the pending draft and its confirmed image when available. |

## Verify a change

```sh
npm test
```

With Python Playwright and Chromium installed, run `python -B test/notebook_ui.py` for the Express browser tests. With `npm run dev:cf` running, use `python -B test/notebook_041_ui.py` and `python -B test/canvas_ui.py` for Worker coverage. Set `SITENOTE_TEST_ORIGIN` when Wrangler uses a port other than 8787. [Build plan and verification history](../PLANS.md)
