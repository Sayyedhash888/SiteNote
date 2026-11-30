const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');

test('rapid typing keeps the countdown responsive and does not capture or store on ticks', () => {
  let now = 0, next = 0, sent = 0, captures = 0, stored = 0;
  const timers = new Map();
  const schedule = (fn, delay) => { timers.set(++next, { fn, at: now + delay }); return next; };
  function advance(ms) {
    const end = now + ms;
    while (true) {
      const due = [...timers].sort((a, b) => a[1].at - b[1].at)[0];
      if (!due || due[1].at > end) break;
      timers.delete(due[0]); now = due[1].at; due[1].fn();
    }
    now = end;
  }
  const elements = Object.fromEntries(['client-batch', 'client-batch-message', 'client-batch-undo', 'client-batch-retry'].map(id => [id, { hidden: false, textContent: '' }]));
  let text = '';
  const preview = {
    clientView: () => ({ key: 'view', viewport: { width: 400, height: 700 } }),
    takeSnapshot: () => { captures++; return Promise.resolve(null); },
    draftAnnotations: () => text ? [{ id: 'label', type: 'text', text, x: .5, y: .5 }] : [],
    hasMark: () => true, inputActive: () => true, viewport: () => ({ width: 400, height: 700 })
  };
  const context = { document: { getElementById: id => elements[id], addEventListener() {}, querySelector() {} },
    window: { addEventListener() {} }, sessionStorage: { getItem() {}, setItem() { stored++; }, removeItem() { stored++; } },
    performance: { now: () => now }, setTimeout: schedule, clearTimeout: id => timers.delete(id), Promise, Map, Set, Symbol };
  vm.runInNewContext(fs.readFileSync('public/client-batcher.js', 'utf8') + '\n' + fs.readFileSync('public/client-review.js', 'utf8') + '\nglobalThis.create = createClientReview;', context);
  const review = context.create({ preview, send: () => { sent++; }, persist() {}, saved() {}, snapshots: Promise.resolve({}) });
  review.start('key');
  review.mark('label');
  for (let i = 0; i < 250; i++) { text += 'a'; review.update(); advance(40); }
  assert.equal(elements['client-batch-message'].textContent, 'Saving in 10s');
  advance(15000);
  assert.equal(elements['client-batch-message'].textContent, 'Saving when you finish');
  assert.equal(text.length, 250);
  assert.equal(captures, 1);
  assert.equal(stored, 0);
  assert.equal(sent, 0);
});

test('live drafts debounce rapid changes and ignore guest echoes without touching the editor', () => {
  const source = fs.readFileSync('public/app.js', 'utf8');
  const functions = source.slice(source.indexOf('function queueLiveDraft()'), source.indexOf('function renderLiveDrafts()'));
  let now = 0, timerId = 0, rendered = 0;
  const timers = new Map(), sent = [];
  const editor = { value: '' };
  const context = { draftReady: true, state: { role: 'guest' }, liveReady: true, draftTimer: undefined, lastLiveDraft: 'null',
    liveDrafts: new Map(), socket: { readyState: 1, bufferedAmount: 0, send: value => sent.push(JSON.parse(value)) }, WebSocket: { OPEN: 1 },
    preview: { viewport: () => ({ width: 400, height: 700 }), liveStrokes: () => [], textAnnotations: () => [], isReady: () => true },
    $: () => editor, renderLiveDrafts: () => { rendered++; },
    setTimeout(fn, delay) { timers.set(++timerId, { fn, at: now + delay }); return timerId; }, clearTimeout: id => timers.delete(id) };
  vm.runInNewContext(functions, context);
  for (const char of 'mobile typing') { editor.value += char; context.queueLiveDraft(); now += 30; }
  assert.equal(sent.length, 0);
  assert.equal(timers.size, 1);
  context.receiveLiveDraft({ id: 'self', draft: { text: 'old' } });
  context.receiveLiveDraft({ id: 'self', draft: null });
  assert.equal(editor.value, 'mobile typing');
  assert.equal(rendered, 0);
  const timer = [...timers.values()][0]; now = timer.at; timer.fn();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].draft.text, editor.value);
  context.state.role = 'owner';
  context.receiveLiveDraft({ id: 'client', draft: { text: 'feedback' } });
  assert.equal(rendered, 1);
  assert.equal(context.liveDrafts.get('client').text, 'feedback');
});
