const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createStore, publicNote } = require('../review-model');
const { developerReview } = require('../review-developer');
const { createReviewMcp } = require('../review-mcp');

async function inbox(t) {
  const rows = new Map();
  const storage = { sessions: () => [...rows.values()], write: (owner, payload) => rows.set(owner, { owner, payload }) };
  let store = createStore(storage);
  const { owner } = store.create({ name: 'Inbox' });
  const add = (sendToAi = true) => store.add(store.find(owner), 'owner', {
    operationId: randomUUID(), text: 'Fix the header', viewport: { width: 100, height: 100 }, strokes: [], sendToAi
  }).note;
  const first = add();
  const second = add();
  const unqueued = add(false);
  const connect = async () => {
    const mcp = createReviewMcp(developerReview(store, owner, () => false, () => {}));
    const client = new Client({ name: 'inbox-test', version: '1' });
    const [clientWire, serverWire] = InMemoryTransport.createLinkedPair();
    t.after(() => Promise.all([client.close(), mcp.close()]));
    await mcp.connect(serverWire);
    await client.connect(clientWire);
    return (name, args = {}) => client.callTool({ name, arguments: args });
  };
  return { first, second, unqueued, call: await connect(),
    saved: id => publicNote(store.find(owner).notes.find(note => note.id === id)),
    restart: () => { store = createStore(storage); return connect(); } };
}

function success(result) {
  assert.equal(!!result.isError, false, result.content[0].text);
  return result.structuredContent;
}

function conflict(result) {
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /already claimed|lease belongs/i);
}

test('claim_note acquires one durable lease, conflicts with a concurrent agent, and preserves the note version', async t => {
  const { first, unqueued, call, saved, restart } = await inbox(t);
  const claim = agentId => call('claim_note', { noteId: first.id, agentId, ttlSeconds: 60 });
  const results = await Promise.all([claim('alpha'), claim('beta')]);
  assert.equal(results.filter(result => !result.isError).length, 1, JSON.stringify(results));
  const details = success(results.find(result => !result.isError));
  conflict(results.find(result => result.isError));
  assert.ok(['alpha', 'beta'].includes(details.claimedBy));
  assert.equal(Date.parse(details.leaseExpiresAt) - Date.parse(details.claimedAt), 60000);
  assert.deepEqual(success(await claim(details.claimedBy)), details);
  const afterRestart = await restart();
  conflict(await afterRestart('claim_note', { noteId: first.id, agentId: 'gamma' }));
  assert.equal(saved(first.id).version, first.version);
  assert.equal(saved(first.id).claimedBy, undefined);
  const rejected = await call('claim_note', { noteId: unqueued.id, agentId: 'alpha' });
  assert.equal(rejected.isError, true);
  assert.match(rejected.content[0].text, /not queued/i);
});

test('expired inbox leases disappear and another agent can claim the note', async t => {
  const { first, call } = await inbox(t);
  const start = Date.now();
  const now = t.mock.method(Date, 'now', () => start);
  success(await call('claim_note', { noteId: first.id, agentId: 'alpha', ttlSeconds: 1 }));
  now.mock.mockImplementation(() => start + 1000);
  const view = success(await call('get_ai_inbox', { claimStatus: 'unclaimed' }));
  assert.equal(view.notes.find(note => note.id === first.id).claimedBy, undefined);
  assert.equal(success(await call('claim_note', { noteId: first.id, agentId: 'beta' })).claimedBy, 'beta');
});

test('release_note checks ownership, supports a forced release and leaves the note queued', async t => {
  const { first, call } = await inbox(t);
  const args = { noteId: first.id, agentId: 'alpha' };
  success(await call('claim_note', args));
  conflict(await call('release_note', { ...args, agentId: 'beta' }));
  assert.equal(success(await call('release_note', args)).released, true);
  assert.equal(success(await call('release_note', args)).released, false);
  success(await call('claim_note', args));
  assert.equal(success(await call('release_note', { ...args, agentId: 'beta', force: true })).released, true);
  assert.equal(success(await call('claim_note', { ...args, agentId: 'beta' })).claimedBy, 'beta');
});

test('get_ai_inbox preserves its default shape and can filter by active claim status', async t => {
  const { first, second, call } = await inbox(t);
  const initial = success(await call('get_ai_inbox'));
  assert.equal(initial.id, second.id);
  assert.deepEqual(initial.notes.map(note => note.id), [first.id, second.id]);
  const claim = success(await call('claim_note', { noteId: second.id, agentId: 'alpha' }));
  const all = success(await call('get_ai_inbox'));
  assert.equal(all.id, second.id);
  assert.equal(all.notes[0].claimedBy, undefined);
  for (const key of ['claimedBy', 'claimedAt', 'leaseExpiresAt']) {
    assert.equal(all[key], claim[key]);
    assert.equal(all.notes[1][key], claim[key]);
  }
  assert.deepEqual(success(await call('get_ai_inbox', { claimStatus: 'unclaimed' })).notes.map(note => note.id), [first.id]);
  assert.deepEqual(success(await call('get_ai_inbox', { claimStatus: 'claimed' })).notes.map(note => note.id), [second.id]);
});

test('MCP fix honors the active lease and leaves the legacy fix path usable for unclaimed notes', async t => {
  const { first, second, call } = await inbox(t);
  const fix = { noteId: first.id, version: first.version, fixSummary: 'Aligned the header' };
  success(await call('claim_note', { noteId: first.id, agentId: 'alpha' }));
  conflict(await call('mark_fix_ready', fix));
  conflict(await call('mark_fix_ready', { ...fix, agentId: 'beta' }));
  assert.equal(success(await call('mark_fix_ready', { ...fix, agentId: 'alpha' })).status, 'fixed');
  assert.equal(success(await call('mark_fix_ready', { ...fix, agentId: 'alpha' })).replayed, true);
  assert.deepEqual(success(await call('get_ai_inbox')).notes.map(note => note.id), [second.id]);
  assert.equal(success(await call('mark_fix_ready', { ...fix, noteId: second.id })).status, 'fixed');
});
