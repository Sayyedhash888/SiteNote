const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { randomUUID } = require('node:crypto');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');

test('Worker keeps review writes, local snapshot metadata and hibernating sockets in their room', { timeout: 30000 }, async t => {
  let base = process.env.SITENOTE_TEST_ORIGIN;
  if (!base) {
    const worker = await unstable_dev('src/worker.js', {
      config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
      experimental: { disableExperimentalWarning: true, watch: false }
    });
    t.after(() => worker.stop());
    base = 'http://' + worker.address + ':' + worker.port;
  }
  const get = route => fetch(base + route);
  const post = (route, details) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(details)
  });
  const read = async (response, status = 200) => {
    const result = await response;
    const body = await result.json();
    assert.equal(result.status, status, JSON.stringify(body));
    return body;
  };
  const operation = details => ({ operationId: randomUUID(), ...details });

  const creation = operation({ name: 'Worker test', url: 'https://example.com/' });
  const session = await read(post('/api/sessions', creation));
  assert.deepEqual(await read(post('/api/sessions', creation)), session);
  await read(post('/api/sessions', { ...creation, name: 'Conflicting create' }), 409);
  const outside = await read(post('/api/sessions', operation({ name: 'Other room', port: 3210 })));
  const owner = '/api/session/' + session.owner;
  const guest = '/api/session/' + session.guest;
  assert.equal((await read(get(guest))).url, 'https://example.com/');
  assert.equal((await get('/owner/' + session.owner)).status, 200);

  async function connect(key) {
    const socket = new WebSocket(base.replace(/^http/, 'ws') + '/__sitenote_notebook/live?key=' + key);
    t.after(() => socket.terminate());
    assert.equal(JSON.parse((await once(socket, 'message'))[0]).type, 'ready');
    return socket;
  }
  const developer = await connect(session.owner);
  const visitor = await connect(session.guest);
  const outsider = await connect(outside.owner);
  const wrongRoomEvents = [];
  outsider.on('message', data => wrongRoomEvents.push(JSON.parse(data)));

  const viewport = { width: 800, height: 400 };
  const strokes = [{ size: 0.5, points: [[20, 33], [40, 56]] }];
  const annotations = [{ text: 'Move this', position: [20, 33] }];
  const draft = { text: 'Move this', viewport, strokes, textAnnotations: annotations };
  const draftEvent = once(developer, 'message');
  visitor.send(JSON.stringify({ type: 'draft', draft }));
  const live = JSON.parse((await draftEvent)[0]);
  assert.equal(live.type, 'draft');
  assert.deepEqual(live.draft.textAnnotations, annotations);
  assert.deepEqual(live.draft.strokes, strokes);

  const snapshot = { id: randomUUID(), width: 80, height: 40 };
  const submission = operation({ ...draft, snapshot });
  await read(post(guest + '/notes', { ...submission, snapshot: 'UklGRgAAAABXRUJQ' }), 400);
  await read(post(guest + '/notes', { ...submission, snapshot: { ...snapshot, bytes: 'UklGRgAAAABXRUJQ' } }), 400);
  // Leave the room idle with both sockets attached, then reuse them for the save.
  await delay(11000);
  const changed = once(developer, 'message');
  const submissions = await Promise.all([post(guest + '/notes', submission), post(guest + '/notes', submission)].map(response => read(response)));
  assert.deepEqual(submissions.map(result => result.replayed).sort(), [false, true]);
  assert.equal(JSON.parse((await changed)[0]).type, 'changed');
  const { note } = submissions[0];
  assert.deepEqual(note.before, { ...snapshot, viewport });
  assert.equal((await get(guest + '/snapshots/' + snapshot.id)).status, 404);
  assert.deepEqual((await read(get('/api/session/' + outside.owner))).notes, []);
  assert.deepEqual(wrongRoomEvents, []);

  const ownerNote = owner + '/notes/' + note.id;
  const guestNote = guest + '/notes/' + note.id;
  const fix = operation({ status: 'fixed', version: 1, snapshot: { ...snapshot, id: randomUUID() }, viewport });
  await read(post(guestNote, fix), 403);
  await read(post(ownerNote, { ...fix, snapshot: undefined }), 400);
  const fixes = await Promise.all([post(ownerNote, fix), post(ownerNote, { ...fix, operationId: randomUUID() })]);
  assert.deepEqual(fixes.map(response => response.status).sort(), [200, 409]);
  const winner = (await fixes.find(response => response.ok).json()).note;
  assert.equal(winner.after.id, fix.snapshot.id);
  const reopen = operation({ status: 'open', version: 2, feedback: 'Still shifted' });
  assert.equal((await read(post(guestNote, reopen))).note.status, 'open');
  const second = await read(post(ownerNote, { ...fix, operationId: randomUUID(), version: 3,
    snapshot: { ...snapshot, id: randomUUID() } }));
  assert.equal(second.note.version, 4);
  const approve = operation({ status: 'approved', version: 4, reviewerName: 'Casey' });
  await read(post(ownerNote, approve), 403);
  const approvals = await Promise.all([post(guestNote, approve), post(guestNote, approve)].map(response => read(response)));
  assert.deepEqual(approvals.map(result => result.replayed).sort(), [false, true]);
  assert.equal(approvals[0].note.history.at(-1).snapshotId, second.note.after.id);
  assert.equal((await read(get(owner))).notes[0].status, 'approved');
  await read(post(guestNote, { ...reopen, operationId: randomUUID(), version: 5 }), 409);

  const packet = await get(owner + '/packet');
  assert.equal(packet.status, 200);
  assert.equal(Buffer.from(await packet.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  const closed = once(visitor, 'close');
  await read(post(owner + '/client-access', { action: 'end', guest: session.guest }));
  assert.equal((await closed)[0], 4003);
  await read(get(guest), 404);
});
