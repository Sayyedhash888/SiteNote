const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createClientBatcher } = require('../public/client-batcher');

function harness(grace) {
  let time = 0, id = 0, seconds;
  const flushes = [], timers = new Map();
  const batcher = createClientBatcher({
    now: () => time,
    schedule(fn, delay) { timers.set(++id, { fn, at: time + delay }); return id; },
    cancel: id => timers.delete(id), grace,
    flush: (draft, immediate) => flushes.push({ draft, immediate }),
    status: value => { seconds = value; }
  });
  function advance(ms) {
    const end = time + ms;
    for (const [key, { at, fn }] of timers) {
      if (at > end) break;
      time = at;
      timers.delete(key);
      fn();
    }
    time = end;
  }
  return { batcher, advance, flushes, seconds: () => seconds };
}

test('idle browsing and viewport changes do not start a batch', () => {
  const { batcher, advance, flushes, seconds } = harness();
  batcher.update(null);
  advance(30000);
  batcher.flushNow();
  assert.deepEqual(flushes, []);
  assert.equal(seconds(), null);
});

test('successive strokes and text edits keep the first mark’s deadline and flush together', () => {
  const { batcher, advance, flushes, seconds } = harness();
  batcher.update({ strokes: ['one'] });
  advance(6000);
  assert.equal(seconds(), 14);
  batcher.update({ strokes: ['one', 'two'], text: ['draft'] });
  advance(13000);
  const final = { strokes: ['one', 'two'], text: ['edited'] };
  batcher.update(final);
  assert.deepEqual(flushes, []);
  advance(1000);
  assert.deepEqual(flushes, [{ draft: final, immediate: false }]);
  advance(60000);
  assert.equal(flushes.length, 1);
});

test('drawing or typing at the deadline defers the flush until input finishes', () => {
  for (const mark of [{ strokes: ['drag'] }, { text: ['typing'] }]) {
    const { batcher, advance, flushes, seconds } = harness();
    batcher.update(mark, true);
    advance(20000);
    assert.equal(seconds(), 0);
    advance(5000);
    assert.deepEqual(flushes, []);
    batcher.update(mark, false);
    assert.deepEqual(flushes, [{ draft: mark, immediate: false }]);
  }
});

test('Undo cancels the timer and discards the entire batch', () => {
  const { batcher, advance, flushes, seconds } = harness();
  batcher.update({ strokes: ['undo me'] });
  advance(19000);
  batcher.undo();
  batcher.flushNow();
  advance(30000);
  assert.equal(seconds(), null);
  assert.deepEqual(flushes, []);
});

test('Undo during the release grace cancels an expired batch', () => {
  const { batcher, advance, flushes } = harness(180);
  const draft = { text: ['still editing'] };
  batcher.update(draft, true);
  advance(20000);
  batcher.update(draft, false);
  advance(100);
  batcher.undo();
  advance(1000);
  assert.deepEqual(flushes, []);
});

test('background and pagehide flush a busy batch immediately and only once', () => {
  const { batcher, advance, flushes, seconds } = harness();
  const draft = { strokes: ['partial stroke'], text: ['partial edit'] };
  batcher.update(draft, true);
  batcher.flushNow();
  assert.equal(seconds(), null);
  batcher.flushNow();
  advance(30000);
  assert.deepEqual(flushes, [{ draft, immediate: true }]);
});
