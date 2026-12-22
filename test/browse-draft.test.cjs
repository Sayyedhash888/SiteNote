const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { randomUUID } = require('node:crypto');
const vm = require('node:vm');
const source = readFileSync('public/client-review.js', 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));

function harness(t, { shared, send, capture, scroll, online = true, direct = false, marks = [], relayed = false,
  saved = () => {}, sessionStorage = { length: 0 }, getRoute = () => '/' } = {}) {
  const local = shared?.local ?? new Map(), pending = shared?.pending ?? new Map();
  const browser = { onLine: online };
  const events = new Map(), elements = new Map(), sent = [], actions = [];
  const storage = {
    notebookMeta: async (key, value) => value === undefined ? local.get(key) : local.set(key, value),
    listPendingCommits: async () => [...pending.values()].map(entry => structuredClone(entry)),
    storePendingCommit: async (_, entry, remove) => remove ? pending.delete(entry.id) : pending.set(entry.id, structuredClone(entry)),
    prepareSnapshot: async () => ({ id: randomUUID(), width: 400, height: 600, data: 'fixture' })
  };
  const localStorage = { getItem: key => local.has(key) ? JSON.stringify(local.get(key)) : null,
    setItem: (key, value) => local.set(key, JSON.parse(value)), removeItem: key => local.delete(key) };
  const classList = { add() {}, remove() {}, toggle() {} };
  const context = { window: { addEventListener: (key, fn) => events.set(key, fn), removeEventListener: key => events.delete(key) },
    document: { querySelectorAll: () => [], getElementById: id => {
      if (!elements.has(id)) elements.set(id, { dataset: {}, classList, hidden: true });
      return elements.get(id);
    } }, localStorage, sessionStorage, structuredClone, navigator: browser, crypto: { randomUUID },
    confirm: () => true, setTimeout: () => 1, clearTimeout() {} };
  vm.runInNewContext(source + '\nglobalThis.create = createClientReview;', context);
  let mode = 'browse', text = '', capturedView = false;
  const viewport = { width: 400, height: 600 };
  const client = context.create({
    local: relayed,
    preview: { draftAnnotations: () => [], canSnapshot: () => relayed, mode: () => mode, setMode: value => { mode = value; actions.push(value); },
      finishInput: () => actions.push('flush'), viewport: () => viewport, clientView: () => ({ viewport, scroll, key: scroll?.y }),
      isDirect: () => direct, textAnnotations: () => [], drawing: () => marks, clearCaptured() {}, restoreDraft() {},
      capturedView: () => capturedView,
      showCapturedView: image => {
        capturedView = !!image;
        if (image) actions.push('hold captured view');
      } },
    getText: () => text, clearText: next => { text = next; }, getRoute,
    storage: Promise.resolve(storage), getCanvas: () => undefined, managed: () => false,
    composite: async (image, canvas, legacy, managed, transparent) => image || (transparent ? { drawingOnly: true } : null),
    label: () => 'Saved', author: () => 'Client', saved, notify() {},
    capturePreview: (_, __, retry) => { actions.push(retry ? 'retry capture' : 'capture'); return capture ? capture() : null; },
    pinFor: () => ({}), onUnavailable: code => actions.push(code), send: async body => {
      sent.push(structuredClone(body));
      return send ? send(body) : { note: {} };
    }
  });
  t.after(() => client.stop());
  return { client, actions, sent, pending, local, events, browser, elements, capturedView: () => capturedView,
    input: (value, next = 'text') => { text = value; mode = next; client.update(); } };
}

test('typing stays private across pagehide, and undoing back to clean sends nothing', async t => {
  const h = harness(t);
  await h.client.start('tab');
  h.input('');
  assert.equal(h.client.phase(), 'MARKUP_CLEAN');
  assert.equal(await h.client.browse(), true);
  assert.deepEqual(h.actions, ['flush', 'browse']);
  h.input('Draft');
  h.events.get('pagehide')();
  assert.ok(h.events.has('beforeunload'));
  assert.equal(h.sent.length, 0);
  assert.ok(h.local.has('unsaved_draft:tab:/'));
  h.input('');
  await h.client.browse();
  assert.equal(h.sent.length, 0);
  assert.equal(h.actions.filter(action => action === 'capture').length, 0);
  assert.equal(h.events.has('beforeunload'), false);
});

