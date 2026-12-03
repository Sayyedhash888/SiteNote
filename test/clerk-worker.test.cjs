const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID, sign } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');

test('Clerk sessions own Worker notebooks while guest, bridge and agent credentials keep their roles', { timeout: 90000 }, async t => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { format: 'pem', type: 'spki' }
  });
  const issuer = 'https://sitenote-test.clerk.accounts.dev';
  const publishable = 'pk_test_' + Buffer.from(new URL(issuer).hostname + '$').toString('base64');
  const worker = await unstable_dev('src/worker.js', {
    config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: { CLERK_PUBLISHABLE_KEY: publishable, CLERK_JWT_KEY: publicKey, DISABLE_AUTH: 'false' },
    experimental: { disableExperimentalWarning: true, watch: false }
  });
  t.after(() => worker.stop());
  const origin = 'http://' + worker.address + ':' + worker.port;
  function token(sub, overrides = {}) {
    const now = Math.floor(Date.now() / 1000);
    const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
    const body = encode({ alg: 'RS256', typ: 'JWT', kid: 'test', cat: 'cl_B7d4PD111AAA' }) + '.' + encode({
      sub, iss: issuer, azp: origin, sid: 'sess_Test', nbf: now - 5, iat: now - 5, exp: now + 120, ...overrides
    });
    return body + '.' + sign('RSA-SHA256', Buffer.from(body), privateKey).toString('base64url');
  }
  const alice = token('user_Alice');
  const bob = token('user_Bob');
  const call = (path, { auth, body, method, headers = {} } = {}) => fetch(origin + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { ...headers, ...(auth ? { Authorization: 'Bearer ' + auth } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body && JSON.stringify(body)
  });
  const read = async (pending, status = 200) => {
    const response = await pending;
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };

  assert.deepEqual(await read(call('/api/auth/config')), { mode: 'clerk', publishableKey: publishable, frontend: issuer });
  const home = await call('/');
  assert.match(home.headers.get('Content-Security-Policy'), /script-src 'self' https:\/\/sitenote-test\.clerk\.accounts\.dev/);
  await home.body.cancel();
  const frontend = await call('/__sitenote_notebook/clerk.bundle.js');
  assert.equal(frontend.status, 200);
  await frontend.body.cancel();
  await read(call('/api/notebooks', { headers: { 'X-SiteNote-User': 'user_Alice' } }), 401);
  await read(call('/api/notebooks', { auth: alice.slice(0, -4) + 'AAAA' }), 401);
  await read(call('/api/notebooks', { auth: token('user_Alice', { azp: 'https://elsewhere.example' }) }), 401);
  await read(call('/api/notebooks', { auth: token('user_Alice', { exp: 1 }) }), 401);

  const body = { project_name: 'Clerk site', mode: 'client_review', preview_source: 'live_url',
    raw_source: 'https://example.com/', operationId: randomUUID() };
  await read(call('/api/notebooks/open-or-create', { body }), 401);
  await read(call('/api/notebooks/open-or-create', { body, auth: 'sn_dev_' + 'a'.repeat(43),
    headers: { 'X-SiteNote-Legacy-Create': 'true' } }), 401);
  const board = await read(call('/api/notebooks/open-or-create', { body, auth: alice,
    headers: { 'X-SiteNote-User': 'user_Bob' } }));
  assert.equal((await read(call('/api/notebooks/open-or-create', { body, auth: alice }))).owner, board.owner);
  assert.equal((await read(call('/api/notebooks', { auth: alice }))).notebooks[0].notebook_id, board.notebook_id);
  assert.deepEqual((await read(call('/api/notebooks', { auth: bob }))).notebooks, []);

  const notebook = '/api/notebooks/' + board.notebook_id;
  const owner = '/api/session/' + board.owner;
  const guest = '/api/session/' + board.guest;
  assert.equal((await read(call(guest))).url, 'https://example.com/');
  assert.equal((await read(call(owner), 401)).code, 'SIGN_IN_REQUIRED');
  await read(call(owner, { auth: bob }), 404);
  await read(call(owner + '/client-access', { auth: bob, body: { action: 'revoke' } }), 404);
  assert.equal((await read(call(owner, { auth: alice }))).role, 'owner');
  await read(call(notebook + '/share-link', { auth: bob }), 404);
  await read(call(notebook + '/archive', { auth: bob, body: { archived: true } }), 404);

  function openSocket(path, options) {
    const socket = new WebSocket(origin.replace(/^http/, 'ws') + path, ...options);
    t.after(() => socket.terminate());
    return socket;
  }
  const ownerSocket = openSocket('/live?key=' + board.owner, [['sitenote', alice]]);
  assert.equal(JSON.parse((await once(ownerSocket, 'message'))[0]).type, 'ready');
  assert.equal(ownerSocket.protocol, 'sitenote');
  const guestSocket = openSocket('/live?key=' + board.guest, []);
  assert.equal(JSON.parse((await once(guestSocket, 'message'))[0]).type, 'ready');
  const note = await read(call(guest + '/notes', { body: {
    operationId: randomUUID(), text: 'Review note', viewport: { width: 100, height: 100 }, strokes: []
  } }));
  assert.equal(note.note.status, 'open');
  const agent = (await read(call('/api/dev/agent-key', { auth: alice, body: {} }))).agentKey;
  assert.equal((await read(call('/api/dev/mcp-heartbeat', { auth: agent, body: {} }))).notebooks[0].notebook_id, board.notebook_id);
  assert.equal((await read(call(notebook + '/feedback', { auth: agent }))).notes[0].id, note.note.id);
  await read(call(notebook + '/share-link', { auth: agent }), 404);
  await read(call(notebook, { auth: agent, method: 'DELETE' }), 401);

  const local = await read(call('/api/sessions', { auth: alice, body: { name: 'Local site', port: 3210 } }));
  await read(call('/api/dev/bridge', { auth: local.guest }), 403);
  const { previewId } = await read(call('/api/dev/bridge', { auth: local.owner }));
  const bridge = openSocket('/relay/' + previewId, [{ headers: { Authorization: 'Bearer ' + local.owner } }]);
  assert.equal(JSON.parse((await once(bridge, 'message'))[0]).type, 'ready');
  const view = await read(call('/api/session/' + local.guest));
  const incoming = once(bridge, 'message');
  const preview = call(view.url + 'fixture.png', { headers: { Authorization: 'Bearer ' + alice } });
  const expected = JSON.parse((await incoming)[0]);
  assert.equal(expected.path, '/fixture.png');
  assert.equal(expected.headers.authorization, undefined);
  const bytes = Buffer.from([0, 255, 65]);
  bridge.send(JSON.stringify({ type: 'response', id: expected.id, status: 200, headers: { 'content-type': 'image/png' },
    body: bytes.toString('base64') }));
  assert.deepEqual(Buffer.from(await (await preview).arrayBuffer()), bytes);

  const temporaryBody = { name: 'Temporary site', source: 'local', port: 3210, mode: 'client', operationId: randomUUID() };
  assert.equal((await read(call('/api/sessions', { body: temporaryBody }), 401)).code, 'SIGN_IN_REQUIRED');
  temporaryBody.temporary = true;
  const temporary = await read(call('/api/sessions', { body: temporaryBody }));
  assert.equal(temporary.guest, null);
  assert.deepEqual(await read(call('/api/sessions', { body: temporaryBody })), temporary);
  const temporaryOwner = '/api/session/' + temporary.owner;
  const temporaryView = await read(call(temporaryOwner));
  assert.equal(temporaryView.mode, 'solo');
  assert.equal(temporaryView.temporary, true);
  const temporarySocket = openSocket('/live?key=' + temporary.owner, []);
  assert.equal(JSON.parse((await once(temporarySocket, 'message'))[0]).type, 'ready');
  const temporaryBridge = openSocket('/relay/' + temporaryView.previewId, [{ headers: { Authorization: 'Bearer ' + temporary.owner } }]);
  assert.equal(JSON.parse((await once(temporaryBridge, 'message'))[0]).type, 'ready');
  const temporaryPreview = (await read(call(temporaryOwner))).url;
  const relayRequest = once(temporaryBridge, 'message');
  const relayResponse = call(temporaryPreview + 'temporary.png');
  const relayed = JSON.parse((await relayRequest)[0]);
  assert.equal(relayed.path, '/temporary.png');
  temporaryBridge.send(JSON.stringify({ type: 'response', id: relayed.id, status: 200,
    headers: { 'content-type': 'image/png' }, body: bytes.toString('base64') }));
  assert.deepEqual(Buffer.from(await (await relayResponse).arrayBuffer()), bytes);
  const webp = Buffer.from('UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==', 'base64');
  const screenshot = { id: randomUUID(), width: 32, height: 32, data: webp.toString('base64') };
  const temporaryNote = (await read(call(temporaryOwner + '/notes', { body: {
    operationId: randomUUID(), text: 'Keep this temporary note', viewport: { width: 32, height: 32 }, strokes: [], snapshot: screenshot
  } }))).note;
  const snapshotPath = `/api/rooms/${temporaryView.roomId}/snapshots/${screenshot.id}`;
  assert.deepEqual(Buffer.from(await (await call(snapshotPath, { auth: temporary.owner })).arrayBuffer()), webp);
  const inviteBody = { body: { action: 'invite', guest: null } };
  await read(call(temporaryOwner + '/client-access', inviteBody), 401);
  await read(call(temporaryOwner + '/client-access', { ...inviteBody, auth: alice }), 403);
  assert.ok((await read(call('/api/notebooks', { auth: alice }))).notebooks.every(row => row.notebook_id !== temporaryView.roomId));
  const promote = { body: { owner: temporary.owner, clientReview: true } };
  await read(call('/api/notebooks/import', promote), 401);
  await read(call('/api/notebooks/import', { ...promote, auth: 'sn_dev_' + 'a'.repeat(43) }), 404);
  const promoted = await read(call('/api/notebooks/import', { ...promote, auth: alice }));
  assert.equal(promoted.notebook_id, temporaryView.roomId);
  assert.ok(promoted.guest);
  assert.deepEqual(await read(call('/api/notebooks/import', { ...promote, auth: alice })), promoted);
  await read(call('/api/notebooks/import', { ...promote, auth: bob }), 404);
  await read(call(temporaryOwner), 401);
  const promotedGuest = await read(call('/api/session/' + promoted.guest));
  assert.equal(promotedGuest.temporary, undefined);
  assert.equal(promotedGuest.notes[0].id, temporaryNote.id);
  assert.deepEqual(Buffer.from(await (await call(snapshotPath, { auth: promoted.guest })).arrayBuffer()), webp);

  const privateReview = await read(call('/api/sessions', { body: { ...temporaryBody, operationId: randomUUID() } }));
  const savedPrivate = await read(call('/api/notebooks/import', { body: { owner: privateReview.owner }, auth: alice }));
  assert.equal(savedPrivate.guest, null);
  const privateView = await read(call('/api/session/' + privateReview.owner, { auth: alice }));
  assert.equal(privateView.mode, 'solo');
  assert.equal(privateView.temporary, undefined);

  await read(call(notebook + '/archive', { auth: alice, body: { archived: true } }));
  await read(call(notebook, { auth: bob, method: 'DELETE' }), 404);
  await read(call(notebook, { auth: alice, method: 'DELETE' }));
  await read(call(guest), 404);
});
