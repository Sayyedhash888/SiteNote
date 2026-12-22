# SiteNote

[SiteNote](https://sitenote.dpdns.org/) replaces screenshot-and-spreadsheet feedback with a live website review where you can draw on the page, pin comments to DOM elements and compare fixes with the original view. Reviews sync over WebSockets, and coding agents can pull the same notes, element context and WebP evidence through the Model Context Protocol (MCP).

https://github.com/Sayyedhash888/SiteNote/releases/download/v0.6.0/sitenote-showcase.mp4

[Watch Showcase Video](https://github.com/Sayyedhash888/SiteNote/releases/download/v0.6.0/sitenote-showcase.mp4) · [Release and download](https://github.com/Sayyedhash888/SiteNote/releases/tag/v0.6.0) · 1 min 54 sec · 1080p MP4 · 16.9 MiB

If GitHub downloads the MP4, open it in your browser or media player.

[Walkthrough](#two-minute-guided-walkthrough) · [Architecture](#architecture) · [MCP tools](#mcp-tool-reference) · [HTTP API](#worker-http-api) · [Run and deploy](#run-and-deploy) · [Tests](#verification) · [Changelog](CHANGELOG.md)

## Two-minute guided walkthrough

The first minute demonstrates the browser workflow. The second follows a note into an agent and back. For a timed demo, sign in, prepare the local app and configure your MCP client first. Use a desktop browser with two profiles so the reviewer and owner stay separate.

### Path A · Browser only, about 60 seconds

1. **Try a private pin.** Open [SiteNote](https://sitenote.dpdns.org/), create a notebook, choose **Slate** and **Live URL**, and enter a public HTTPS page you control. For a read-only example, try `https://example.com/`. Use **Cloud Render** if available and approve **Allow Cloud Render** only for a URL you are comfortable sending to the renderer.
2. **Select a real element.** On the rendered still, enable **Pin mode**, point at a heading or link, check the highlighted target, enter “Make this link easier to find” and click **Share note**. Open the note to inspect its saved image. A plain cross-origin iframe cannot expose its DOM. If Cloud Render is unavailable, use a [widget-enabled staging page](docs/SETUP.md) or Path B for element context.
3. **Try a client review.** Return home and create a **Zephyr** notebook for an editable public preview. Choose **Invite client** and open the client link in a separate browser profile. In the interactive preview, use **Browse** to navigate, choose **Mark**, circle the link freehand, and return to **Browse** to submit. You can also use **Text** or **Share note**.
4. **Check Before.** Confirm the note appears in the owner's **Notes** and open **View snapshot**. If asked to capture, share only the current SiteNote tab. If capture fails, keep the draft and use **Retry capture** or **Add screenshot** to attach a crop of that view. Check a cloud still against the page you actually marked.
5. **Compare and decide.** After changing the page, refresh the owner's preview. Choose **Mark fixed** and capture or attach the updated view. For a browser-only demonstration, use a prepared After screenshot of the same page. In the guest profile choose **Compare snapshots** or open the **Review fixes** link. Desktop shows Before and After side by side. Choose **Looks good** and enter a reviewer name, or **Needs more work** to reopen.

Slate keeps feedback private and lets the owner verify fixes. Zephyr gives a guest the decision. The original Slate pin stays in its own notebook when you create a Zephyr review.

### Path B · Local Bridge and a coding agent

**1. Prepare a real target.** From a clone of this repository, use Node.js 22.13 or later and run `npm ci`. Start your own app on port 3210 or use this disposable example in PowerShell. It serves a single editable page from the system temporary directory.

```powershell
$demo = Join-Path ([IO.Path]::GetTempPath()) ("sitenote-" + [guid]::NewGuid())
New-Item -ItemType Directory -Path $demo | Out-Null
Set-Location $demo
Set-Content -Path index.html -Encoding utf8 -Value '<!doctype html><title>Checkout</title><h1>Basket</h1><button>Go</button>'
Get-Location
node -e "require('node:http').createServer((req,res)=>{res.setHeader('Content-Type','text/html');res.end(require('node:fs').readFileSync('index.html'))}).listen(3210,'127.0.0.1')"
```

Open [the local page](http://127.0.0.1:3210/) and keep that process running. Give your coding agent access to the printed demo directory or the actual app workspace.

**2. Connect the bridge.** On the hosted site, create a signed-in **Zephyr → Localhost** notebook named **Checkout demo** using port **3210**. In the owner review choose **Show bridge setup** and run its generated command on the machine serving the app. Alternatively, from the repository root in a second PowerShell terminal, use the following commands. Enter the owner key from the private setup command, never a guest link or an account token.

```powershell
$origin = 'https://sitenote.dpdns.org'
$ownerKey = Read-Host 'Notebook owner key' -MaskInput
node public/bridge.js 3210 $ownerKey $origin
```

Use PowerShell 7 for `-MaskInput`. Leave the foreground bridge running. To diagnose a connection, run `node public/bridge.js --check 3210 $ownerKey $origin` in a separate terminal with the same variables. It checks the local port and the active tunnel. The key is passed as a process argument, so run this on a trusted machine. Visit the notebook, circle **Go**, add “Rename this to Checkout”, then submit. In the owner view select **Send to AI** to queue the note.

**3. Connect Codex or another MCP client.** Obtain your personal API token from **Home → Settings → MCP setup**. The account token enables notebook discovery and client-link lookup. The repository launcher needs the installed dependencies. Use the absolute path to [sitenote-mcp.cjs](sitenote-mcp.cjs) in your private Codex configuration, replacing both placeholders.

```toml
[mcp_servers.sitenote]
command = "node"
args = ["/absolute/path/to/SiteNote/sitenote-mcp.cjs"]

[mcp_servers.sitenote.env]
SITENOTE_API_URL = "https://sitenote.dpdns.org"
SITENOTE_DEV_KEY = "<PERSONAL_API_TOKEN>"
```

For an MCP client that accepts JSON, configure the same stdio process.

```json
{
  "mcpServers": {
    "sitenote": {
      "command": "node",
      "args": ["/absolute/path/to/SiteNote/sitenote-mcp.cjs"],
      "env": {
        "SITENOTE_API_URL": "https://sitenote.dpdns.org",
        "SITENOTE_DEV_KEY": "<PERSONAL_API_TOKEN>"
      }
    }
  }
}
```

On Windows, forward slashes work in absolute paths such as `C:/projects/SiteNote/sitenote-mcp.cjs`. Keep credentials outside source control. Restart the client and check that it lists the tools below. Clients supporting Streamable HTTP can instead use `https://sitenote.dpdns.org/mcp` with a private Authorization bearer header. The seven local `sitenote_` helpers are specific to stdio.

**4. Follow one note through the agent.** These are MCP tool calls with JSON arguments. Replace angle-bracket values with the returned IDs and use the actual numeric note version in place of the example value `1`.

```text
get_client_link {"project_name":"Checkout demo"}
get_ai_inbox {"notebook_id":"<NOTEBOOK_ID>","claimStatus":"unclaimed"}
get_note_context {"notebook_id":"<NOTEBOOK_ID>","noteId":"<NOTE_ID>"}
get_annotation_snapshot {"notebook_id":"<NOTEBOOK_ID>","annotation_id":"<NOTE_ID>","type":"before"}
claim_note {"notebook_id":"<NOTEBOOK_ID>","noteId":"<NOTE_ID>","agentId":"checkout-agent"}
```

Ask the agent to inspect the pin, edit the button in `index.html` from **Go** to **Checkout**, and verify the change at the local URL. MCP supplies review context. The agent uses its own editor and test tools to change the code. After verification, report the result accurately.

```text
resolve_note {"notebook_id":"<NOTEBOOK_ID>","note_id":"<NOTE_ID>","version":1,"summary":"Renamed Go to Checkout","agent_id":"checkout-agent"}
```

**5. Close the loop.** Refresh the owner preview, check that the button reads **Checkout**, and select **Attach after snapshot** on the Fixed note. Capture the same view. Open only `client_url` from the first call in the guest profile to compare and decide. If the note has changed, fetch its context again before writing. If you stop work, use `release_note`.

## Architecture

```mermaid
flowchart TB
  Owner["Owner browser"] --> UI["Review overlay, canvas and IndexedDB"]
  Guest["Guest browser"] --> UI
  UI -->|"Direct HTTPS iframe"| Site["Public site or staging widget"]
  UI <-->|"HTTPS and live WebSocket"| API["Cloudflare Worker"]
  API -->|"Verify account session"| Clerk["Clerk"]
  API --> Registry["DeveloperRegistryDO / SQLite"]
  API <--> Room["ReviewRoomDO / SQLite"]
  API -->|"Consented capture"| Render["Isolated Playwright service / optional OCI host"]
  Render -->|"Fresh browser visit"| Site
  Room <-->|"Outbound WSS opened by bridge"| Bridge["Local Bridge"]
  Bridge -->|"Loopback HTTP"| App["Development server or static files"]
  Agent["Codex or MCP client"] <-->|"stdio"| CLI["sitenote-mcp.cjs"]
  CLI <-->|"Authenticated HTTPS API"| API
  Agent <-->|"Streamable HTTP /mcp"| API
```

### What travels where

- **Identity and state.** Clerk authenticates hosted owners. The [developer registry](src/developer-registry.js) keeps a notebook index, active focus and create-request records. Each [review room](src/review-room.js) owns its own review and relay sockets, session state, share links and annotations. [Canvas tables](src/canvas-store.mjs) store shapes, commit IDs and note sketches. [Snapshot assets](src/notebook-assets.js) separate metadata from WebP blobs.
- **DOM anchors.** The local helper or staging widget can associate a mark with a route, target element and surrounding content. Cloud Render maps pin positions to returned element boxes. A note may include `pin.dom.dom_context`, viewport dimensions, percentage mark bounds and a crop. A plain third-party iframe, missing element or changed page can leave the pin without usable context.
- **Before and After.** SiteNote prepares a Before image on supported paths and pairs it with the After image attached to the fix. The comparison preserves each image’s aspect ratio and warns about different viewports. People judge the change visually. There is no automatic pixel-difference score or automatic approval.
- **Offline behavior.** A disconnected local bridge leaves the hosted notebook, saved evidence and a valid guest link available. The live local page needs the bridge. If the browser itself loses connectivity, eligible drafts and queued saves can be retained locally and retried with their operation IDs. Return to the same browser and route. Clearing storage, expiration or revocation can prevent recovery. A client link is neither a permanent backup nor an offline copy of the website.
- **Temporary Slate.** A signed-out temporary notebook keeps review data in memory for up to one hour and can be lost on restart. Sign in and save it to keep the work. A Slate notebook has no client invitation.

### Review permissions

| State | Action | Next state |
|---|---|---|
| Open | Owner marks fixed with evidence, or an agent records a fix summary | Fixed |
| Fixed without an After | Owner attaches the updated image at the current version | Fixed, ready to verify |
| Fixed with an After | Zephyr guest or Slate owner chooses **Looks good** | Approved |
| Fixed | Zephyr guest or Slate owner requests more work | Open |

The server checks role, version and operation ID. Approval is terminal. A verification summary cannot replace the After image. Guest names are self-reported. End access from the owner review to revoke a client invitation. Keep owner URLs, guest URLs, bridge commands and tokens private.

### Preview transport and limits

Public HTTPS previews respect the destination's framing, cookie and sign-in policies. If embedding fails, use **Open site**, a screenshot or a consented cloud still. A remote capture starts a fresh browser and may show different content from the signed-in tab.

For local previews the backend routes HTTP over the authenticated bridge. The bridge alone connects to the selected loopback app. Relayed documents run in a sandbox with an opaque origin. Binary bodies travel as base64. The relay buffers up to **4 MiB per request**, **16 MiB per response**, **32 concurrent requests** and a **20-second timeout**. Preview cookies are scoped separately from notebook credentials. Streaming, browser-origin storage and arbitrary upstream sockets have compatibility limits.

For supported owner-only development sockets, set `SITENOTE_BRIDGE_HMR=1` in the bridge process environment before starting a hosted port preview. Guest and static-file previews use manual refresh. The following alternatives use the same PowerShell variables as Path B. Run one matching the notebook source.

```powershell
node public/bridge.js --file "./mockup.html" $ownerKey $origin
node public/bridge.js --dir "./dist" $ownerKey $origin
node public/bridge.js --pick $ownerKey $origin
node public/bridge.js --background 3210 $ownerKey $origin
```

File mode accepts HTML, PDF, PNG, JPEG, WebP or SVG. Folder mode serves the selected static directory and its assets. Share only a directory intended for reviewers. Background mode prints the process ID on successful startup. Stop that process to disconnect, or press Ctrl+C for a foreground bridge. Reuse the same notebook to reconnect.

## MCP tool reference

The [stdio entry point](sitenote-mcp.cjs) loads [mcp-server.js](mcp-server.js). Its credential determines the tool set. Account mode exposes **25 tools**. The deprecated single-review mode exposes **10 tools**. A client can confirm the active list with MCP `tools/list`.

### Conventions

- `?` means optional. **Target** means at most one of `notebook_id?` (32 lowercase hexadecimal characters) or `project_name?` (exact, case-insensitive, unique among active notebooks). With neither, calls use the pinned, selected or active notebook. Prefer an explicit ID for related writes. `SITENOTE_NOTEBOOK_ID` pins the default selection but explicit IDs can still address other authorized notebooks.
- A **notebook** contains `notebook_id`, `project_name`, `mode`, `mode_label`, `is_archived`, `urls`, `preview`, `bridge`, timestamps and potentially `owner_key`. Treat full results as confidential. Modes are `zephyr` (`client_review`) and `slate` (`flight_deck`). Preview sources are `url`, `localhost` and `file_folder`.
- A **write result** contains `note`, `replayed` and sometimes `delivery`. Context can include text, author, status, version, timestamps, strokes, labels, anchors, viewport, history, replies, pin, crop, snapshot references and active claim fields. Images are returned separately as MCP `image` content with base64 `image/webp`. Normal JSON results are available as `structuredContent` and serialized text.
- **Filters** means `claimStatus?` (all, claimed, unclaimed), `status?` (open by default, fixed, approved, all), `order?` (queue by default, recent, priority), `limit?` (1–100) and `cursor?`. Paged results include `nextCursor` and `total`. Restart without a cursor if the inbox changed.
- Agent IDs accept 1–80 letters, digits, underscores, dots or hyphens. Claims last 300 seconds by default, with a range of 1–3,600. A **lease** returns `noteId`, `claimedBy`, `claimedAt` and `leaseExpiresAt`. Keep the credential and agent ID consistent. An identical active claim returns its existing lease.
- Reuse a `request_id` or `requestId` (16–80 letters, digits, underscores or hyphens) for an identical retry. For fixes, reuse the exact inputs. `verification?` is an object with `outcome` of `passed`, `failed` or `not_run` and a 1–500 character `summary`.

### Account tools · 18 shared operations

[Registration and validation](notebook-mcp-tools.js) · [Notebook serialization](notebook-serializer.mjs)

| Tool | Arguments | Result and behavior |
|---|---|---|
| `create_notebook` | `project_name` (1–80), `mode?` (Zephyr default), `preview_source?`, one of `raw_source` (HTTPS URL), `port` (1–65535), `file_path`, `folder_path`, plus `request_id?` | Notebook, `resumed`, `setup.next_step`. For local sources, run the private bridge command on the developer machine. |
| `list_notebooks` | `include_archived?`, `mode?`, `summary_only?` | `active_notebook_id` and `notebooks[]`. Both booleans default to false. Use summary mode to omit private links. |
| `get_notebook` | Target | Notebook with current preview and bridge details. |
| `select_notebook` | One of `notebook_id`, `project_name` | Updates the active notebook and returns it. Cannot change a pinned selection. |
| `get_bridge_setup` | Target, `file_path?` or `folder_path?` | `notebook_id`, `bridge`, `setup.next_step`, `urls`. Supply the path again for static sources. |
| `get_notebook_links` | Target | Notebook plus `dev_url`, `client_url`, `preview_source`, `bridge_required`, `bridge_command`, `bridge_status`. Owner-only material. |
| `get_client_link` | Target | `notebook_id`, `project_name`, `client_url`, `expires_at`, `bridge_status` and optional `status_note`. No developer link. Slate or an inactive invite can return null. |
| `update_notebook` | `notebook_id`, `project_name?`, `mode?`, `preview_source?`, `raw_source?`, `port?`, `set_active?` | Updated notebook. |
| `archive_notebook` | `notebook_id`, `archived?` (true) | Updated notebook. Use false to restore. |
| `add_note` | Target, `text` (1–500), `request_id?`, `priority?` (normal, high, urgent), `queue_for_ai?` | Write result for a text note. |
| `get_notes` | Target, `status?` (all by default, open, fixed, approved) | `notes[]` for the selected status, including notes outside the AI queue. |
| `get_ai_inbox` | Target, Filters | `notes[]` sent to AI, with optional pagination. |
| `get_note_context` | Target, `noteId` | One context object. Inspect `pin`, `anchors`, `history` and `version` before acting. |
| `get_annotation_snapshot` | Target, `annotation_id`, `type` (before, after, crop) | WebP image when stored. Missing evidence returns an error. |
| `claim_note` | Target, `noteId`, `agentId`, `ttlSeconds?` | Lease on any Open managed note, including unqueued feedback. Competing claims conflict. |
| `release_note` | Target, `noteId`, `agentId` | `noteId` and `released` boolean. |
| `reply_note` | Target, `note_id`, `text` (1–1,000), `request_id?`, `parent_reply_id?` | Write result. A parent must belong to the same thread. |
| `resolve_note` | Target, `note_id`, positive `version`, `summary` (1–500), `agent_id?`, `status?` (fixed by default, open), `verification?` | Write result. Use the claimant's ID for a leased note. Authorized account credentials can resolve an unclaimed note directly. Only Slate can reopen through this operation. |

### Account tools · 7 local compatibility helpers

These [stdio helpers](notebook-mcp.js) use `notebook_id?` for an optional explicit notebook. A temporary image may be written to the local machine even when the tool returns only image content.

| Tool | Arguments | Result and behavior |
|---|---|---|
| `sitenote_list_notebooks` | None | `notebooks[]` excluding archived entries. |
| `sitenote_select_notebook` | `notebook_id?` or `project_name?` | Selects for this connection. Returns ID and name. Accepts an unambiguous partial name. |
| `sitenote_get_feedback` | `notebook_id?`, `status?` (all, open, resolved), `route?`, `include_screenshots?` | `notes[]`, `markups[]` and optional Before images or image errors. Resolved includes Fixed and Approved. |
| `sitenote_get_annotation_screenshot` | `notebook_id?`, `annotation_id`, `kind?` (context by default, crop), `save_to_temp?` | Before or crop WebP, plus a local path if requested. |
| `sitenote_reply_annotation` | `notebook_id?`, `annotation_id`, `text` (1–1,000), `operation_id?` (UUID) | Write result for an agent reply. |
| `sitenote_resolve_annotation` | `notebook_id?`, `annotation_id`, `version`, `status?` (resolved by default, open), `summary?`, `agent_id?` | Write result. Resolved maps to Fixed. Open reopens eligible Slate feedback. |
| `sitenote_get_share_link` | `notebook_id?`, `create_if_expired?` (false) | `share_slug`, `expires_at`, `status`, `url`. Renews an expired invitation only when explicitly requested. |

### Legacy single-review tools · 10 operations

With `SITENOTE_DEV_KEY` unset, the launcher accepts a private `SITENOTE_REVIEW_URL` or the pair `SITENOTE_BASE_URL` and `SITENOTE_DEV_TOKEN`. Corresponding CLI flags are `--review-url`, `--base-url` and `--dev-token`. Prefer private environment configuration. This [deprecated mode](review-mcp.js) targets one owner review and cannot discover account notebooks.

| Tool | Arguments | Result and behavior |
|---|---|---|
| `get_notebook_overview` | None | Project and preview metadata, bridge status and counts by state. |
| `list_notes` | `status?` (all, open, fixed, approved) | `notes[]` with text, labels, versions and snapshot flags. |
| `get_note_context` | `noteId` | Context plus `has_before_snapshot` and `has_after_snapshot`. |
| `get_annotation_snapshot` | `annotation_id`, `type` (before, after, crop) | Stored WebP image. |
| `get_ai_inbox` | Filters | Queued `notes[]` with snapshot flags and optional pagination. Read the array even if the result includes last-note fields. |
| `reply_note` | `noteId`, `text`, `parentReplyId?`, `requestId?` | Write result for a reply. |
| `claim_note` | `noteId`, `agentId`, `ttlSeconds?` | Lease on an Open note already queued for AI. |
| `release_note` | `noteId`, `agentId`, `force?` | `noteId`, `released`. Developer override can release another claim. |
| `mark_fix_ready` | `noteId`, `version`, `fixSummary`, `agentId?`, `verification?` | `id`, `status`, `version`, `replayed`, `hasAfterSnapshot`, `awaitingEvidence`. |
| `respond_to_note` | Same as `mark_fix_ready` | Alias with the same fix result. |

The legacy connection also provides the `review_ai_inbox` MCP prompt. Both launchers need a reachable SiteNote backend for review data. A stopped local bridge prevents live navigation but leaves stored feedback readable. Network errors, expired credentials and stale versions must be handled before claiming a write succeeded.

## Worker HTTP API

Routes are relative to your SiteNote origin. See the [Worker router](src/worker.js), [account registry](src/developer-registry.js) and [room handlers](src/review-room.js). The launcher uses the equivalent `/__sitenote_notebook/api` namespace. Send JSON bodies with `Content-Type: application/json`. Use the appropriate Clerk session, scoped room capability or authorized bearer credential. Browser writes require the allowed origin. Never paste a private route into a public issue.

| Method and path | Purpose |
|---|---|
| `GET /api/auth/config` | Public sign-in and capture availability. |
| `POST /api/sessions` | Start a review with a name, source and matching URL or port. Hosted persistent reviews require an account. |
| `GET /api/notebooks` · `POST /api/notebooks/open-or-create` | Discover or create managed notebooks. |
| `GET /api/notebooks/active` · `GET` or `PATCH /api/notebooks/:id` | Read the active or named notebook and update supported fields. |
| `POST /api/notebooks/:id/archive` · `GET` or `POST /api/notebooks/:id/share-link` | Archive or restore, read or manage an invitation. |
| `GET` or `POST /api/notebooks/:id/feedback` | Read notes, sessions and markups, query the inbox or add feedback. |
| `GET /api/notebooks/:id/feedback/:note` | Note context. Append `/before`, `/after` or `/crop` for base64 WebP data. |
| `POST /api/notebooks/:id/feedback/:note/:action` | Supported actions include `claim`, `release`, `reply` and `resolve`. |
| `GET /api/session/:key` · `POST /api/session/:key/client-access` | Read the role-specific view or manage guest access as owner. |
| `POST /api/session/:key/notes` · `POST /api/session/:key/notes/:note` | Commit a note or a versioned transition. Append `/replies`, `/before` or `/ai` for those actions. |
| `GET /api/session/:key/packet` · `GET /api/session/:key/mcp-launcher` | Owner feedback ZIP or bundled launcher. |
| `GET` or `HEAD /api/rooms/:room/snapshots/:snapshot` | Fetch the original WebP using the authorized room bearer credential. |
| `POST /api/capture/mode` · `POST /api/capture` | Signed-in owner framing check or cloud capture with consent. |
| `POST /api/rooms/:room/capture` | Restricted guest capture of the invited room's URL. |
| `POST /api/dev/agent-key` | Account token management. Actions `rotate` and `revoke` invalidate the previous credential. |
| `GET /api/dev/bridge` · `GET /api/dev/bridge/health` | Authenticated bridge setup and tunnel diagnostics. |
| `POST /mcp` | Streamable HTTP MCP using a bearer credential. |
| `/live` · `/relay/:sessionId` · `/preview/:previewId/*` | Review WebSocket, authenticated bridge WebSocket and relayed HTTP traffic. |

A stale write or competing claim can return HTTP 409. Reload the note before deciding whether to retry. An expired invitation may return 410. For 429, respect `Retry-After`. Do not retry a revoked link using a different identity.

## Run and deploy

### Standalone Node.js

```sh
git clone https://github.com/Sayyedhash888/SiteNote.git
cd SiteNote
npm ci
npm start
```

Open [localhost:3000](http://localhost:3000/). Express serves the notebook, SQLite stores review state and `ws` handles process-local connections. Set `PORT` or `DATA_FILE` before starting to change the port or storage location. This runtime does not require Clerk.

With an app already listening on port 3210 and SiteNote running on port 3000, run `node demo.js 3210` in another terminal. The [demo launcher](demo.js) creates a local review, starts a bridge and prints separate developer and guest URLs. It does **not** start the target website. Localhost links work only on the machine opening them. Use the hosted service for a remote reviewer.

### Cloudflare Worker and Clerk

1. Install dependencies as above. Copy [.env.example](.env.example) to an ignored `.dev.vars` file. Use `Copy-Item .env.example .dev.vars` in PowerShell on a fresh checkout. Preserve any existing local configuration.
2. For Clerk, enable the desired login methods in a development instance and configure the matching keys. For an isolated local test without Clerk, set `DISABLE_AUTH=true` on loopback only.
3. Run `npm run dev:cf` and open [localhost:8787](http://localhost:8787/). Verify sign-in, notebook creation and a signed-out guest link separately.

| Setting | Where and why |
|---|---|
| `CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY` | Matching Clerk instance values. Encrypt the secret on Cloudflare. |
| `CLERK_JWT_KEY` | Optional PEM public key for local token verification. |
| `DISABLE_AUTH` | Keep false in production. Local bypass is restricted to loopback. |
| `BROWSER_WORKER_URL`, `BROWSER_WORKER_TOKEN` | Optional external renderer HTTPS origin and service credential. Configure both privately. |
| `MCP_ALLOWED_ORIGINS` | Comma-separated exact trusted browser origins for cross-origin MCP. External callers still need a token. |
| `TEMPORARY_ROOM_TTL_SECONDS` | Optional temporary Slate lifetime from 1 to 3,600 seconds. |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | GitHub Actions secrets for CI deployment. |

### Deploy the notebook

Review [wrangler.jsonc](wrangler.jsonc) for the Worker name, static assets, SQLite Durable Object migrations and rate-limit bindings. Authenticate Wrangler against your account. Configure a production Clerk instance for your HTTPS domain and finish its DNS and certificate setup.

```sh
npm test
npm run build
```

The build type-checks the cloud modules and runs Wrangler's deployment dry run. For a first deployment, prepare an ignored `.env.production` containing the two required Clerk keys and run `npm run deploy -- --secrets-file .env.production`. With both keys already configured on the Worker, use `npm run deploy`. Connect your custom domain and verify HTTPS and both WebSocket upgrades. The [deployment workflow](.github/workflows/deploy.yml) runs on pushes to **master** or manual dispatch, installs dependencies, tests and then deploys.

### Optional Playwright capture service

Cloud Render uses a separately operated browser service. You can host it on an isolated OCI VM or another compatible host. The Worker deployment does not provision that service. Review the [service notes](services/sitenote-browser/README.md), [isolation checklist](docs/BROWSER-ISOLATION.md) and [capture contract](src/cloud-capture.mjs) before enabling it.

The Worker sends an authenticated request to the service's `/capture` endpoint. The service must return the expected image and page metadata. Restrict outbound connections at the browser network boundary, including redirects, DNS changes and subresources. Test isolation in staging before enabling guest access. Configure an existing Worker using the following commands.

```sh
npx wrangler secret put BROWSER_WORKER_URL
npx wrangler secret put BROWSER_WORKER_TOKEN
```

Only allow remote capture for public HTTPS content. Cloud Render requests require consent in the review and the `X-SiteNote-Cloud-Consent: 1` header. Use **Refresh** or **Retry Fresh** for updated evidence. The full still and diagnostics can be cached locally. A shared note uses bounded WebP evidence and pin metadata.

## Verification

Run the Node suite and build check from the repository root. For a quick focused run use:

```sh
node --test test/browse-draft.test.cjs test/relay.test.cjs test/inbox-lease.test.cjs
```

For browser checks, install Python Playwright and Chromium in a test environment.

```sh
python -m pip install playwright pillow
python -m playwright install chromium
python -B test/notebook_ui.py
python -B test/local_bridge_ui.py
python -B test/approved_overlay_ui.py
```

With a disposable local Worker running on port 8787, run `python -B test/notebook_041_ui.py` and `python -B test/canvas_ui.py`. Check the individual script instructions for test authentication and `SITENOTE_TEST_ORIGIN`. Never use a production account or a real client's notes as test fixtures.

| Symptom | Check |
|---|---|
| Bridge offline | Open the app directly, verify its port, then restart the bridge with the original notebook command. |
| Blank or login-blocked preview | Check framing and third-party cookie rules. Try **Open site** or a consented still. |
| Missing screenshot | Retry the same view, choose the current tab when prompted, or attach a cropped screenshot. |
| No client URL | Verify Zephyr mode, invitation status and the selected notebook. |
| Agent cannot finish a note | Check the version, claim owner and agent ID. Attach actual After evidence before approval. |

[Product guide](docs/PRODUCT.md) · [Setup and troubleshooting](docs/SETUP.md) · [MCP and OpenCode](docs/MCP.md) · [Specification](docs/SPEC.md) · [Report a preview issue](https://github.com/Sayyedhash888/SiteNote/issues/new?template=preview.yml)
