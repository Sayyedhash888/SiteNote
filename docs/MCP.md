# SiteNote MCP integration

On the home page, open **Settings → MCP setup** and copy the JSON configuration. It uses the SiteNote Worker's `/mcp` Streamable HTTP endpoint with your personal API token in the `Authorization` header. Keep the token and copied configuration private. **Notebook defaults** remembers the mode, preview source, and local port for new notebooks in this browser.

## Remote notebook tools

| Tool | Use |
| --- | --- |
| `create_notebook` | Create a Zephyr or Slate notebook. Supply the same `request_id` to retry a creation. |
| `list_notebooks` | List your saved notebooks and the active selection. |
| `add_note` | Add a text note. Supply the same `request_id` to retry a submission. |
| `get_notes` | Read saved notes, optionally filtered by status. |
| `resolve_note` | Mark an open note fixed with a summary and the expected version. After evidence is still required for approval. |
| `get_client_link` | Read the current Zephyr invitation and expiration. Treat the returned link as a credential. |

## Managed notebooks

For a stdio client, open **Settings → Workflow → Connect a coding agent** in a developer review. Download `sitenote-mcp.cjs` and replace the example launcher path in the copied configuration. The launcher uses `SITENOTE_API_URL` and `SITENOTE_DEV_KEY` to follow the notebook focused in your browser. **Pin to this notebook only** adds `SITENOTE_NOTEBOOK_ID`. The launcher also supports the six remote notebook tools above.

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
