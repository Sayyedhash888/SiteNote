const { test } = require('node:test');
const assert = require('node:assert/strict');
const { hostSource, selectSource } = require('../public/bridge-host');
const { createStore, ReviewError } = require('../review-model');
const { formatReviewUpdate } = require('../public/review-summary');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { join } = require('node:path');
const { tmpdir } = require('node:os');

function memoryStore() {
  const records = new Map();
  return createStore({ sessions: () => [...records].map(([owner, payload]) => ({ owner, payload })),
    write: (owner, payload) => records.set(owner, payload), readImage: () => undefined }, () => Math.random().toString(36).slice(2));
}
function review() {
  const store = memoryStore();
  const { owner, guest } = store.create({ name: 'Review', url: 'https://example.com', mode: 'client' });
  const session = store.find(owner);
  const { note } = store.add(session, 'guest', { operationId: 'initial-operation-1234', text: 'Fix header', viewport: { width: 800, height: 600 }, strokes: [], author: ' Client\nName ' });
  return { store, session: store.find(owner), owner, guest, note };
}
function expectStatus(fn, status) { assert.throws(fn, error => error instanceof ReviewError && error.status === status); }

test('bridge responses include nosniff for generated and streamed documents', async t => {
  const root = await mkdtemp(join(tmpdir(), 'sitenote-security-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, 'index.html'), '<h1>Site</h1>');
  const server = await hostSource(await selectSource('--dir', root));
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }));
  const port = server.address().port;
  for (const route of ['/', '/index.html']) {
    const response = await fetch(`http://127.0.0.1:${port}${route}`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  }
});

test('thread replies sanitize authors and enforce limits, roles, and expiry', () => {
  const { store, owner, note, guest } = review();
  let session = store.find(owner);
  const author = 'A\u0000'.repeat(80) + 'tail';
  const reply = store.addReply(session, 'guest', note.id, { text: 'Hello', author }).note.replies[0];
  assert.equal(reply.author.length, 60); assert.equal(reply.author.includes('\u0000'), false);
  session = store.find(owner);
  assert.equal(store.addReply(session, 'owner', note.id, { text: 'Owner reply' }).note.replies[1].author, 'Dev');
  session = store.find(owner);
  expectStatus(() => store.addReply(session, 'guest', note.id, { text: 'x'.repeat(1001) }), 400);
  for (let i = 2; i < 50; i++) { store.addReply(session, 'owner', note.id, { text: 'reply ' + i }); session = store.find(owner); }
  expectStatus(() => store.addReply(session, 'owner', note.id, { text: 'overflow' }), 409);
  const solo = memoryStore(); const soloKeys = solo.create({ name: 'Solo', url: 'https://example.com', mode: 'solo' });
  let soloSession = solo.find(soloKeys.owner); const { note: soloNote } = solo.add(soloSession, 'owner', { operationId: 'solo-operation-12345', text: 'Note', viewport: { width: 1, height: 1 }, strokes: [] });
  soloSession = solo.find(soloKeys.owner);
  expectStatus(() => solo.addReply(soloSession, 'guest', soloNote.id, { text: 'No' }), 403);
  assert.equal(solo.addReply(soloSession, 'owner', soloNote.id, { text: 'Allowed' }).note.replies.length, 1);
  session.guestExpiresAt = Date.now() - 1;
  expectStatus(() => store.addReply(session, 'guest', note.id, { text: 'Expired' }), 404);
  assert.ok(guest);
});

test('WhatsApp and Slack summary reports current counts, ready items, and guest link', () => {
  assert.equal(formatReviewUpdate({ guest: 'guest-key', notes: [
    { status: 'fixed', text: 'Hero spacing' }, { status: 'fixed', text: 'Footer link' },
    { status: 'open', text: 'Open item' }, { status: 'approved', text: 'Done' }
  ] }, 'https://review.example'), 'SiteNote Review Update: 2 ready for your check, 1 open\n- Hero spacing\n- Footer link\nhttps://review.example/r/guest-key');
});
