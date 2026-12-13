const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID, sign } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { setTimeout: delay } = require('node:timers/promises');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');

test('temporary room alarms expire access and reclaim storage without aging managed notebooks', { timeout: 55000 }, async t => {
  const issuer = 'https://sitenote-ttl-test.clerk.accounts.dev';
  const ttl = 6000;
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { format: 'pem', type: 'spki' }
  });
  const worker = await unstable_dev('src/worker.js', {
    config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: {
      DISABLE_AUTH: 'false', CLERK_PUBLISHABLE_KEY: 'pk_test_' + Buffer.from(new URL(issuer).hostname + '$').toString('base64'),
      CLERK_JWT_KEY: publicKey, TEMPORARY_ROOM_TTL_SECONDS: String(ttl / 1000)
    },
    experimental: { disableExperimentalWarning: true, watch: false }
  });
  t.after(() => worker.stop());
  const origin = 'http://' + worker.address + ':' + worker.port;
  const now = Math.floor(Date.now() / 1000);
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = encode({ alg: 'RS256', typ: 'JWT', cat: 'cl_B7d4PD111AAA' }) + '.' + encode({
    sub: 'user_TtlTest', iss: issuer, azp: origin, sid: 'sess_TtlTest', nbf: now - 5, iat: now - 5, exp: now + 90
  });
  const ownerAuth = claims + '.' + sign('RSA-SHA256', Buffer.from(claims), privateKey).toString('base64url');
  const call = (path, body, auth) => fetch(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(auth ? { Authorization: 'Bearer ' + auth } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body)
  });
  const json = async (response, status = 200) => {
    const res = await response;
    const payload = await res.json();
    assert.equal(res.status, status, JSON.stringify(payload));
    return payload;
  };
  const owner = session => '/api/session/' + session.owner;
  const form = name => ({ name, source: 'local', port: 3210, mode: 'client', operationId: randomUUID() });
  const create = body => json(call('/api/sessions', { ...body, temporary: true }));
  const webp = 'UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==';
  const draft = text => ({
    operationId: randomUUID(), text, viewport: { width: 32, height: 32 }, strokes: [],
    snapshot: { id: randomUUID(), width: 32, height: 32, data: webp }
  });
  const imagePath = (view, note) => '/api/rooms/' + view.roomId + '/snapshots/' + note.before.id;
  const verifyImage = async (path, auth) => {
    const res = await call(path, undefined, auth);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('Content-Type'), 'image/webp');
    assert.equal(Buffer.from(await res.arrayBuffer()).toString('base64'), webp);
  };

  const managed = await json(call('/api/sessions', form('Signed-in notebook'), ownerAuth));
  const promoted = await create(form('Promote this notebook'));
  const promotedBefore = await json(call(owner(promoted)));
  const promotedNote = (await json(call(owner(promoted) + '/notes', draft('Keep this snapshot')))).note;
  const promotedData = await json(call('/api/notebooks/import', { owner: promoted.owner, clientReview: true }, ownerAuth));
  assert.equal(promotedData.notebook_id, promotedBefore.roomId);
  assert.ok(promotedData.guest);

  const attempt = form('Expire this notebook');
  const temporary = await create(attempt);
  const view = await json(call(owner(temporary)));
  assert.equal(view.temporary, true);
  assert.equal(temporary.guest, null);
  assert.ok(view.temporaryExpiresAt - Date.now() <= ttl);
  assert.deepEqual(await create(attempt), temporary);
  assert.equal((await json(call(owner(temporary)))).temporaryExpiresAt, view.temporaryExpiresAt);

  const note = (await json(call(owner(temporary) + '/notes', draft('Discard this snapshot')))).note;
  await verifyImage(imagePath(view, note), temporary.owner);
  const sockets = [];
  t.after(() => sockets.forEach(socket => socket.terminate()));
  // Keep the close promises nested so awaiting setup does not await expiry itself.
  const connect = async (path, headers) => {
    const ws = new WebSocket(origin.replace(/^http/, 'ws') + path, { headers });
    sockets.push(ws);
    const closed = once(ws, 'close');
    assert.equal(JSON.parse((await once(ws, 'message'))[0]).type, 'ready');
    return { closed };
  };
  const active = await connect('/live?key=' + temporary.owner);
  const bridge = await connect('/relay/' + view.previewId, { Authorization: 'Bearer ' + temporary.owner });
  const opened = await json(call(owner(temporary)));
  const preview = opened.url + '__sitenote/preview-hook.js';
  assert.equal((await call(preview)).status, 200);

  // No HTTP traffic triggers expiry: both ordinary WebSockets are closed by the alarm itself.
  const expired = await Promise.all([active.closed, bridge.closed]);
  assert.deepEqual(expired.map(([code]) => code), [4012, 4012]);
  for (const res of [
    call(owner(temporary)),
    call(owner(temporary) + '/notes', draft('Too late')),
    call(imagePath(view, note), undefined, temporary.owner),
    call(preview),
    call('/api/sessions', { ...attempt, temporary: true })
  ]) {
    assert.equal((await json(res, 410)).code, 'TEMPORARY_EXPIRED');
  }

  // The short-lived tombstone is gone only after the second alarm.
  await delay(Math.max(0, view.temporaryExpiresAt + ttl - Date.now()) + 250);
  const deadline = Date.now() + 8000;
  let status;
  do {
    const res = await call(owner(temporary));
    status = res.status;
    await res.body.cancel();
    if (status === 410) await delay(100);
  } while (status === 410 && Date.now() < deadline);
  assert.equal(status, 404);

  const guestView = await json(call('/api/session/' + promotedData.guest));
  assert.equal(guestView.temporary, undefined);
  assert.equal(guestView.notes[0].id, promotedNote.id);
  await verifyImage(imagePath(promotedBefore, promotedNote), promotedData.guest);
  const managedView = await json(call(owner(managed), undefined, ownerAuth));
  assert.equal(managedView.temporary, undefined);
  assert.equal(managedView.name, 'Signed-in notebook');
});
