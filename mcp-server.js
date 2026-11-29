const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { createHash } = require('node:crypto');
const { parseArgs } = require('node:util');
const { z } = require('zod');

function configuration() {
  const { values } = parseArgs({ options: { 'review-url': { type: 'string' },
    'base-url': { type: 'string' }, 'dev-token': { type: 'string' } } });
  const review = values['review-url'] ?? process.env.SITENOTE_REVIEW_URL;
  let url;
  try { url = new URL(review ?? values['base-url'] ?? process.env.SITENOTE_BASE_URL); } catch {}
  const token = review ? /^\/owner\/([\w-]+)\/?$/.exec(url?.pathname)?.[1]
    : values['dev-token'] ?? process.env.SITENOTE_DEV_TOKEN;
  const local = url && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (!url || url.username || url.password || !/^[\w-]{16,80}$/.test(token ?? '') ||
      (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) {
    throw new Error('Set SITENOTE_REVIEW_URL to the developer review URL. Hosted reviews require HTTPS.');
  }
  return { origin: url.origin, token };
}

function textResult(data, images = []) {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }, ...images] };
}

async function main() {
  const { origin, token } = configuration();
  const server = new McpServer({ name: 'sitenote-dev', version: '1.0.0' });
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
      throw new Error((failure.error || `SiteNote returned HTTP ${response.status}.`) + latest);
    }
    return response;
  }

  const read = (description, inputSchema) => ({ description, inputSchema, annotations: { readOnlyHint: true } });
  const noteId = z.string().min(1).max(80);
  const status = z.enum(['all', 'open', 'fixed', 'approved']);
  server.registerTool('get_notebook_overview', read('Get the project, preview mode, bridge status, and counts by note status.', {}), async () => {
    const { notes, ...overview } = await (await api('/review')).json();
    const counts = { open: 0, fixed: 0, approved: 0 };
    for (const note of notes) counts[note.status]++;
    return textResult({ ...overview, counts });
  });
  server.registerTool('list_notes', read('List saved feedback, optionally filtered by status.', { status: status.default('all') }), async ({ status }) => {
    const review = await (await api('/review')).json();
    const notes = review.notes.filter(note => status === 'all' || status === note.status).map(note => ({
      id: note.id, status: note.status, text: note.text, labels: note.labels.map(label => label.text),
      createdAt: note.createdAt, version: note.version, aiRequestedAt: note.aiRequestedAt,
      hasBeforeSnapshot: !!note.before, hasAfterSnapshot: !!note.after
    }));
    return textResult({ notes });
  });
  async function contextFor(id) {
    const route = '/notes/' + encodeURIComponent(id);
    const note = await (await api(route)).json();
    const images = [];
    for (const kind of ['before', 'after']) {
      if (!note[kind]) continue;
      const image = await api(route + '/snapshots/' + encodeURIComponent(note[kind].id));
      if (image.headers.get('Content-Type') !== 'image/webp') throw new Error('SiteNote did not return a WebP snapshot.');
      images.push({ type: 'text', text: kind === 'before' ? 'Before snapshot with saved markup.' : 'After snapshot.' },
        { type: 'image', mimeType: 'image/webp', data: Buffer.from(await image.arrayBuffer()).toString('base64') });
    }
    return textResult(note, images);
  }
  server.registerTool('get_note_context', read('Read a saved note, history, viewport and captured anchors, plus before and after WebP images.', { noteId }),
    ({ noteId }) => contextFor(noteId));
  server.registerTool('get_ai_inbox', read('Retrieve the latest note explicitly sent to AI from SiteNote, including any WebP snapshots.', {}), async () => {
    const { notes } = await (await api('/review')).json();
    const latest = notes.filter(note => note.aiRequestedAt).sort((a, b) => b.aiRequestedAt.localeCompare(a.aiRequestedAt))[0];
    return latest ? contextFor(latest.id) : textResult({ note: null });
  });
  server.registerPrompt('review_ai_inbox', { description: 'Review the note and evidence sent from SiteNote.' }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Call get_ai_inbox on the SiteNote MCP server. Review the queued note and its evidence and report what you see.' } }]
  }));
  const edge = z.number().int().min(1).max(10000);
  server.registerTool('mark_fix_ready', {
    description: 'Mark a note fixed. Set autoSnapshot to replay an anchored local preview and save an after image, or provide a cropped WebP. A failed replay leaves the fix waiting for evidence.',
    inputSchema: { noteId, version: z.number().int().nonnegative(), fixSummary: z.string().trim().min(1).max(500),
      after: z.string().min(1).max(1024 * 1024).optional().describe('Raw base64 WebP, without a data URL prefix.'),
      autoSnapshot: z.boolean().optional(),
      viewport: z.object({ width: edge, height: edge }).optional() },
    annotations: { destructiveHint: false, idempotentHint: true }
  }, async ({ noteId, version, fixSummary, after, viewport, autoSnapshot }) => {
    const payload = [noteId, version, fixSummary, after, viewport];
    if (autoSnapshot) payload.push(true);
    const operationId = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const response = await api('/notes/' + encodeURIComponent(noteId) + '/fix', { version, fixSummary, snapshot: after, viewport, operationId, autoSnapshot });
    const { note, replayed } = await response.json();
    return textResult({ id: note.id, status: note.status, version: note.version, replayed,
      hasAfterSnapshot: !!note.after, awaitingEvidence: note.status === 'fixed' && !note.after });
  });
  await server.connect(new StdioServerTransport());
}

main().catch(error => {
  console.error('SiteNote MCP could not start: ' + (error.code?.startsWith('ERR_PARSE_ARGS_')
    ? 'Use --review-url, or --base-url and --dev-token.' : error.message));
  process.exitCode = 1;
});
