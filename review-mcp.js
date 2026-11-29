const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { createHash } = require('node:crypto');
const { z } = require('zod');

function textResult(data) {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function createReviewMcp({ review, note, snapshot, fix }) {
  const server = new McpServer({ name: 'sitenote-dev', version: '1.0.0' });
  const read = (description, inputSchema) => ({ description, inputSchema, annotations: { readOnlyHint: true } });
  const noteId = z.string().min(1).max(80);
  const status = z.enum(['all', 'open', 'fixed', 'approved']);
  server.registerTool('get_notebook_overview', read('Get the project, preview mode, bridge status, and counts by note status.', {}), async () => {
    const { notes, ...overview } = await review();
    const counts = { open: 0, fixed: 0, approved: 0 };
    for (const note of notes) counts[note.status]++;
    return textResult({ ...overview, counts });
  });
  server.registerTool('list_notes', read('List saved feedback, optionally filtered by status.', { status: status.default('all') }), async ({ status }) => {
    const { notes: saved } = await review();
    const notes = saved.filter(note => status === 'all' || status === note.status).map(note => ({
      id: note.id, status: note.status, text: note.text, labels: note.labels.map(label => label.text),
      createdAt: note.createdAt, version: note.version, aiRequestedAt: note.aiRequestedAt,
      hasBeforeSnapshot: !!note.before, hasAfterSnapshot: !!note.after,
      has_before_snapshot: !!note.before?.bytes, has_after_snapshot: !!note.after?.bytes,
      ...(note.anchors.some(anchor => anchor.dom_context) ? { dom_context: note.anchors.flatMap(anchor => anchor.dom_context ? [anchor.dom_context] : []) } : {})
    }));
    return textResult({ notes });
  });
  async function contextFor(id) {
    const item = await note(id);
    return textResult({ ...item, has_before_snapshot: !!item.before?.bytes, has_after_snapshot: !!item.after?.bytes });
  }
  server.registerTool('get_note_context', read('Read a saved note, history, viewport and captured anchors, plus local snapshot metadata.', { noteId }),
    ({ noteId }) => contextFor(noteId));
  server.registerTool('get_annotation_snapshot', read('Fetch the saved WebP image for a note when visual evidence is needed.',
    { annotation_id: noteId, type: z.enum(['before', 'after']) }), async ({ annotation_id, type }) => {
      const image = await snapshot(annotation_id, type);
      return { content: [{ type: 'image', mimeType: 'image/webp', data: image.data }] };
    });
  server.registerTool('get_ai_inbox', read('Retrieve the latest note explicitly sent to AI from SiteNote, including local snapshot metadata.', {}), async () => {
    const { notes } = await review();
    const latest = notes.filter(note => note.aiRequestedAt).sort((a, b) => b.aiRequestedAt.localeCompare(a.aiRequestedAt))[0];
    return latest ? contextFor(latest.id) : textResult({ note: null });
  });
  server.registerPrompt('review_ai_inbox', { description: 'Review the note and evidence sent from SiteNote.' }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Call get_ai_inbox on the SiteNote MCP server. Review the queued note and its evidence and report what you see.' } }]
  }));
  server.registerTool('mark_fix_ready', {
    description: 'Mark a note fixed with a summary. Attach an after snapshot from the notebook browser before approval.',
    inputSchema: { noteId, version: z.number().int().nonnegative(), fixSummary: z.string().trim().min(1).max(500) },
    annotations: { destructiveHint: false, idempotentHint: true }
  }, async ({ noteId, version, fixSummary }) => {
    const operationId = createHash('sha256').update(JSON.stringify([noteId, version, fixSummary])).digest('hex');
    try {
      const { note, replayed } = await fix(noteId, { version, fixSummary, operationId });
      return textResult({ id: note.id, status: note.status, version: note.version, replayed,
        hasAfterSnapshot: !!note.after, awaitingEvidence: note.status === 'fixed' && !note.after });
    } catch (error) {
      if (!error.note) throw error;
      const { version: latestVersion, status } = error.note;
      throw Error(error.message + ` (latest version ${latestVersion}, status ${status})`);
    }
  });
  return server;
}

module.exports = { createReviewMcp };
