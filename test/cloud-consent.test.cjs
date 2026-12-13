const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const createCloudConsent = vm.runInNewContext(
  fs.readFileSync('public/cloud-consent.js', 'utf8') + '\ncreateCloudConsent', {});

function harness(storage = new Map()) {
  const buttons = { allow: {}, local: {} }, events = {};
  const dialog = {
    open: false, showModal() { this.open = true; }, close() { this.open = false; },
    querySelector(selector) { return buttons[selector.includes('"allow"') ? 'allow' : 'local']; },
    addEventListener(name, listener) { events[name] = listener; }
  };
  const consent = createCloudConsent(dialog, {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value)
  });
  return { consent, dialog, buttons, events, storage };
}

test('first room action sends nothing before Allow, which immediately resumes the pending capture', async () => {
  const { consent, dialog, buttons, storage } = harness();
  let captures = 0;
  const cloud = () => (++captures, 'WebP');
  const first = consent.run('room-one', cloud);
  assert.equal(dialog.open, true);
  assert.equal(captures, 0);
  assert.equal(storage.size, 0);
  buttons.allow.onclick();
  assert.equal(dialog.open, false);
  assert.equal(captures, 1);
  assert.equal(await first, 'WebP');
  const next = harness(storage); // same room in a reloaded tab
  assert.equal(await next.consent.run('room-one', cloud), 'WebP');
  assert.equal(next.dialog.open, false);
  const other = next.consent.run('room-two', cloud);
  assert.equal(next.dialog.open, true);
  assert.equal(captures, 2);
  next.buttons.local.onclick();
  await other;
});

test('decline immediately falls back locally and remains scoped to the room', async () => {
  const { consent, buttons, storage, dialog } = harness();
  let locals = 0;
  const cloud = () => assert.fail('Cloud Render must not run after decline');
  const local = () => ++locals;
  const first = consent.run('room-one', cloud, local);
  assert.equal(locals, 0);
  buttons.local.onclick();
  assert.equal(locals, 1, 'start local capture in the button click');
  assert.equal(await first, 1);
  assert.equal(await consent.run('room-one', cloud, local), 2);
  assert.equal(await harness(storage).consent.run('room-one', cloud, local), 3);
  assert.equal(dialog.open, false);
});

test('closing the prompt or changing targets does not start an abandoned capture', async () => {
  const { consent, events, buttons, storage } = harness();
  const capture = () => assert.fail('an abandoned draft was sent');
  const cancelled = consent.run('room-one', capture, capture);
  events.cancel({ preventDefault() {} });
  await assert.rejects(cancelled, /not allowed/);
  let valid = true;
  const stale = consent.run('room-one', capture, undefined, { valid: () => valid });
  valid = false;
  buttons.allow.onclick();
  await assert.rejects(stale, /not allowed/);
  assert.equal(storage.size, 0);
});
