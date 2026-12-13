const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { createStore, publicNote } = require('../review-model');

function fixture() {
  const rows = new Map();
  const storage = { sessions: () => [...rows.values()], write: (owner, payload) => rows.set(owner, { owner, payload }) };
  let store = createStore(storage);
  const { owner } = store.create({ name: 'Lifecycle' });
  const session = () => store.find(owner);
  const add = (changes, role = 'owner') => store.add(session(), role, {
    operationId: randomUUID(), text: 'Review item', viewport: { width: 100, height: 100 }, strokes: [], ...changes
  });
  return { get store() { return store; }, session, add, restart() { store = createStore(storage); } };
}

test('only owners can persist priority, and retries cannot change it', () => {
  const { session, add } = fixture();
  assert.throws(() => add({ priority: 'urgent' }, 'guest'), { status: 403 });
  assert.throws(() => add({ priority: 'highest' }), { status: 400 });
  const changes = { priority: 'urgent', operationId: randomUUID() };
  const first = add(changes).note;
  assert.equal(publicNote(first).priority, 'urgent');
  assert.equal(add(changes).replayed, true);
  assert.throws(() => add({ ...changes, priority: 'normal' }), { status: 409 });
  assert.equal(add().note.priority, undefined);
  assert.equal(session().notes.length, 2);
});

test('parent replies are scoped to their note, persist after restart, and bind the retry', () => {
  const f = fixture();
  const first = f.add().note.id, second = f.add().note.id;
  const reply = (note, body) => f.store.addReply(f.session(), 'owner', note, body);
  const parent = reply(first, { text: 'Parent' }).note.replies[0].id;
  assert.throws(() => reply(second, { text: 'Wrong thread', parentReplyId: parent }), { status: 400 });
  const childBody = { text: 'Child', parentReplyId: parent, operationId: randomUUID() };
  const child = reply(first, childBody).note.replies[1].id;
  f.restart();
  assert.equal(reply(first, childBody).replayed, true);
  assert.throws(() => reply(first, { ...childBody, parentReplyId: undefined }), { status: 409 });
  const note = f.session().notes.find(item => item.id === first);
  assert.deepEqual(publicNote(note).replies.map(({ id, parentReplyId }) => [id, parentReplyId]), [[parent, undefined], [child, parent]]);
});

test('reported verification normalizes retries and does not satisfy approval evidence', () => {
  const f = fixture();
  const id = f.add().note.id;
  const base = { status: 'fixed', version: 1, fixSummary: 'Fixed the issue', operationId: randomUUID() };
  const resolve = (changes, options = { agent: true }) =>
    f.store.transition(f.session(), 'owner', id, { ...base, ...changes }, options);
  const verification = { outcome: 'passed', summary: ' Ran the tests. ' };
  assert.throws(() => resolve({ verification: { ...verification, extra: true } }), { status: 400 });
  assert.throws(() => resolve({ verification }, {}), { status: 400 });
  const finished = publicNote(resolve({ verification }).note);
  assert.deepEqual(finished.history.at(-1).verification, { outcome: 'passed', summary: 'Ran the tests.' });
  assert.equal(finished.after, undefined);
  assert.equal(resolve({ verification: { outcome: 'passed', summary: 'Ran the tests.' } }).replayed, true);
  assert.throws(() => resolve({ verification: { outcome: 'failed', summary: 'Ran the tests.' } }), { status: 409 });
  assert.throws(() => f.store.transition(f.session(), 'guest', id,
    { status: 'approved', version: 2, reviewerName: 'Reviewer', operationId: randomUUID() }), { status: 409 });
});

test('managed claim ownership is bound without exposing principals, while old leases remain usable', () => {
  const f = fixture();
  const id = f.add({ sendToAi: true }).note.id;
  const lease = { agentId: 'same-agent-label' };
  const principal = 'private-first-principal';
  const claim = (action, claimPrincipal, extra) =>
    f.store.updateAiClaim(f.session(), id, action, { ...lease, ...extra }, { claimPrincipal });
  const first = claim('claim', principal);
  assert.equal(first.claimedBy, lease.agentId);
  f.restart();
  assert.throws(() => claim('claim', 'another-principal'), { status: 409 });
  assert.throws(() => claim('release', 'another-principal'), { status: 409 });
  assert.deepEqual(claim('claim', principal), first);
  const body = { ...lease, status: 'fixed', version: 1, fixSummary: 'Done', operationId: randomUUID() };
  const resolve = claimPrincipal => f.store.transition(f.session(), 'owner', id, body, { agent: true, claimPrincipal });
  assert.throws(() => resolve('another-principal'), { status: 409 });
  assert.doesNotMatch(JSON.stringify(publicNote(f.session().notes[0])), /private-first-principal|aiClaimPrincipal/);
  assert.equal(claim('release', 'another-principal', { force: true }).released, true);
  claim('claim');
  assert.equal(resolve(principal).note.status, 'fixed');
});
