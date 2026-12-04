const { randomUUID, createHash } = require('node:crypto');
const { z } = require('zod');

const result = data => ({ structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] });
const notebook_id = z.string().regex(/^[a-f0-9]{32}$/);
const note_id = z.string().regex(/^[\w-]{1,80}$/);
const requestId = z.string().regex(/^[\w-]{16,80}$/).optional();

function registerNotebookTools(server, api) {
  function register(name, description, inputSchema, readOnlyHint, run) {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint, destructiveHint: false } },
      async args => result(await run(args)));
  }
  register('create_notebook', 'Create a Zephyr or Slate notebook. Reuse request_id when retrying the same creation.', {
    project_name: z.string().trim().min(1).max(80),
    mode: z.enum(['client_review', 'flight_deck']).default('client_review'),
    preview_source: z.enum(['live_url', 'localhost', 'file_folder']).default('live_url'),
    raw_source: z.string().trim().max(2048).describe('Public HTTPS URL for live_url, port for localhost, or folder label for file_folder.').optional(),
    request_id: requestId
  }, false, async ({ request_id, ...details }) => {
    const { notebook_id, resumed } = await api('/notebooks/open-or-create',
      { ...details, start_fresh: true, operationId: request_id || randomUUID() });
    return { notebook_id, resumed };
  });
  register('list_notebooks', 'List saved notebooks and the current selection.', {}, true, async () => {
    const { notebooks, active_notebook_id } = await api('/notebooks');
    return { active_notebook_id, notebooks: notebooks.map(({ active_share_slug, ...row }) => row) };
  });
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
  register('get_client_link', 'Read the current client invitation and its expiry.', { notebook_id }, true,
    ({ notebook_id }) => api(`/notebooks/${notebook_id}/share-link`));
}

module.exports = { registerNotebookTools };
