const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { randomUUID } = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { WebSocket } = require('ws');

// An opaque canvas export from Chromium includes an ICC color profile.
const before = [
  'UklGRhYCAABXRUJQVlA4WAoAAAAgAAAAPwAAHwAASUNDUMgBAAAAAAHIAAAAAAQwAABtbnRyUkdCIFhZWiAH4AABAAEAAAAA',
  'AABhY3NwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQAA9tYAAQAAAADTLQAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAlkZXNjAAAA8AAAACRyWFlaAAABFAAAABRnWFlaAAABKAAAABRiWFlaAAABPAAA',
  'ABR3dHB0AAABUAAAABRyVFJDAAABZAAAAChnVFJDAAABZAAAAChiVFJDAAABZAAAAChjcHJ0AAABjAAAADxtbHVjAAAAAAAA',
  'AAEAAAAMZW5VUwAAAAgAAAAcAHMAUgBHAEJYWVogAAAAAAAAb6IAADj1AAADkFhZWiAAAAAAAABimQAAt4UAABjaWFlaIAAA',
  'AAAAACSgAAAPhAAAts9YWVogAAAAAAAA9tYAAQAAAADTLXBhcmEAAAAAAAQAAAACZmYAAPKnAAANWQAAE9AAAApbAAAAAAAA',
  'AABtbHVjAAAAAAAAAAEAAAAMZW5VUwAAACAAAAAcAEcAbwBvAGcAbABlACAASQBuAGMALgAgADIAMAAxADZWUDggKAAAABAD',
  'AJ0BKkAAIAA+XS6TRyOioaEkCABwC4lpAAAfYDy0YAD+/EoAAAA=',
].join('');
const after = 'UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==';
const viewport = { width: 800, height: 400 };
const stroke = { size: 0.5, points: [[0, 25.5], [100, 99.6]] };
const request = fields => ({ operationId: randomUUID(), ...fields });

async function notebook(t, initial) {
  const probe = http.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-review-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'notes.json');
  if (initial) fs.writeFileSync(file, JSON.stringify(initial));
  let child, stopped;
  async function stop() {
    if (child && child.exitCode === null) child.kill();
    if (stopped) await stopped;
    child = null;
  }
  async function start() {
    child = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port), DATA_FILE: file }, stdio: ['ignore', 'pipe', 'pipe'] });
    stopped = once(child, 'exit');
    await Promise.race([once(child.stdout, 'data'), stopped.then(() => { throw Error('Server failed to start'); })]);
  }
  t.after(stop);
  await start();
  const base = 'http://127.0.0.1:' + port;
  const post = (route, payload) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const get = route => fetch(base + route);
  const ws = key => new WebSocket('ws://127.0.0.1:' + port + '/live?key=' + key);
  return { post, get, ws, file, restart: async () => { await stop(); await start(); } };
}

async function json(response, status = 200) {
  assert.equal(response.status, status, response.status === status ? '' : await response.text());
  return response.json();
}