test('a local mark starts one private still and releases Browse before capture finishes', async t => {
  let release;
  const h = harness(t, { relayed: true, scroll: { y: 100 }, capture: () => new Promise(resolve => { release = resolve; }) });
  await h.client.start('local');
  h.input('typing');
  h.input('final text');
  const saved = h.client.browse();
  assert.deepEqual(h.actions, ['capture', 'flush', 'browse']);
  assert.equal(h.local.get('unsaved_draft:local:/').text, 'final text');
  assert.equal(h.sent.length, 0);
  release({});
  assert.equal(await saved, true);
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].text, 'final text');
  assert.ok(h.sent[0].snapshot);
});

test('clearing the final edit releases the old still even at the same scroll position', async t => {
  let closed = 0;
  const h = harness(t, { relayed: true, capture: async () => ({ close() { closed++; } }) });
  await h.client.start('tab');
  h.input('first');
  h.input('');
  h.input('replacement');
  await tick();
  assert.deepEqual(h.actions, ['capture', 'capture']);
  assert.equal(closed, 1);
  await h.client.browse();
  assert.equal(closed, 2);
});

test('a rendering failure after acknowledgement cannot resurrect a saved operation', async t => {
  const h = harness(t, { capture: () => ({}), saved() { throw Error('render failed'); } });
  await h.client.start('tab');
  h.input('accepted');
  await h.client.browse();
  await tick();
  assert.equal(h.pending.size, 0);
  assert.equal(h.sent.length, 1);
  assert.equal(h.client.pendingNotes().length, 0);
});

test('broken session records do not hide later frozen notes or replace valid database copies', async t => {
  const entry = id => ({ id, body: { text: id, snapshot: { data: 'fixture' } } });
  const pending = new Map([['first', entry('first')]]);
  const records = ['{"id":"first"}', '{', JSON.stringify(entry('last'))];
  const h = harness(t, { shared: { pending }, sessionStorage: {
    length: records.length, key: i => 'sitenote.pending:tab:' + ['first', 'bad', 'last'][i],
    getItem: name => records[['first', 'bad', 'last'].indexOf(name.split(':').at(-1))],
    removeItem() {}
  } });
  await h.client.start('tab');
  await tick();
  assert.deepEqual(h.sent.map(body => body.text), ['first', 'last']);
});

test('a scrolled local preview does not reuse the previous view’s draft image', async t => {
  const scroll = { y: 10 };
  const h = harness(t, { relayed: true, scroll, capture: async () => ({}) });
  await h.client.start('local');
  h.input('mark');
  await tick();
  scroll.y = 500;
  assert.equal(await h.client.browse(), true);
  assert.equal(h.actions.filter(action => action === 'capture').length, 2);
});

test('rapid Browse freezes one payload, switches before sending, and leaves a second draft independent', async t => {
  let captured, reply;
  const h = harness(t, { scroll: { x: 0, y: 0 }, capture: () => new Promise(resolve => { captured = resolve; }),
    send: () => new Promise(resolve => { reply = resolve; }) });
  await h.client.start('tab');
  h.input('first draft');
  const first = h.client.browse();
  const second = h.client.browse();
  assert.equal(h.client.phase(), 'COMMITTING_TO_BROWSE');
  assert.deepEqual(h.actions, ['flush', 'capture']);
  captured({});
  await Promise.all([first, second]);
  assert.deepEqual(h.actions, ['flush', 'capture', 'browse']);
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].text, 'first draft');
  assert.ok(h.sent[0].snapshot);
  h.input('second draft');
  reply({ note: {} });
  await tick();
  assert.equal(h.client.phase(), 'MARKUP_DIRTY');
  assert.equal(h.local.get('unsaved_draft:tab:/').text, 'second draft');
});

