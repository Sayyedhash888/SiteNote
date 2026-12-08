const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { z } = require('zod');
const { createHash, randomUUID } = require('node:crypto');
const { mkdtemp, writeFile, readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { registerNotebookTools, NOTEBOOK_MCP_INSTRUCTIONS } = require('./notebook-mcp-tools');

const prefix = '/__sitenote_notebook/api';
const result = data => ({ structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const digest = data => createHash('sha256').update(data).digest('hex');

function createNotebookMcp({ origin, token, pinned }) {
  const server = new McpServer({ name: 'sitenote', version: require('./package.json').version },
    { instructions: NOTEBOOK_MCP_INSTRUCTIONS });
  const id = z.string().regex(/^[a-f0-9]{32}$/);
  const annotationId = z.string().regex(/^[\w-]{1,80}$/);
  const notebook_id = id.optional();
  let selected, temp;
  const sessionId = randomUUID();
  async function api(path, body, method = body ? 'POST' : 'GET') {
    const headers = { Authorization: 'Bearer ' + token, 'X-Review-Session': sessionId };
    if (body) headers['Content-Type'] = 'application/json';
    const response = await fetch(origin + prefix + path, { headers, method,
      body: body && JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(20000) });
    if (!response.ok) {
      const failure = await response.json().catch(() => ({}));
      throw new Error((failure.message || failure.error || 'SiteNote returned HTTP ' + response.status) +
        (failure.hint ? ' ' + failure.hint : '') +
        (failure.note ? ' (latest version ' + failure.note.version + ')' : ''));
    }
    return response.headers.get('Content-Type') === 'image/webp' ? response : response.json();
  }
  const active = (summaryOnly = true) => api('/dev/mcp-heartbeat' + (summaryOnly ? '?summary_only=true' : ''), {});
  void active().catch(() => {});
  async function resolve(explicit) {
    const { notebooks, active_notebook_id } = await active();
    const id = explicit || pinned || selected || active_notebook_id;
    if (!id) throw Error('Open a SiteNote notebook or call sitenote_select_notebook to choose one.');
    if (!notebooks.some(row => row.notebook_id === id && !row.is_archived)) throw Error('This notebook is unavailable.');
    return '/notebooks/' + id;
  }
  async function getFeedback(path) { return (await api(path + '/feedback')).notes; }
  function findNote(notes, id) {
    const note = notes.find(note => note.id === id);
    if (!note) throw Error('This annotation could not be found.');
    return note;
  }
  async function picture(path, asset, save) {
    if (!asset) throw Error('This annotation has no screenshot of that kind.');
    const response = await api(path + '/assets/' + encodeURIComponent(asset.id));
    const etag = /^"([a-f0-9]{64})"$/.exec(response.headers.get('ETag') || '')?.[1];
    temp ??= mkdtemp(join(tmpdir(), 'sitenote-assets-'));
    const directory = await temp;
    let file = etag && join(directory, etag + '.webp');
    let bytes = file && await readFile(file).catch(() => null);
    if (bytes) await response.body?.cancel();
    else {
      bytes = Buffer.from(await response.arrayBuffer());
      const sha = digest(bytes);
      if (etag && etag !== sha) throw Error('The screenshot checksum did not match.');
      file = join(directory, sha + '.webp');
      await writeFile(file, bytes, { mode: 0o600 });
    }
    return [{ type: 'image', mimeType: 'image/webp', data: bytes.toString('base64') },
      ...(save ? [{ type: 'text', text: file }] : [])];
  }
  function register(name, description, inputSchema, fn, readOnlyHint = true) {
    server.registerTool('sitenote_' + name, { description, inputSchema, annotations: { readOnlyHint, destructiveHint: false } }, fn);
  }
  register('list_notebooks', 'List the developer’s active and saved notebooks.', {}, async () => {
    const { notebooks } = await active(false);
    return result({ notebooks: notebooks.filter(row => !row.is_archived).map(({ active_share_slug, ...row }) => row) });
  });
  register('select_notebook', 'Select a notebook for this MCP connection by ID or project name.',
    { notebook_id, project_name: z.string().trim().min(1).max(80).optional() }, async ({ notebook_id, project_name }) => {
      const { notebooks } = await active();
      const candidates = notebooks.filter(row => !row.is_archived);
      const name = normalize(project_name || '');
      const exact = candidates.filter(row => normalize(row.project_name) === name);
      const matches = notebook_id ? candidates.filter(row => row.notebook_id === notebook_id) :
        exact.length ? exact : name ? candidates.filter(row => normalize(row.project_name).includes(name)) : [];
      if (matches.length !== 1) throw Error(matches.length ? 'Several notebooks match. Select one by ID.' : 'No notebooks match.');
      if (pinned && pinned !== matches[0].notebook_id) throw Error('This connection is pinned. Specify notebook_id on individual tools to target another notebook.');
      selected = matches[0].notebook_id;
      return result({ notebook_id: selected, project_name: matches[0].project_name });
    }, false);
  register('get_feedback', 'Read annotations and replies, optionally including captured WebPs.', {
    notebook_id, status: z.enum(['open', 'resolved', 'all']).default('all'), route: z.string().optional(),
    include_screenshots: z.boolean().default(false)
  }, async ({ notebook_id, status, route, include_screenshots }) => {
    const path = await resolve(notebook_id);
    const data = await api(path + '/feedback');
    const notes = data.notes.filter(note =>
      (status === 'all' || (status === 'open' ? note.status === 'open' : note.status !== 'open')) &&
      (!route || (note.pin?.route || note.anchor?.page || '/') === route));
    const output = result({ notes, markups: data.markups.filter(shape => !route || shape.route_path === route) });
    if (include_screenshots) {
      for (const note of notes) {
        if (!note.before) continue;
        try {
          const images = await picture(path, note.before, false);
          output.content.push({ type: 'text', text: 'Annotation ' + note.id }, ...images);
        } catch (error) { output.content.push({ type: 'text', text: note.id + ' · ' + error.message }); }
      }
    }
    return output;
  });
  register('get_annotation_screenshot', 'Read the original context or crop WebP and optionally return a local file path.', {
    notebook_id, annotation_id: annotationId, kind: z.enum(['crop', 'context']).default('context'), save_to_temp: z.boolean().default(false)
  }, async ({ notebook_id, annotation_id, kind, save_to_temp }) => {
    const path = await resolve(notebook_id);
    const note = findNote(await getFeedback(path), annotation_id);
    return { content: await picture(path, kind === 'crop' ? note.crop : note.before, save_to_temp) };
  });
  register('reply_annotation', 'Post an agent reply to a saved annotation.', {
    notebook_id, annotation_id: annotationId, text: z.string().trim().min(1).max(1000), operation_id: z.string().uuid().optional()
  }, async ({ notebook_id, annotation_id, text, operation_id }) => {
    const path = await resolve(notebook_id);
    return result(await api(path + '/feedback/' + annotation_id + '/reply',
      { text, author: 'Agent', operationId: operation_id || digest(JSON.stringify([annotation_id, text])) }));
  }, false);
  register('resolve_annotation', 'Mark feedback fixed with a summary, or reopen a Slate note.', {
    notebook_id, annotation_id: annotationId, version: z.number().int().nonnegative(),
    status: z.enum(['open', 'resolved']).default('resolved'), summary: z.string().trim().min(1).max(500).optional(),
    agent_id: z.string().regex(/^[\w.-]{1,80}$/).optional()
  }, async ({ notebook_id, annotation_id, version, status, summary, agent_id }) => {
    const path = await resolve(notebook_id);
    const fixSummary = summary || (status === 'open' ? 'Reopened by coding agent.' : 'Marked fixed by coding agent.');
    const operationId = digest(JSON.stringify([annotation_id, version, status, fixSummary, agent_id]));
    return result(await api(path + '/feedback/' + annotation_id + '/resolve', { version, status, fixSummary, operationId, agentId: agent_id }));
  }, false);
  register('get_share_link', 'Read the current invitation. Renew an expired invitation only when explicitly requested.', {
    notebook_id, create_if_expired: z.boolean().default(false)
  }, async ({ notebook_id, create_if_expired }) => {
    const path = (await resolve(notebook_id)) + '/share-link';
    const link = await api(path);
    return result(create_if_expired && link.status === 'expired' ?
      await api(path, { action: 'renew', share_slug: link.share_slug }) : link);
  }, false);
  registerNotebookTools(server, api, { defaultNotebookId: () => pinned || selected, pinned, onSelect: id => { selected = id; } });
  return server;
}

function normalize(value) {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

module.exports = { createNotebookMcp };
