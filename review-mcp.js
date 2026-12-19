const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { createHash, randomUUID } = require('node:crypto');
const { z } = require('zod');
const { agentIdPattern, defaultLeaseSeconds, maxLeaseSeconds } = require('./review-model');
const { claimStatuses, inboxStatuses, inboxOrders, selectInbox } = require('./review-inbox');

function textResult(data) {
  return { structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data, null, 2) }] };
}

function createReviewMcp({ review, note, snapshot, fix, claim, release, reply }) {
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
    { annotation_id: noteId, type: z.enum(['before', 'after', 'crop']) }), async ({ annotation_id, type }) => {
      const image = await snapshot(annotation_id, type);
      return { content: [{ type: 'image', mimeType: 'image/webp', data: image.data }] };
    });
  server.registerTool('get_ai_inbox', read('Read open notes sent to AI in queue order, including active claims and snapshot metadata.',
    { claimStatus: z.enum(claimStatuses).optional(), status: z.enum(inboxStatuses).optional(),
      order: z.enum(inboxOrders).optional(), limit: z.number().int().min(1).max(100).optional(),
      cursor: z.string().regex(/^[\w-]{1,80}$/).optional() }), async options => {
    const { notes } = await review();
    const chosenStatus = options.status ?? 'open';
    const queued = notes.filter(item => item.aiRequestedAt && (chosenStatus === 'all' || chosenStatus === item.status));
    const inbox = [];
    for (const { id } of queued) {
      try {
        const item = await note(id);
        inbox.push(snapshotFlags(item));
      } catch (error) {
        // The stdio launcher forwards the HTTP error message without its status.
        if (error.status !== 404 && error.message !== 'This review item could not be found.') throw error;
      }
    }
    const page = selectInbox(inbox, options);
    return textResult({ ...(page.notes.at(-1) ?? { note: null }), ...page });
  });
  if (reply) server.registerTool('reply_note', {
    description: 'Post a reply in a review thread. Supply a parentReplyId to reply to an existing reply.',
    inputSchema: { noteId, text: z.string().trim().min(1).max(1000), parentReplyId: noteId.optional(),
      requestId: z.string().regex(/^[\w-]{16,80}$/).optional() },
    annotations: { readOnlyHint: false, destructiveHint: false }
  }, async ({ noteId, requestId, ...body }) => textResult(await reply(noteId,
    { ...body, operationId: requestId || randomUUID(), author: 'Agent' })));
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
  const completeFix = async ({ noteId, version, fixSummary, agentId, verification }) => {
    const inputs = [noteId, version, fixSummary];
    if (agentId !== undefined) inputs.push(agentId);
    if (verification !== undefined) inputs.push(verification);
    const operationId = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
    try {
      const { note, replayed } = await fix(noteId, { version, fixSummary, operationId, agentId,
        ...(verification !== undefined ? { verification } : {}) });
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
    inputSchema: { noteId, version: z.number().int().nonnegative(), fixSummary: z.string().trim().min(1).max(500), agentId: agentId.optional(),
      verification: z.object({ outcome: z.enum(['passed', 'failed', 'not_run']),
        summary: z.string().trim().min(1).max(500) }).strict().optional() },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true }
  };
  server.registerTool('mark_fix_ready', fixTool, completeFix);
  server.registerTool('respond_to_note', fixTool, completeFix);
  return server;
}

module.exports = { createReviewMcp };
