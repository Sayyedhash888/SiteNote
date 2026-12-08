const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { createHash } = require('node:crypto');
const { z } = require('zod');
const { agentIdPattern, defaultLeaseSeconds, maxLeaseSeconds } = require('./review-model');

function textResult(data) {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function createReviewMcp({ review, note, snapshot, fix, claim, release }) {
  const server = new McpServer({ name: 'sitenote-dev', version: '1.0.0' }, { instructions:
    'This connection targets one review. Start with get_ai_inbox for work sent to an agent, or list_notes for all feedback. Use get_note_context and get_annotation_snapshot for evidence. Claim queued work with claim_note. After editing, call mark_fix_ready with the saved version and the same agentId. The reviewer checks the fix after evidence is attached. For creating or selecting notebooks, connect the personal API token from Home Settings to /mcp.' });
  const read = (description, inputSchema) => ({ description, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false } });
  const noteId = z.string().min(1).max(80);
  const agentId = z.string().regex(agentIdPattern);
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
  const snapshotFlags = item => ({ ...item, has_before_snapshot: !!item.before?.bytes, has_after_snapshot: !!item.after?.bytes });
  server.registerTool('get_note_context', read('Read a saved note, history, viewport and captured anchors, plus local snapshot metadata.', { noteId }),
    async ({ noteId }) => textResult(snapshotFlags(await note(noteId))));
  server.registerTool('get_annotation_snapshot', read('Fetch the saved WebP image for a note when visual evidence is needed.',
    { annotation_id: noteId, type: z.enum(['before', 'after']) }), async ({ annotation_id, type }) => {
      const image = await snapshot(annotation_id, type);
      return { content: [{ type: 'image', mimeType: 'image/webp', data: image.data }] };
    });
  server.registerTool('get_ai_inbox', read('Read open notes sent to AI in queue order, including active claims and snapshot metadata.',
    { claimStatus: z.enum(['all', 'claimed', 'unclaimed']).optional() }), async ({ claimStatus = 'all' }) => {
    const { notes } = await review();
    const queued = notes.filter(item => item.status === 'open' && item.aiRequestedAt)
      .sort((a, b) => a.aiRequestedAt.localeCompare(b.aiRequestedAt));
    const inbox = [];
    for (const { id } of queued) {
      try {
        const item = await note(id);
        if (item.status === 'open' &&
            (claimStatus === 'all' || (claimStatus === 'claimed') === !!item.claimedBy)) inbox.push(snapshotFlags(item));
      } catch (error) {
        // The stdio launcher forwards the HTTP error message without its status.
        if (error.status !== 404 && error.message !== 'This review item could not be found.') throw error;
      }
    }
    return textResult({ ...(inbox.at(-1) ?? { note: null }), notes: inbox });
  });
  server.registerTool('claim_note', {
    description: 'Acquire an exclusive lease on an open note queued for AI. Retrying as the same agent returns the current lease.',
    inputSchema: { noteId, agentId, ttlSeconds: z.number().int().min(1).max(maxLeaseSeconds).default(defaultLeaseSeconds) },
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, async ({ noteId, ...body }) => textResult(await claim(noteId, body)));
  server.registerTool('release_note', {
    description: 'Release your active lease. The developer can override lease ownership with force.',
    inputSchema: { noteId, agentId, force: z.boolean().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, async ({ noteId, ...body }) => textResult(await release(noteId, body)));
  server.registerPrompt('review_ai_inbox', { description: 'Review the notes and evidence sent from SiteNote.' }, () => ({
    messages: [{ role: 'user', content: { type: 'text', text: 'Call get_ai_inbox on the SiteNote MCP server. Review each note in the notes array in order, along with its evidence, and report what you see.' } }]
  }));
  const completeFix = async ({ noteId, version, fixSummary, agentId }) => {
    const inputs = [noteId, version, fixSummary];
    if (agentId !== undefined) inputs.push(agentId);
    const operationId = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
    try {
      const { note, replayed } = await fix(noteId, { version, fixSummary, operationId, agentId });
      return textResult({ id: note.id, status: note.status, version: note.version, replayed,
        hasAfterSnapshot: !!note.after, awaitingEvidence: note.status === 'fixed' && !note.after });
    } catch (error) {
      if (!error.note) throw error;
      const { version: latestVersion, status } = error.note;
      throw Error(error.message + ` (latest version ${latestVersion}, status ${status})`);
    }
  };
  const fixTool = {
    description: 'Mark a note fixed with a summary. Attach an after snapshot from the notebook browser before approval.',
    inputSchema: { noteId, version: z.number().int().nonnegative(), fixSummary: z.string().trim().min(1).max(500), agentId: agentId.optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  };
  server.registerTool('mark_fix_ready', fixTool, completeFix);
  server.registerTool('respond_to_note', fixTool, completeFix);
  return server;
}

module.exports = { createReviewMcp };