test('offline queue recovers a frozen operation ID and a 410 preserves the note and screenshot', async t => {
  const h = harness(t, { online: false, capture: () => ({}) });
  await h.client.start('tab');
  h.input('keep this');
  await h.client.browse();
  await tick();
  assert.equal(h.sent.length, 0);
  const saved = [...h.pending.values()][0];
  assert.ok(saved.body.snapshot);
  h.client.stop();
  const retry = harness(t, { shared: h, send: async () => { throw { status: 410, code: 'LINK_EXPIRED' }; } });
  await retry.client.start('tab');
  await tick();
  assert.equal(retry.sent[0].operationId, saved.body.operationId);
  assert.ok(retry.actions.includes('LINK_EXPIRED'));
  assert.equal(retry.client.draftText(), 'keep this');
  assert.equal((await retry.client.exportEvidence()).id, saved.body.snapshot.id);
});

test('failed capture holds the original draft across pagehide and reload; retry sends it once', async t => {
  const h = harness(t, { capture: () => { throw Error('Capture unavailable'); } });
  await h.client.start('tab');
  h.input('Keep this markup');
  let switched = false;
  assert.equal(await h.client.browse({ sendToAi: true, afterCapture: () => { switched = true; } }), false);
  h.events.get('pagehide')();
  h.events.get('online')();
  await tick();
  assert.equal(switched, false);
  assert.deepEqual(h.actions, ['flush', 'capture']);
  assert.equal(h.client.phase(), 'MARKUP_DIRTY');
  assert.equal(h.sent.length, 0);
  assert.equal(h.pending.size, 0);
  assert.equal(h.local.get('unsaved_draft:tab:/').text, 'Keep this markup');
  assert.match(h.elements.get('client-batch-message').textContent, /Draft not shared.*Retry capture.*add a screenshot.*Capture unavailable/);
  for (const id of ['client-batch-retry-capture', 'client-batch-attach']) assert.equal(h.elements.get(id).hidden, false);
  h.client.stop();
  const retry = harness(t, { shared: h, capture: () => ({}) });
  await retry.client.start('tab');
  assert.equal(retry.sent.length, 0);
  assert.equal(retry.client.draftText(), 'Keep this markup');
  assert.equal(retry.elements.get('client-batch-retry-capture').hidden, false);
  assert.equal(await retry.elements.get('client-batch-retry-capture').onclick(), true);
  await tick();
  assert.deepEqual(retry.actions, ['text', 'flush', 'retry capture', 'browse']);
  assert.equal(retry.sent.length, 1);
  assert.ok(retry.sent[0].sendToAi);
  assert.equal(retry.sent[0].text, 'Keep this markup');
  assert.ok(retry.sent[0].snapshot?.data);
  assert.equal(retry.client.phase(), 'BROWSE_IDLE');
});

test('file attachment can complete the private draft when capture never becomes available', async t => {
  const h = harness(t);
  await h.client.start('tab');
  h.input('Keep attachment');
  assert.equal(await h.client.browse({ sendToAi: true }), false);
  await h.client.browse({ image: {}, imageViewport: { width: 555, height: 333 } });
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].text, 'Keep attachment');
  assert.deepEqual(h.sent[0].viewport, { width: 555, height: 333 });
  assert.ok(h.sent[0].snapshot?.data);
  assert.ok(h.sent[0].sendToAi);
  assert.equal(h.actions.filter(x => x === 'capture').length, 1);
});

test('pagehide during capture does not submit after leaving, or switch views', async t => {
  let complete;
  const h = harness(t, { capture: () => new Promise(resolve => { complete = resolve; }) });
  await h.client.start('tab');
  h.input('Leaving while waiting');
  let switched = false;
  const save = h.client.browse({ afterCapture() { switched = true; } });
  h.events.get('pagehide')();
  complete({});
  assert.equal(await save, false);
  await tick();
  assert.equal(switched, false);
  assert.equal(h.sent.length, 0);
  assert.equal(h.pending.size, 0);
  assert.equal(h.local.get('unsaved_draft:tab:/').text, 'Leaving while waiting');
});

