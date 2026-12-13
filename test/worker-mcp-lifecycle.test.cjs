const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { test } = require('node:test');
const { unstable_dev } = require('wrangler');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { selectInbox } = require('../review-inbox');

test('inbox priority and cursors preserve a deterministic page without changing the default shape', () => {
  const notes = [
    { id: 'n1', status: 'open', aiRequestedAt: '2026-01-01' },
    { id: 'n2', status: 'open', aiRequestedAt: '2026-01-02', priority: 'high' },
    { id: 'n3', status: 'open', aiRequestedAt: '2026-01-03', priority: 'urgent' },
    { id: 'n4', status: 'fixed', aiRequestedAt: '2026-01-04' }
  ];
  assert.deepEqual(selectInbox(notes), { notes: notes.slice(0, 3) });
  assert.deepEqual(selectInbox(notes, { order: 'priority', limit: 1 }), { notes: [notes[2]], nextCursor: 'n3', total: 3 });
  assert.deepEqual(selectInbox(notes, { order: 'priority', limit: 2, cursor: 'n3' }),
    { notes: [notes[1], notes[0]], nextCursor: null, total: 3 });
  assert.deepEqual(selectInbox(notes, { order: 'recent', status: 'fixed' }), { notes: [notes[3]] });
  assert.throws(() => selectInbox(notes, { limit: 101 }), { status: 400 });
  assert.throws(() => selectInbox(notes, { cursor: 'n4' }), { status: 400 });
});

test('managed MCP keeps competing credentials isolated and persists threaded verification without inventing evidence', { timeout: 30000 }, async t => {
  const worker = await unstable_dev('src/worker.js', {
    config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: { DISABLE_AUTH: 'true' }, experimental: { disableExperimentalWarning: true, watch: false }
  });
  t.after(() => worker.stop());
  const base = 'http://' + worker.address + ':' + worker.port;
  const dev = 'sn_dev_' + 'd'.repeat(43);
  const http = (path, key, body) => fetch(base + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined });
  const create = await http('/api/notebooks/open-or-create', dev,
    { project_name: 'Lifecycle fixture', mode: 'flight_deck', preview_source: 'live_url',
      raw_source: 'https://example.org/review', operationId: randomUUID() });
  assert.equal(create.status, 200);
  const { notebook_id } = await create.json();
  const agentResponse = await http('/api/dev/agent-key', dev, {});
  assert.equal(agentResponse.status, 200);
  const { agentKey } = await agentResponse.json();
  const connect = async credential => {
    const client = new Client({ name: 'lifecycle-fixture', version: '1' });
    await client.connect(new StreamableHTTPClientTransport(new URL('/mcp', base),
      { requestInit: { headers: { Authorization: 'Bearer ' + credential } } }));
    t.after(() => client.close());
    return (name, args) => client.callTool({ name, arguments: { notebook_id, ...args } });
  };
  const devTool = await connect(dev);
  const agentTool = await connect(agentKey);
  const result = async promise => {
    const response = await promise;
    assert.equal(!!response.isError, false, JSON.stringify(response.content));
    return response.structuredContent;
  };
  const normal = (await result(devTool('add_note', { text: 'Normal', queue_for_ai: true }))).note;
  const urgent = (await result(devTool('add_note', { text: 'Urgent', priority: 'urgent', queue_for_ai: true }))).note;
  const page = await result(devTool('get_ai_inbox', { order: 'priority', limit: 1 }));
  assert.deepEqual(page.notes.map(note => note.id), [urgent.id]);
  assert.equal(page.total, 2);
  assert.deepEqual((await result(devTool('get_ai_inbox', { order: 'priority', limit: 1, cursor: page.nextCursor })))
    .notes.map(note => note.id), [normal.id]);

  const contenders = [devTool, agentTool], claim = { noteId: urgent.id, agentId: 'same-label' };
  const admissions = await Promise.all(contenders.map(tool => tool('claim_note', claim)));
  assert.deepEqual(admissions.map(r => !!r.isError).sort(), [false, true]);
  const won = admissions.findIndex(r => !r.isError);
  const winner = contenders[won], loser = contenders[1 - won];
  assert.equal((await loser('release_note', claim)).isError, true);
  const args = { note_id: urgent.id, version: urgent.version, summary: 'Updated the review item.',
    agent_id: claim.agentId, verification: { outcome: 'passed', summary: 'Fixture regression checked.' } };
  assert.equal((await loser('resolve_note', args)).isError, true);
  const resolved = (await result(winner('resolve_note', args))).note;
  assert.equal(resolved.status, 'fixed');
  assert.equal(resolved.after, undefined);
  assert.deepEqual(resolved.history.at(-1).verification, args.verification);
  assert.equal((await result(winner('resolve_note', args))).replayed, true);
  assert.deepEqual((await result(devTool('get_ai_inbox', { status: 'fixed' }))).notes.map(note => note.id), [urgent.id]);
  const firstReply = (await result(devTool('reply_note', { note_id: urgent.id, text: 'First reply' }))).note.replies[0];
  await result(agentTool('reply_note', { note_id: urgent.id, text: 'Threaded reply', parent_reply_id: firstReply.id }));
  const context = await result(devTool('get_note_context', { noteId: urgent.id }));
  assert.equal(context.replies[1].parentReplyId, firstReply.id);
  assert.equal(context.aiClaimPrincipal, undefined);
  assert.equal((await http('/api/notebooks/' + notebook_id + '/feedback/' + normal.id + '/resolve',
    dev, { status: 'approved', version: 1, operationId: randomUUID(), fixSummary: 'Wrong role' })).status, 400);

  assert.equal((await http('/api/dev/agent-key', agentKey, { action: 'rotate' })).status, 401);
  const rotation = await http('/api/dev/agent-key', dev, { action: 'rotate' });
  assert.equal(rotation.status, 200);
  const { agentKey: rotated } = await rotation.json();
  assert.notEqual(rotated, agentKey);
  assert.equal((await http('/api/notebooks', agentKey)).status, 401);
  assert.equal((await http('/api/notebooks', rotated)).status, 200);
  const revocation = await http('/api/dev/agent-key', dev, { action: 'revoke' });
  assert.equal(revocation.status, 200);
  assert.deepEqual(await revocation.json(), { revoked: true });
  const denied = await http('/mcp', rotated);
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get('WWW-Authenticate'), 'Bearer');
  assert.equal((await http('/api/notebooks/' + notebook_id, dev)).status, 200);
});