test('versioned reviews commit evidence, replay retries, reject conflicts, and resync after restart', { timeout: 20000 }, async t => {
  const { post, get, ws, file, restart } = await notebook(t);
  const create = request({ name: 'Test review', source: 'url', url: 'https://example.com/page' });
  const session = await json(await post('/api/sessions', create));
  assert.deepEqual(await json(await post('/api/sessions', create)), session);
  await json(await post('/api/sessions', { ...create, name: 'Different' }), 409);
  for (const url of ['http://example.com', 'https://127.0.0.1', 'https://user@example.com', 'https://[::1]', 'https://host.local']) {
    await json(await post('/api/sessions', { ...create, operationId: randomUUID(), url }), 400);
  }
  await json(await post('/api/sessions', { source: 'local', name: 'Bad port', port: 0 }), 400);
  const { guest: outside } = await json(await post('/api/sessions', { name: 'Separate review', source: 'local', port: 3210 }));
  const guest = '/api/session/' + session.guest;
  const owner = '/api/session/' + session.owner;
  const ownerView = await json(await get(owner));
  const guestView = await json(await get(guest));
  assert.equal(ownerView.guest, session.guest);
  assert.equal(guestView.guest, undefined);
  assert.notEqual(ownerView.draftId, guestView.draftId);
  assert.equal(guestView.url, create.url);
  const socket = ws(session.owner);
  t.after(() => socket.terminate());
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).type, 'ready');

  const noteData = request({ text: 'Move it right', strokes: [stroke], viewport, snapshot: before });
  await json(await post(guest + '/notes', { ...noteData, snapshot: Buffer.from('not an image').toString('base64') }), 400);
  await json(await post(guest + '/notes', { ...noteData, snapshot: after }), 400);
  await json(await post(guest + '/notes', { ...noteData, strokes: [{ ...stroke, points: [[103, 0.5]] }] }), 400);
  const changed = once(socket, 'message');
  const addResults = await Promise.all([post(guest + '/notes', noteData), post(guest + '/notes', noteData)].map(async response => json(await response)));
  const { note } = addResults[0];
  assert.deepEqual(addResults.map(item => item.replayed).sort(), [false, true]);
  assert.equal(JSON.parse((await changed)[0]).type, 'changed');
  const current = await json(await get(owner));
  assert.equal(current.notes.length, 1);
  assert.equal(current.notes[0].id, note.id);
  assert.deepEqual(note.strokes, [stroke]);
  assert.equal(note.author, 'guest');
  assert.equal(note.status, 'open');
  assert.equal(note.version, 1);
  assert.equal(note.operation, undefined);
  await json(await post(guest + '/notes', { ...noteData, text: 'Other text' }), 409);

  const firstImageUrl = '/snapshots/' + note.before.id;
  const image = await get(owner + firstImageUrl);
  assert.equal(image.headers.get('content-type'), 'image/webp');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), Buffer.from(before, 'base64'));
  assert.equal((await get('/api/session/' + outside + firstImageUrl)).status, 404);

  const ownerNote = owner + '/notes/' + note.id;
  const guestNote = guest + '/notes/' + note.id;
  const fix = request({ status: 'fixed', version: 1, snapshot: after, viewport });
  await json(await post(ownerNote, { ...fix, snapshot: undefined }), 400);
  await json(await post(guestNote, fix), 403);
  await json(await post(guestNote, request({ status: 'approved', version: 1 })), 409);
  await json(await post(ownerNote, request({ status: 'closed', version: 1 })), 400);
  const assets = file + '.snapshots';
  fs.mkdirSync(file + '.tmp');
  try {
    await json(await post(ownerNote, fix), 503);
    assert.equal((await json(await get(owner))).notes[0].status, 'open');
    assert.equal(fs.readdirSync(assets).length, 1);
  } finally { fs.rmdirSync(file + '.tmp'); }

  const results = await Promise.all([post(ownerNote, fix), post(ownerNote, { ...fix, operationId: randomUUID() })]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const fixed = (await json(await post(ownerNote, fix))).note;
  assert.equal(fixed.status, 'fixed');
  assert.ok(fixed.after);
  assert.equal(fixed.version, 2);
  assert.equal(fixed.history.length, 1);
  const conflicting = await json(await post(ownerNote, { ...fix, snapshot: before }), 409);
  assert.equal(conflicting.note.version, 2);
  await json(await post(ownerNote, request({ status: 'approved', version: 2 })), 403);
  await json(await post(guestNote, request({ status: 'open', version: 2, feedback: '  ' })), 400);
  const reopen = request({ status: 'open', version: 2, feedback: 'Please make it larger' });
  const reopened = (await json(await post(guestNote, reopen))).note;
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.after.id, fixed.after.id);
  assert.equal(reopened.history[1].feedback, reopen.feedback);
  assert.equal(reopened.history[1].snapshotId, fixed.after.id);

  const fixedAgain = (await json(await post(ownerNote, request({ status: 'fixed', version: 3, snapshot: before, viewport })))).note;
  const approve = request({ status: 'approved', version: 4 });
  const stale = await json(await post(guestNote, { ...approve, version: 2 }), 409);
  assert.equal(stale.note.after.id, fixedAgain.after.id);
  const decisions = await Promise.all([post(guestNote, approve), post(guestNote, approve)].map(async response => json(await response)));
  assert.deepEqual(decisions.map(result => result.replayed).sort(), [false, true]);
  const approved = decisions[0].note;
  assert.equal(approved.status, 'approved');
  assert.equal(approved.history.at(-1).snapshotId, fixedAgain.after.id);
  assert.equal(approved.history.length, 4);
  await json(await post(guestNote, request({ status: 'open', version: 5, feedback: 'Revisit' })), 409);
  await json(await post(ownerNote, request({ status: 'fixed', version: 5, snapshot: after, viewport })), 409);
  assert.equal((await json(await post(guestNote, reopen))).replayed, true);
  for (const item of approved.history) assert.equal(item.operation, undefined);

  socket.terminate();
  await restart();
  const resynced = await json(await get(guest));
  assert.deepEqual(resynced.notes, [approved]);
  assert.deepEqual(Buffer.from(await (await get(guest + '/snapshots/' + fixed.after.id)).arrayBuffer()), Buffer.from(after, 'base64'));
  assert.equal((await json(await post(guestNote, approve))).replayed, true);
});

test('earlier drawings survive migration with their review keys', async t => {
  const owner = 'legacy-developer';
  const guest = 'legacy-client';
  const { get, post } = await notebook(t, { [owner]: { owner, guest, name: 'Imported review', local: true, notes: [
    { id: 'old-note', status: 'ready', text: 'Fix spacing', created: '2025-01-01T00:00:00.000Z', strokes: [[[0.1, 0.2], [0.3, 0.4]]] },
    { id: 'approved-note', status: 'closed', text: 'Fix heading', strokes: [] }
  ] } });
  const review = await json(await get('/api/session/' + guest));
  assert.equal(review.notes[0].legacyStatus, 'ready');
  assert.equal(review.notes[0].status, 'open');
  assert.deepEqual(review.notes[0].strokes, [{ size: 0.5, points: [[10, 20], [30, 40]] }]);
  assert.equal(review.notes[1].status, 'approved');
  const fixed = (await json(await post('/api/session/' + owner + '/notes/old-note', request({ status: 'fixed', version: 0, snapshot: after, viewport })))).note;
  assert.equal(fixed.status, 'fixed');
  assert.equal(fixed.before, undefined);
});
