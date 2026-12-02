const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const { once } = require('node:events');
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

test('terminal outbox stops clear stored entries and do not retry', async () => {
  const source = fs.readFileSync('public/client-review.js', 'utf8');
  const elements = new Map(['client-batch', 'client-batch-message', 'client-batch-undo', 'client-batch-retry'].map(id => [id, { hidden: false, onclick: null, onpointerdown: null, textContent: '' }]));
  const data = new Map([['draft.client-outbox', JSON.stringify([{ id: 'pending', body: { text: 'note' } }])]]);
  const document = { getElementById: id => elements.get(id), addEventListener() {}, querySelector() { return null; } };
  const context = { document, window: { addEventListener() {} }, sessionStorage: { getItem: key => data.get(key) || null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) },
    createClientBatcher: () => ({ update() {}, undo() {}, flushNow() {} }), setTimeout, clearTimeout, Promise, Map, Symbol, crypto: { randomUUID: () => 'id' } };
  vm.runInNewContext(source + '\nglobalThis.create = createClientReview;', context);
  let calls = 0, unavailable;
  const client = context.create({ preview: { inputActive: () => false, draftAnnotations: () => [], viewport: () => ({ width: 1, height: 1 }) }, send: async () => { calls++; throw { status: 401 }; }, persist() {}, saved() {}, snapshots: Promise.resolve({}), onUnavailable: value => { unavailable = value; } });
  client.start('draft');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls, 1);
  assert.equal(unavailable, true);
  assert.equal(data.has('draft.client-outbox'), false);

  data.set('draft.client-outbox', JSON.stringify([{ id: 'pending', body: { text: 'note' } }]));
  const second = context.create({ preview: { inputActive: () => false, draftAnnotations: () => [], viewport: () => ({ width: 1, height: 1 }) }, send: async () => {}, persist() {}, saved() {}, snapshots: Promise.resolve({}) });
  second.start('draft'); second.stop({ clearOutbox: true });
  assert.equal(data.has('draft.client-outbox'), false);
});

test('terminal 403 and 404 sends purge restored outbox and stop retries', async () => {
  for (const status of [403, 404]) {
    const source = fs.readFileSync('public/client-review.js', 'utf8');
    const elements = new Map(['client-batch', 'client-batch-message', 'client-batch-undo', 'client-batch-retry'].map(id => [id, { hidden: false }]));
    let stored = JSON.stringify([{ id: 'pending', body: { text: 'note' } }]), calls = 0;
    const context = { document: { getElementById: id => elements.get(id), addEventListener() {}, querySelector() { return null; } }, window: { addEventListener() {} },
      sessionStorage: { getItem: () => stored, setItem: (_key, value) => { stored = value; }, removeItem: () => { stored = null; } }, createClientBatcher: () => ({ update() {}, undo() {}, flushNow() {} }), setTimeout, clearTimeout, Promise, Map, Symbol };
    vm.runInNewContext(source + '\nglobalThis.create = createClientReview;', context);
    const client = context.create({ preview: { inputActive: () => false, draftAnnotations: () => [], viewport: () => ({ width: 1, height: 1 }) }, send: async () => { calls++; throw { status }; }, persist() {}, saved() {}, snapshots: Promise.resolve({}), onUnavailable() {} });
    client.start('draft'); await new Promise(resolve => setImmediate(resolve));
    assert.equal(stored, null); client.start('draft'); await new Promise(resolve => setImmediate(resolve)); assert.equal(calls, 1);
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

test('client browse retries missing local snapshots and triggers Live URL capture before leaving', async t => {
  const sampleUrl = 'data:image/webp;base64,UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==';
  const source = fs.readFileSync('public/client-review.js', 'utf8');
  const batcher = fs.readFileSync('public/client-batcher.js', 'utf8');

  function setup(capturePreview, preloaded = false) {
    const ids = ['client-batch', 'client-batch-message', 'client-batch-undo', 'client-batch-retry', 'client-capture-preview', 'client-save-note'];
    const elements = new Map(ids.map(id => [id, { hidden: false, disabled: false, textContent: '', focus() {} }]));
    const sent = [], modes = [], drafts = [];
    let shots = 0;
    const mark = { id: 'stroke-1', type: 'stroke', width: 0.5, points: [{ x: 0.2, y: 0.2 }] };
    if (preloaded) drafts.push(mark);
    const preview = {
      clientView: () => ({ key: 'view-1', viewport: { width: 400, height: 600 } }),
      takeSnapshot: async () => (++shots === 1 ? null : { url: sampleUrl, width: 400, height: 600 }),
      draftAnnotations: () => (sent.length ? [] : drafts),
      hasMark: () => true, inputActive: () => false, freeze() {}, clearCaptured() {},
      setMode: mode => modes.push(mode),
      viewport: () => ({ width: 400, height: 600 })
    };
    const context = {
      document: { getElementById: id => elements.get(id), addEventListener() {}, querySelector() { return null; } },
      window: { addEventListener() {} }, sessionStorage: { getItem() {}, setItem() {}, removeItem() {} },
      roundPosition: value => Math.round(value * 100) / 100,
      Blob, setTimeout, clearTimeout, performance, Promise, Map, Set, Symbol,
      crypto: { randomUUID: () => '11111111-1111-4111-8111-111111111111' }
    };
    vm.runInNewContext(batcher + '\n' + source + '\nglobalThis.create = createClientReview;', context);
    const review = context.create({
      preview, persist() {}, saved() {}, clearLive() {}, author: () => 'Client',
      snapshots: Promise.resolve({ cacheSnapshot: async () => {}, imageBlob: () => new Blob(), webpDataUrl: async () => sampleUrl }),
      capturePreview,
      send: async body => { sent.push(body); return { note: { before: body.snapshot } }; }
    });
    t.after(() => review.stop());
    review.start('draft-key');
    if (!preloaded) {
      drafts.push(mark);
      review.mark('stroke-1');
      review.update();
    }
    return { review, elements, sent, modes, getShots: () => shots };
  }

  const local = setup();
  local.review.browse();
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.equal(local.getShots(), 2);
  assert.equal(local.sent.length, 1);
  assert.ok(local.sent[0].snapshot?.data);

  const restored = setup(undefined, true);
  restored.review.browse();
  await new Promise(resolve => setTimeout(resolve, 320));
  assert.equal(restored.getShots(), 2);
  assert.equal(restored.sent.length, 1);
  assert.ok(restored.sent[0].snapshot?.data);

  let deny = true;
  const live = setup(async () => {
    if (deny) throw Error('Capture canceled. Try again and choose This Tab.');
    return { blob: new Blob(['webp'], { type: 'image/webp' }), width: 400, height: 600 };
  });
  assert.equal(live.elements.get('client-save-note').hidden, true);
  assert.equal(live.review.browse(), false);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(live.elements.get('client-save-note').hidden, false);
  assert.equal(live.sent.length, 0);
  deny = false;
  assert.equal(live.review.browse(), false);
  await new Promise(resolve => setTimeout(resolve, 40));
  assert.equal(live.sent.length, 1);
  assert.ok(live.sent[0].snapshot?.data);
  assert.deepEqual(live.modes, ['browse']);
});
