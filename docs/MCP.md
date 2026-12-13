# SiteNote MCP integration

On the home page, open **Settings → MCP setup**. **Test connection** checks that the hosted endpoint accepts your personal token and lists the account tools. Copy the JSON configuration into your MCP client and connect. Ask it to list your notebooks to verify the client configuration. Keep the token and copied configuration private.

## Remote notebook tools

Choose `mode: "zephyr"` for a client review or `mode: "slate"` for private work. Either mode accepts a public HTTPS URL in `raw_source`, a local app `port`, one `file_path`, or a static site `folder_path`. For example, “Create a private Slate notebook for ./dist and show me the developer link” maps to `{"project_name":"My app","mode":"slate","folder_path":"./dist"}`. Share a folder containing only files intended for review.

For a local source, run the returned `bridge.background_command` with Node.js 22 or newer on the developer machine. Relative paths resolve from that terminal’s working directory. The command checks the source and waits for the notebook to accept the bridge before printing its process ID. Stop that process to disconnect. To reconnect, call `get_bridge_setup` for the existing notebook and supply the file or folder path again when applicable.

For a public preview, pass `{"project_name":"My app","raw_source":"https://example.com"}` to the same tool. That single call returns the client link. The reviewer’s browser loads the preview directly, subject to the site’s embedding policy.

| Tool | Use |
| --- | --- |
| `create_notebook` | Create a Zephyr or Slate notebook. Supply the same `request_id` to retry a creation. |
| `list_notebooks` | Pass `summary_only: true` for IDs and names without credentials. Filter by mode or include archived notebooks. |
| `select_notebook`, `get_notebook` | Resume or inspect by exact name or ID. Use the returned ID for subsequent work. |
| `get_notebook_links`, `get_bridge_setup` | Retrieve the links or connection instructions for an existing notebook. |
| `update_notebook` | Rename a notebook, change its mode or preview, or pass `set_active: true`. |
| `archive_notebook` | Archive a notebook or restore it with `archived: false`. |
| `add_note` | Add a text note. Supply the same `request_id` to retry a submission. |
| `get_notes` | Read saved notes, optionally filtered by status. |
| `get_ai_inbox`, `claim_note`, `release_note` | Read queued work or reserve any Open notebook note without having to send it to AI first. Pass the claim’s `agentId` as `agent_id` when recording a fix. |
| `get_note_context`, `get_annotation_snapshot` | Read one note’s history, viewport and anchors or fetch its saved before or after WebP. |
| `reply_note` | Reply without changing the note’s state. Reuse `request_id` for retries. |
| `resolve_note` | Record a fix with its expected version. Developer keys and personal API tokens auto-claim unclaimed notes in the same write; a different agent’s active claim still blocks the fix. Attach after evidence in the browser for approval. In Slate, pass `status: "open"` to reopen a Fixed note. |
| `get_client_link` | Get the client share link by notebook ID or exact project name, or use the active notebook. The response includes expiry and preview availability. |

Notebook lifecycle tools return `urls.dev` for both Zephyr (`client_review`) and Slate (`flight_deck`). Zephyr also returns its current share link in `urls.client`. For foreground diagnostics, run `bridge.command` in a separate terminal. Inspect `bridge.status` with `get_notebook` using the returned ID. Both commands and the developer URL contain the notebook owner key.

## Managed notebooks

For a stdio client, open **Settings → Workflow → Connect a coding agent** in a developer review. Download `sitenote-mcp.cjs` and replace the example launcher path in the copied configuration. The launcher uses `SITENOTE_API_URL` and `SITENOTE_DEV_KEY` to follow the notebook focused in your browser. **Pin to this notebook only** adds `SITENOTE_NOTEBOOK_ID`. The launcher also supports the remote notebook tools above.

| Tool | Use |
| --- | --- |
| `sitenote_list_notebooks` | Find notebooks available to the developer key. |
| `sitenote_select_notebook` | Select a notebook for the MCP process. |
| `sitenote_get_feedback` | Read notes and available markup for the notebook. |
| `sitenote_get_annotation_screenshot` | Retrieve a saved image for a note. |
| `sitenote_reply_annotation` | Reply to an annotation. |
| `sitenote_resolve_annotation` | Record a fix in the notebook. |
| `sitenote_get_share_link` | Get the active client invitation. Treat the returned link as a credential. |

## Per-review configuration

The per-review Streamable HTTP configuration uses `/mcp` with the owner bearer credential or a credential-bearing URL. With Express or an existing stdio integration, configure `SITENOTE_REVIEW_URL` with the developer review URL. The launcher reports that per-review credentials are deprecated. [Codex MCP configuration](https://developers.openai.com/codex/mcp)

```toml
[mcp_servers.sitenote]
command = "node"
args = ["/absolute/path/to/SiteNote/mcp-server.js"]
env = { SITENOTE_REVIEW_URL = "http://localhost:3000/owner/YOUR_DEVELOPER_KEY" }
```

With dependencies installed, `npm run --silent mcp` uses the same environment. The launcher also accepts `--review-url` or separate `SITENOTE_BASE_URL` and `SITENOTE_DEV_TOKEN` values. Use HTTPS for hosted reviews. Keep developer keys and credential-bearing configs out of source control.

## Per-review note handoff

1. Select **Send to AI**. SiteNote saves the note with its before image and puts it in the inbox.
2. Use `get_ai_inbox` to find queued Open notes. Filter by `claimStatus` with `unclaimed` or `claimed`. MCP clients that expose prompts can use `review_ai_inbox`.
3. Use `claim_note` with the note ID and a distinct `agentId` to coordinate concurrent work. `ttlSeconds` accepts 1–3600 and defaults to 300. `release_note` releases a claim early. Developer credentials can force a release.
4. Use `get_note_context` for text, markup, viewport, saved DOM context, and history. `list_notes` filters by status. `get_annotation_snapshot` retrieves the before or after image on demand.
5. Call `mark_fix_ready` with the note ID, its current version, and a `fixSummary`. Include the matching agent ID for a claimed note. Dev MCP can record a fix and leave the after image for the developer to attach in the notebook before approval.

## OpenCode delivery

The Express server can send a queued note to an OpenCode session with a loopback API listener. Set `SITENOTE_OPENCODE_PORT`, `SITENOTE_OPENCODE_SESSION` to the exact `ses_…` chat ID, and `SITENOTE_OPENCODE_OWNER` to the matching owner credential. If the API is authenticated, set `OPENCODE_SERVER_PASSWORD` and optionally `OPENCODE_SERVER_USERNAME`.

**Accepted by OpenCode** means the chat API accepted the turn. **Fixed** means the agent recorded a fix. The MCP inbox remains available if OpenCode is unreachable. [Review and approval workflow](PRODUCT.md#review-a-fix)