test('old stored markup-only commits require draft recovery; reconnect cannot post them', async t => {
  const pending = new Map([['old', { id: 'old', order: 1, body: { text: 'From an older client' } }]]);
  const h = harness(t, { shared: { pending } });
  await h.client.start('tab');
  await h.events.get('online')();
  assert.equal(h.sent.length, 0);
  assert.equal(h.elements.get('client-batch-recover').hidden, false);
  h.elements.get('client-batch-recover').onclick();
  await tick();
  assert.equal(h.pending.size, 0);
  assert.equal(h.client.draftText(), 'From an older client');
  assert.equal(h.elements.get('client-batch-attach').hidden, false);
});

test('a successful note response without evidence does not confirm a snapshot', async t => {
  const h = harness(t, { capture: () => ({}), send: async () => ({ note: { id: 'note' } }) });
  await h.client.start('tab');
  h.input('Keep this markup');
  await h.client.browse();
  await tick();
  assert.ok(h.sent[0].snapshot);
  assert.match(h.elements.get('client-batch-message').textContent, /server did not confirm a saved image/);
});

test('Browse shares a captured Live URL draft without freezing the preview', async t => {
  const h = harness(t, { capture: () => ({}) });
  await h.client.start('tab');
  h.input('Keep the live annotation');
  assert.equal(await h.client.browse(), true);
  await tick();
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].canvas_composited, true);
  assert.equal(h.sent[0].snapshot.data, 'fixture');
  assert.equal(h.capturedView(), false);
});

test('explicitly sharing a Live URL note keeps its captured view until Browse', async t => {
  const h = harness(t, { capture: () => ({}) });
  await h.client.start('tab');
  h.input('Keep the evidence on screen');
  assert.equal(await h.client.browse({ keepView: true }), true);
  await tick();
  assert.equal(h.capturedView(), true);
  assert.equal(await h.client.browse(), true);
  assert.equal(h.capturedView(), false);
  assert.equal(h.sent.length, 1);
});

test('the first marked Live URL view stays visible when the browser cannot track it', async t => {
  const h = harness(t, { direct: true, capture: () => ({}), marks: [{ points: [[10, 20]], size: .5 }] });
  await h.client.start('tab');
  h.input('First note');
  await h.client.browse();
  await tick();
  assert.equal(h.capturedView(), true);
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0].strokes.length, 1);
  await h.client.browse();
  assert.equal(h.capturedView(), false);
});

test('a blocked text note stays queued until the original page is open', async t => {
  let route = '/elsewhere';
  const pending = new Map([['old', { id: 'old', body: { text: 'Keep me' }, canvas: { route_path: '/original', ops: [] } }]]);
  const h = harness(t, { shared: { pending }, getRoute: () => route });
  await h.client.start('tab');
  h.elements.get('client-batch-recover').onclick();
  await tick();
  assert.equal(pending.size, 1);
  assert.equal(h.client.dirty(), false);
  route = '/original';
  h.elements.get('client-batch-recover').onclick();
  await tick();
  assert.equal(pending.size, 0);
  assert.equal(h.client.draftText(), 'Keep me');
  assert.equal(h.sent.length, 0);
});

test('restored saves keep submission order and a rejected save can be opened as a private draft', async t => {
  const pending = new Map([
    ['earlier-in-storage', { id: 'earlier-in-storage', order: 2, body: { text: 'Second draft', snapshot: { data: 'fixture' } } }],
    ['later-in-storage', { id: 'later-in-storage', order: 1, body: { text: 'First draft', snapshot: { data: 'fixture' } } }]
  ]);
  const h = harness(t, { shared: { pending }, send: async body => {
    if (body.text === 'First draft') throw { status: 409 };
    return { note: {} };
  } });
  await h.client.start('tab');
  await tick();
  assert.deepEqual(h.sent.map(body => body.text), ['First draft']);
  assert.equal(h.elements.get('client-batch-retry').hidden, true);
  assert.equal(h.elements.get('client-batch-recover').hidden, false);
  h.elements.get('client-batch-recover').onclick();
  await tick();
  assert.deepEqual(h.sent.map(body => body.text), ['First draft', 'Second draft']);
  assert.equal(h.client.draftText(), 'First draft');
  assert.equal(h.client.phase(), 'MARKUP_DIRTY');
  assert.equal(h.local.get('unsaved_draft:tab:/').text, 'First draft');
});
