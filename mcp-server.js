const { createReviewMcp } = require('./review-mcp');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { parseArgs } = require('node:util');
const { createNotebookMcp } = require('./notebook-mcp');

function configuration() {
  const { values } = parseArgs({ options: { 'review-url': { type: 'string' },
    'base-url': { type: 'string' }, 'dev-token': { type: 'string' } } });
  const review = values['review-url'] ?? process.env.SITENOTE_REVIEW_URL;
  const workspace = process.env.SITENOTE_DEV_KEY;
  const pinned = process.env.SITENOTE_NOTEBOOK_ID;
  let url;
  try { url = new URL(workspace ? process.env.SITENOTE_API_URL : review ?? values['base-url'] ?? process.env.SITENOTE_BASE_URL); } catch {}
  const token = workspace || (review ? /^\/owner\/([\w-]+)\/?$/.exec(url?.pathname)?.[1]
    : values['dev-token'] ?? process.env.SITENOTE_DEV_TOKEN);
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || url.username || url.password || !/^[\w-]{16,80}$/.test(token ?? '') ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Set SITENOTE_API_URL and SITENOTE_DEV_KEY, or use a legacy SITENOTE_REVIEW_URL. Hosted reviews require HTTPS.');
  }
  if (workspace && (!/^(?:sn_dev_[\w-]{43}|sn_agent_[\w-]{43}_[\w-]{24})$/.test(workspace) ||
      (pinned && !/^[a-f0-9]{32}$/.test(pinned)))) {
    throw new Error('Use a valid SiteNote Developer Key and optional notebook ID.');
  }
  return { origin: url.origin, token, workspace, pinned };
}

async function main() {
  const { origin, token, workspace, pinned } = configuration();
  if (workspace) {
    await createNotebookMcp({ origin, token, pinned }).connect(new StdioServerTransport());
    return;
  }
  console.error('SiteNote MCP: per-review credentials are deprecated. Use a Developer Key to follow your active notebooks.');
  async function api(path, body) {
    const headers = { Authorization: 'Bearer ' + token };
    if (body) headers['Content-Type'] = 'application/json';
    let response;
    try {
      response = await fetch(origin + '/__sitenote_notebook/api/dev' + path, {
        headers, method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
        redirect: 'error', signal: AbortSignal.timeout(35000)
      });
    } catch {
      throw new Error('SiteNote could not be reached. Check the developer review URL and server.');
    }
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      const latest = failure.note ? ` (latest version ${failure.note.version}, status ${failure.note.status})` : '';
      throw new Error((failure.message || failure.error || `SiteNote returned HTTP ${response.status}.`) + latest);
    }
    return response.json();
  }

  const server = createReviewMcp({
    review: () => api('/review'),
    note: id => api('/notes/' + encodeURIComponent(id)),
    snapshot: (id, type) => api('/notes/' + encodeURIComponent(id) + '/snapshot/' + type),
    fix: (id, body) => api('/notes/' + encodeURIComponent(id) + '/fix', body),
    claim: (id, body) => api('/notes/' + encodeURIComponent(id) + '/claim', body),
    release: (id, body) => api('/notes/' + encodeURIComponent(id) + '/release', body),
    reply: (id, body) => api('/notes/' + encodeURIComponent(id) + '/reply', body)
  });
  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  console.error('SiteNote MCP could not start: ' + (error.code?.startsWith('ERR_PARSE_ARGS_')
    ? 'Use --review-url, or --base-url and --dev-token.' : error.message));
  process.exitCode = 1;
});
