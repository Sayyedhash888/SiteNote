const { randomUUID, createHash } = require('node:crypto');
const { z } = require('zod');

const result = data => ({ structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const notebook_id = z.string().regex(/^[a-f0-9]{32}$/);
const note_id = z.string().regex(/^[\w-]{1,80}$/);
const requestId = z.string().regex(/^[\w-]{16,80}$/).optional();

const { modeAliases, normalizeMode, normalizePreview, previewAliases } = require('./public/notebook-normalize.mjs');
const { notebookLinks } = require('./notebook-serializer.mjs');

const NOTEBOOK_MCP_INSTRUCTIONS = [
  'Zephyr (client_review) has a developer link at urls.dev (/owner/…) and a client share link at urls.client (/r/…).',
  'Slate (flight_deck) has only urls.dev.',
  'For a dev link or owner link, return urls.dev in either mode. For a client link or share link, return urls.client.',
  'For local apps, set preview_source to localhost and run the returned bridge.command in the background.',
  'Use the notebook tools to create, inspect, update, archive, and set up a bridge. Never scrape frontend bundles or fall back to unauthenticated /api/sessions.',
  'Never share urls.dev, owner_key, or bridge.command in client-facing messages. They grant full developer access. When a user only asks for a client share link, call get_client_link directly with project_name or notebook_id. Skip list_notebooks and get_notebook for this request.',
  'If bridge.status is offline, the client review page still loads normally. Only the live localhost preview is unavailable.'
].join('\n');

const mode = z.string().trim().toLowerCase().pipe(z.enum(modeAliases)).transform(normalizeMode);
const previewSource = z.string().trim().toLowerCase().pipe(z.enum(previewAliases)).transform(normalizePreview);
const notebookFields = {
  project_name: z.string().trim().min(1).max(80),
  mode,
  preview_source: previewSource,
  raw_source: z.string().trim().max(2048).optional(),
  port: z.number().int().min(1).max(65535).optional()
};

function notebookResource({ notebook_id, project_name, mode, mode_label, is_archived, urls, preview, bridge,
  created_at, updated_at, owner_key }) {
  return { notebook_id, project_name, mode, mode_label, is_archived, urls, preview, bridge, created_at, updated_at, owner_key };
}

function registerNotebookTools(server, api, { defaultNotebookId } = {}) {
  function register(name, description, inputSchema, readOnlyHint, run) {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint, destructiveHint: false } },
      async args => result(await run(args)));
  }
  const path = id => '/notebooks/' + (id || defaultNotebookId?.() || 'active');
  register('create_notebook', 'Create a Zephyr or Slate notebook. Reuse request_id when retrying the same creation.', {
    ...notebookFields, mode: mode.default('client_review'), preview_source: previewSource.default('url'),
    request_id: requestId
  }, false, async ({ request_id, ...details }) => {
    const response = await api('/notebooks/open-or-create',
      { ...details, start_fresh: true, operationId: request_id || randomUUID() });
    return { ...notebookResource(response), resumed: response.resumed };
  });
  register('list_notebooks', 'List saved notebooks and the current selection. For a client share link, call get_client_link directly with the project name.', {
    include_archived: z.boolean().default(false), mode: mode.optional()
  }, true, async ({ include_archived, mode }) => {
    const query = new URLSearchParams({ include_archived: String(include_archived) });
    if (mode) query.set('mode', mode);
    const { notebooks, active_notebook_id } = await api('/notebooks?' + query);
    return { active_notebook_id, notebooks: notebooks.map(notebookResource) };
  });
  register('get_notebook', 'Get a notebook, including its links and bridge command. Defaults to the active notebook.',
    { notebook_id: notebook_id.optional() }, true, async ({ notebook_id }) => notebookResource(await api(path(notebook_id))));
  register('get_notebook_links', 'Get the developer and client links and bridge command for a notebook.',
    { notebook_id: notebook_id.optional() }, true, async ({ notebook_id }) =>
      notebookLinks(notebookResource(await api(path(notebook_id)))));
  register('update_notebook', 'Rename a notebook, change its mode or preview, or make it active.', {
    notebook_id, project_name: notebookFields.project_name.optional(), mode: mode.optional(),
    preview_source: previewSource.optional(), raw_source: notebookFields.raw_source, port: notebookFields.port,
    set_active: z.boolean().optional()
  }, false, async ({ notebook_id, ...changes }) => notebookResource(await api(path(notebook_id), changes, 'PATCH')));
  register('archive_notebook', 'Archive a notebook or restore it with archived set to false.', {
    notebook_id, archived: z.boolean().default(true)
  }, false, async ({ notebook_id, archived }) => notebookResource(await api(path(notebook_id) + '/archive', { archived })));
  register('add_note', 'Add a text note to a notebook. Reuse request_id when retrying the same note.', {
    notebook_id, text: z.string().trim().min(1).max(500), request_id: requestId
  }, false, ({ notebook_id, text, request_id }) => api(`/notebooks/${notebook_id}/feedback`,
    { text, operationId: request_id || randomUUID() }));
  register('get_notes', 'Read saved notes, optionally filtered by review status.', {
    notebook_id, status: z.enum(['all', 'open', 'fixed', 'approved']).default('all')
  }, true, async ({ notebook_id, status }) => {
    const { notes } = await api(`/notebooks/${notebook_id}/feedback`);
    return { notes: status === 'all' ? notes : notes.filter(note => note.status === status) };
  });
  register('resolve_note', 'Mark an open note fixed at its current version. Client approval requires after evidence.', {
    notebook_id, note_id, version: z.number().int().positive(), summary: z.string().trim().min(1).max(500),
    agent_id: z.string().regex(/^[\w.-]{1,80}$/).optional()
  }, false, ({ notebook_id, note_id, version, summary, agent_id }) => {
    const operationId = createHash('sha256').update(JSON.stringify([note_id, version, summary, agent_id])).digest('hex');
    return api(`/notebooks/${notebook_id}/feedback/${note_id}/resolve`,
      { status: 'fixed', version, fixSummary: summary, operationId, agentId: agent_id });
  });
  register('get_client_link', 'Get only the client share link, expiry, and preview availability. Pass a notebook ID or exact project name, or omit both for the active notebook.', {
    notebook_id: notebook_id.optional(), project_name: notebookFields.project_name.optional()
  }, true, async ({ notebook_id, project_name }) => {
    if (!notebook_id && project_name) {
      const { notebooks } = await api('/notebooks');
      const matches = notebooks.filter(row => row.project_name.toLowerCase() === project_name.toLowerCase());
      if (matches.length !== 1) {
        throw Error(matches.length ? 'Multiple notebooks have this name. Pass the notebook_id.' : 'No notebook has this project name.');
      }
      notebook_id = matches[0].notebook_id;
    }
    const notebook = await api(path(notebook_id));
    const client_url = notebook.urls.client;
    const bridge_status = notebook.bridge.required ? notebook.bridge.status : null;
    return {
      notebook_id: notebook.notebook_id,
      project_name: notebook.project_name,
      client_url,
      expires_at: notebook.share_expires_at ?? null,
      bridge_status,
      ...(client_url && bridge_status === 'offline' ? {
        status_note: 'Client review page is accessible; only the live localhost preview is offline until the developer starts the bridge.'
      } : {})
    };
  });
}

module.exports = { registerNotebookTools, NOTEBOOK_MCP_INSTRUCTIONS };
