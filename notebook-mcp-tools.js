const { randomUUID, createHash } = require('node:crypto');
const { z } = require('zod');

const result = data => ({ structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const notebook_id = z.string().regex(/^[a-f0-9]{32}$/);
const note_id = z.string().regex(/^[\w-]{1,80}$/);
const requestId = z.string().regex(/^[\w-]{16,80}$/).optional();

const { bridgeCommand, modeAliases, normalizeMode, normalizePreview, normalizeSource, previewAliases } = require('./public/notebook-normalize.mjs');
const { agentIdPattern, defaultLeaseSeconds, maxLeaseSeconds } = require('./review-model');
const { notebookLinks } = require('./notebook-serializer.mjs');
const { inboxStatuses, claimStatuses, inboxOrders, notePriorities } = require('./review-inbox');
const verificationSchema = z.object({ outcome: z.enum(['passed','failed','not_run']),
  summary: z.string().trim().min(1).max(500) }).strict().optional();

const NOTEBOOK_MCP_INSTRUCTIONS = [
  'Zephyr (client_review) has a developer link at urls.dev (/owner/…) and a client share link at urls.client (/r/…).',
  'Slate (flight_deck) has only urls.dev.',
  'For a dev link or owner link, return urls.dev in either mode. For a client link or share link, return urls.client.',
  'Create client reviews with mode zephyr and private coding notebooks with mode slate. Call create_notebook with project_name and one of port, raw_source (HTTPS URL), file_path or folder_path. Follow setup.next_step. For an existing notebook use get_notebook or get_bridge_setup.',
  'For assigned work use get_ai_inbox. Use get_notes for all feedback, get_note_context for a specific item and get_annotation_snapshot for its image. Use claim_note with a distinct agentId to reserve any Open note, then pass the same ID as agent_id to resolve_note. Authorized developer keys and personal API tokens can also resolve an unclaimed note directly. Use reply_note for discussion and release_note for unused claims.',
  'For discovery call list_notebooks with summary_only true. Select by exact project_name or notebook_id. Reuse the returned notebook_id for related writes so a change in active notebook cannot redirect work.',
  'Never share urls.dev, owner_key, or either bridge command in client-facing messages. They grant full developer access. When a user only asks for a client share link, call get_client_link directly with project_name or notebook_id. Skip list_notebooks and get_notebook for this request.',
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
const target = { notebook_id: notebook_id.optional(), project_name: notebookFields.project_name.optional() };
const localPaths = {
  file_path: z.string().trim().min(1).max(2048).optional().describe('One local file to preview.'),
  folder_path: z.string().trim().min(1).max(2048).optional().describe('Static site folder whose contents may be shared.')
};
function fileBridge(notebook, file, folder) {
  if (!file && !folder) return notebook.bridge;
  if (notebook.preview.source !== 'file_folder' || (file && folder)) throw Error('Use one file_path or folder_path with a file/folder preview.');
  const encoded = Buffer.from(file || folder).toString('base64');
  const mode = file ? '--file' : '--dir';
  const origin = new URL(notebook.urls.dev).origin;
  return { ...notebook.bridge, command: bridgeCommand(mode, notebook.owner_key, origin, encoded),
    background_command: bridgeCommand('--background ' + mode, notebook.owner_key, origin, encoded) };
}

function notebookResource({ notebook_id, project_name, mode, mode_label, is_archived, urls, preview, bridge,
  created_at, updated_at, owner_key }) {
  return { notebook_id, project_name, mode, mode_label, is_archived, urls, preview, bridge, created_at, updated_at, owner_key };
}

function setupNextStep(bridge) {
  if (!bridge.required || bridge.status === 'online') return 'Setup complete. Return the requested review link from urls.';
  if (!bridge.command) return 'Open urls.dev and use bridge setup to select the local file or folder and run its command. Check bridge.status with get_notebook using this notebook_id.';
  if (!bridge.background_command) return 'Start bridge.command in a separate terminal on the developer machine. Check bridge.status with get_notebook using this notebook_id.';
  return 'Run bridge.background_command on the developer machine with the preview source (Node.js 22+). Wait for it to print "Bridge connected" and exit, then return the requested review link from urls. The bridge keeps running under the printed process ID. If startup fails, use the reported error to correct it.';
}

function registerNotebookTools(server, api, { defaultNotebookId, pinned, onSelect } = {}) {
  function register(name, description, inputSchema, readOnlyHint, run) {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint, destructiveHint: false } },
      async args => result(await run(args)));
  }
  const path = id => '/notebooks/' + (id || defaultNotebookId?.() || 'active');
  async function targetPath({ notebook_id: id, project_name: name }) {
    if (id && name) throw Error('Pass either notebook_id or project_name.');
    if (id || !name) return path(id);
    const { notebooks } = await api('/notebooks?include_archived=false&summary_only=true');
    const matches = notebooks.filter(row => row.project_name.toLowerCase() === name.toLowerCase());
    if (matches.length !== 1) throw Error(matches.length ? 'Multiple notebooks match. Choose notebook_id: ' +
      matches.map(row => row.notebook_id).join(', ') : 'No active notebook has this project name. Use list_notebooks.');
    return path(matches[0].notebook_id);
  }
  async function feedbackPath(args) {
    let scope = await targetPath(args);
    if (scope === '/notebooks/active') scope = path((await api(scope)).notebook_id);
    return scope + '/feedback';
  }
  register('create_notebook', 'Create a client review (mode zephyr, default) or private coding notebook (mode slate). Supply project_name and one preview: port, raw_source (public URL), file_path or folder_path. Reuse request_id when retrying.', {
    ...notebookFields, mode: mode.default('client_review'), preview_source: previewSource.optional(),
    ...localPaths, request_id: requestId
  }, false, async ({ request_id, file_path, folder_path, ...details }) => {
    if (file_path || folder_path) {
      if ((file_path && folder_path) || details.port || details.raw_source || (details.preview_source && details.preview_source !== 'file_folder')) {
        throw Error('Choose one preview source for this notebook.');
      }
      details.preview_source = 'file_folder';
      details.raw_source = file_path || folder_path;
    }
    if (!details.preview_source) {
      if (!details.raw_source && !details.port) throw Error('Provide the running app port or a public HTTPS URL in raw_source. For a local file or folder set preview_source to file_folder.');
      const localSource = details.raw_source && normalizeSource('localhost', details.raw_source).normalized_source;
      if (details.port && details.raw_source) throw Error('Choose one preview: pass port for a local app or raw_source for a preview URL.');
      details.preview_source = details.port || localSource ? 'localhost' : 'url';
    }
    const response = await api('/notebooks/open-or-create',
      { ...details, start_fresh: true, operationId: request_id || randomUUID() });
    const bridge = fileBridge(response, file_path, folder_path);
    if (!pinned) onSelect?.(response.notebook_id);
    return { ...notebookResource(response), bridge, resumed: response.resumed, setup: { next_step: setupNextStep(bridge) } };
  });
  register('list_notebooks', 'List saved notebooks and the current selection. For a client share link, call get_client_link directly with the project name.', {
    include_archived: z.boolean().default(false), mode: mode.optional(), summary_only: z.boolean().default(false).describe('List IDs, names, modes and archive state without private links or bridge commands.')
  }, true, async ({ include_archived, mode, summary_only }) => {
    const query = new URLSearchParams({ include_archived: String(include_archived) });
    if (summary_only) query.set('summary_only', 'true');
    if (mode) query.set('mode', mode);
    const { notebooks, active_notebook_id } = await api('/notebooks?' + query);
    return { active_notebook_id, notebooks: summary_only ? notebooks.map(({ notebook_id, project_name, mode_label, is_archived }) =>
      ({ notebook_id, project_name, mode_label, is_archived })) : notebooks.map(notebookResource) };
  });
  register('get_notebook', 'Get a notebook, including its links and bridge command. Defaults to the active notebook.',
    target, true, async args => notebookResource(await api(await targetPath(args))));
  register('select_notebook', 'Make an existing notebook active by exact project name or ID. Use this to resume work.', target, false, async args => {
    if (!args.project_name && !args.notebook_id) throw Error('Pass project_name or notebook_id to select a notebook.');
    const selectedPath = await targetPath(args);
    if (pinned && selectedPath !== path(pinned)) throw Error('This connection is pinned. Pass notebook_id on individual tools to target another notebook.');
    const selected = await api(selectedPath, { set_active: true }, 'PATCH');
    onSelect?.(selected.notebook_id);
    return notebookResource(selected);
  });
  register('get_bridge_setup', 'Reconnect an existing preview. For file/folder previews pass file_path or folder_path on the developer machine. Either notebook_id or exact project_name selects the notebook.', {
    ...target, ...localPaths
  }, true, async args => {
    const notebook = await api(await targetPath(args));
    const bridge = fileBridge(notebook, args.file_path, args.folder_path);
    return { notebook_id: notebook.notebook_id, bridge, setup: { next_step: setupNextStep(bridge) }, urls: notebook.urls };
  });
  register('get_notebook_links', 'Get the developer and client links and bridge command for a notebook.',
    target, true, async args => notebookLinks(notebookResource(await api(await targetPath(args)))));
  register('update_notebook', 'Rename a notebook, change its mode or preview, or make it active.', {
    notebook_id, project_name: notebookFields.project_name.optional(), mode: mode.optional(),
    preview_source: previewSource.optional(), raw_source: notebookFields.raw_source, port: notebookFields.port,
    set_active: z.boolean().optional()
  }, false, async ({ notebook_id, ...changes }) => notebookResource(await api(path(notebook_id), changes, 'PATCH')));
  register('archive_notebook', 'Archive a notebook or restore it with archived set to false.', {
    notebook_id, archived: z.boolean().default(true)
  }, false, async ({ notebook_id, archived }) => notebookResource(await api(path(notebook_id) + '/archive', { archived })));
  register('add_note', 'Add a text note to a notebook. Reuse request_id when retrying the same note.', {
    ...target, text: z.string().trim().min(1).max(500), request_id: requestId,
    priority: z.enum(notePriorities).optional(), queue_for_ai: z.boolean().optional()
  }, false, async ({ text, request_id, priority, queue_for_ai, ...scope }) => api(await feedbackPath(scope),
    { text, operationId: request_id || randomUUID(), priority, sendToAi: queue_for_ai }));
  register('get_notes', 'Read saved notes, optionally filtered by review status.', {
    ...target, status: z.enum(['all', 'open', 'fixed', 'approved']).default('all')
  }, true, async ({ status, ...scope }) => {
    const { notes } = await api(await feedbackPath(scope));
    return { notes: status === 'all' ? notes : notes.filter(note => note.status === status) };
  });
  register('resolve_note', 'Mark an Open note Fixed at its current version. Developer keys and personal API tokens auto-claim unclaimed notes. For an active claim, pass its agent ID. Client approval requires after evidence.', {
    ...target, note_id, version: z.number().int().positive(), summary: z.string().trim().min(1).max(500),
    agent_id: z.string().regex(agentIdPattern).optional(), status: z.enum(['fixed','open']).default('fixed').describe('Use open to reopen a Fixed Slate note.'),
    verification: verificationSchema
  }, false, async ({ note_id, version, summary, agent_id, status, verification, ...scope }) => {
    const inputs = [note_id, version, summary, agent_id];
    if (status === 'open') inputs.push(status);
    if (verification) inputs.push(verification);
    const operationId = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
    return api((await feedbackPath(scope)) + '/' + note_id + '/resolve',
      { status, version, fixSummary: summary, operationId, agentId: agent_id, verification });
  });
  register('reply_note', 'Reply to a note without changing its status. Reuse request_id when retrying.', {
    ...target, note_id, text: z.string().trim().min(1).max(1000), request_id: requestId, parent_reply_id: note_id.optional()
  }, false, async ({ note_id, text, request_id, parent_reply_id, ...scope }) => api((await feedbackPath(scope)) + '/' + note_id + '/reply',
    { text, author: 'Agent', operationId: request_id || randomUUID(), parentReplyId: parent_reply_id }));
  register('get_note_context', 'Read note evidence, version, history and claim. pin.dom.dom_context identifies the element at the mark. pin.marks uses viewport percentages, from top-left to bottom-right, with start and end for arrows. Request a crop when present.', {
    ...target, noteId: note_id
  }, true, async args => api((await feedbackPath(args)) + '/' + args.noteId));
  server.registerTool('get_annotation_snapshot', { description: 'Read the saved before, after or close-up crop WebP for one note.',
    inputSchema: { ...target, annotation_id: note_id, type: z.enum(['before','after','crop']) },
    annotations: { readOnlyHint: true, destructiveHint: false } }, async args => {
    const { data } = await api((await feedbackPath(args)) + '/' + args.annotation_id + '/' + args.type);
    return { content: [{ type: 'image', mimeType: 'image/webp', data }] };
  });
  register('get_ai_inbox', 'Read queued notes for one notebook, with optional status, claim, priority/recency order and pagination.', {
    ...target, claimStatus: z.enum(claimStatuses).default('all'), status: z.enum(inboxStatuses).optional(),
    order: z.enum(inboxOrders).optional(), limit: z.number().int().min(1).max(100).optional(), cursor: note_id.optional()
  }, true, async ({ claimStatus, status, order, limit, cursor, ...scope }) => {
    const query = new URLSearchParams({ inbox: claimStatus });
    for (const [key, value] of Object.entries({ status, order, limit, cursor })) {
      if (value !== undefined) query.set(key, String(value));
    }
    return api((await feedbackPath(scope)) + '?' + query);
  });
  const claimFields = { ...target, noteId: note_id, agentId: z.string().regex(agentIdPattern) };
  register('claim_note', 'Claim any Open note in a notebook, even if it was not sent to AI. Reuse the same agentId when resolving or releasing.', {
    ...claimFields, ttlSeconds: z.number().int().min(1).max(maxLeaseSeconds).default(defaultLeaseSeconds)
  }, false, async args => api((await feedbackPath(args)) + '/' + args.noteId + '/claim', { agentId: args.agentId, ttlSeconds: args.ttlSeconds }));
  register('release_note', 'Release your claim on a note.', claimFields, false, async args =>
    api((await feedbackPath(args)) + '/' + args.noteId + '/release', { agentId: args.agentId }));
  register('get_client_link', 'Get only the client share link, expiry, and preview availability. Pass a notebook ID or exact project name, or omit both for the active notebook.', {
    notebook_id: notebook_id.optional(), project_name: notebookFields.project_name.optional()
  }, true, async ({ notebook_id, project_name }) => {
    const notebook = await api(await targetPath({ notebook_id, project_name }));
    const client_url = notebook.urls.client;
    const bridge_status = notebook.bridge.required ? notebook.bridge.status : null;
    return {
      notebook_id: notebook.notebook_id,
      project_name: notebook.project_name,
      client_url,
      expires_at: notebook.share_expires_at ?? null,
      bridge_status,
      ...(!client_url ? { status_note: notebook.mode === 'flight_deck' ? 'Slate is private. Use get_notebook_links for your developer link.' :
        'There is no active client invitation. Open the developer review to manage client access.' } : {}),
      ...(client_url && bridge_status === 'offline' ? {
        status_note: 'Client review page is accessible; only the live localhost preview is offline until the developer starts the bridge.'
      } : {})
    };
  });
}

module.exports = { registerNotebookTools, NOTEBOOK_MCP_INSTRUCTIONS };
