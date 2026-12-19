const assert = require('node:assert/strict');
const { generateKeyPairSync, randomUUID, sign } = require('node:crypto');
const { execFile, spawn } = require('node:child_process');
const { mkdtemp, writeFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createServer } = require('node:http');
const { once } = require('node:events');
const { test } = require('node:test');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');

test('Clerk sessions own Worker notebooks while guest, bridge and agent credentials keep their roles', { timeout: 90000 }, async t => {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048, publicKeyEncoding: { format: 'pem', type: 'spki' }
  });
  const issuer = 'https://sitenote-test.clerk.accounts.dev';
  const publishable = 'pk_test_' + Buffer.from(new URL(issuer).hostname + '$').toString('base64');
  const worker = await unstable_dev('src/worker.js', {
    config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: { CLERK_PUBLISHABLE_KEY: publishable, BROWSER_WORKER_URL: 'https://browser.example.org',
      BROWSER_WORKER_TOKEN: 'test-only-secret', CLERK_JWT_KEY: publicKey, DISABLE_AUTH: 'false',
      MCP_ALLOWED_ORIGINS: 'https://mcp-client.example' },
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
    if (status >= 400) {
      assert.match(data.error, /^[A-Z][A-Z_0-9]+$/);
      assert.ok(data.message);
      assert.ok(data.hint);
    }
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };

  assert.deepEqual(await read(call('/api/auth/config')), { mode: 'clerk', publishableKey: publishable, frontend: issuer, cloudCapture: true });
  const target = { url: 'https://example.org/page' };
  const renderConsent = { 'X-SiteNote-Cloud-Consent': '1' };
  await read(call('/api/capture', { body: target }), 401);
  await read(call('/api/capture', { body: target, auth: 'sn_dev_' + 'a'.repeat(43) }), 401);
  const noOwnerConsent = await read(call('/api/capture', { body: target, auth: alice }), 403);
  assert.equal(noOwnerConsent.code, 'CLOUD_CONSENT_REQUIRED');
  const noModeConsent = await read(call('/api/capture/mode', { body: target, auth: alice }), 403);
  assert.equal(noModeConsent.code, 'CLOUD_CONSENT_REQUIRED');
  await read(call('/api/capture', { body: { url: 'https://127.0.0.1/' }, auth: alice, headers: renderConsent }), 400);
  await read(call('/api/capture', { body: target, auth: alice, headers: { Origin: 'https://evil.example.org' } }), 403);
  await read(call('/api/capture/mode', { body: { ...target, remember: true }, auth: alice, headers: renderConsent }));
  assert.equal((await read(call('/api/capture/mode', {
    body: { url: 'https://example.org/another' }, auth: alice, headers: renderConsent
  }))).mode, 'cloud_browser');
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
  const guestView = await read(call(guest));
  assert.equal(guestView.url, 'https://example.com/');
  assert.equal(guestView.guestCloudCapture, true);
  const expiredCookie = { Cookie: '__session=' + token('user_Alice', { exp: 1 }) };
  assert.equal((await read(call(guest, { headers: expiredCookie }))).role, 'guest');
  assert.equal((await read(call(owner, { headers: expiredCookie }), 401)).code, 'SIGN_IN_REQUIRED');
  await read(call(guest, { auth: token('user_Alice', { exp: 1 }) }), 401);
  await read(call(owner, { auth: board.guest }), 404);
  await read(call(guest, { auth: board.owner }), 404);
  const wrongRoom = '0'.repeat(32) + board.guest.slice(32);
  await read(call(guest, { auth: wrongRoom }), 404);
  await read(call(guest + '/client-access', { body: { action: 'end' } }), 403);
  await read(call(guest + '/notes', {
    body: { text: 'Wrong origin' }, headers: { Origin: 'https://other.example.org' }
  }), 403);
  const render = '/api/rooms/' + board.notebook_id + '/capture';
  const frame = { url: guestView.url, width: 1280, height: 720 };
  for (const auth of [undefined, alice, board.owner, board.guest.slice(0, -2) + '!!']) {
    await read(call(render, { auth, body: frame }), auth?.endsWith('!!') ? 401 : 404);
  }
  await read(call('/api/rooms/' + '0'.repeat(32) + '/capture', { auth: board.guest, body: frame }), 404);
  await read(call(render, { auth: board.guest, body: frame, headers: { Origin: 'https://other.example.org' } }), 403);
  for (const change of [{ url: frame.url + '?other' }, { url: 'https://other.example.org/' }, { noCache: true }]) {
    await read(call(render, { auth: board.guest, body: { ...frame, ...change } }), 403);
  }
  const noGuestConsent = await read(call(render, { auth: board.guest, body: frame }), 403);
  assert.equal(noGuestConsent.code, 'CLOUD_CONSENT_REQUIRED');
  // An unconsented request does not use a slot in the durable guest rate limit.
  for (let i = 0; i < 7; i++) {
    await read(call(render, { auth: board.guest, body: { ...frame, width: 1 }, headers: renderConsent }), i === 6 ? 429 : 400);
  }
  await read(call('/api/dev/active-notebook', { auth: alice, body: { notebook_id: board.notebook_id } }));
  await read(call('/api/dev/active-notebook', { auth: bob, body: { notebook_id: board.notebook_id } }), 404);
  assert.equal((await read(call(owner), 401)).code, 'SIGN_IN_REQUIRED');
  await read(call(owner, { auth: bob }), 404);
  await read(call(owner + '/client-access', { auth: bob, body: { action: 'revoke' } }), 404);
  assert.equal((await read(call(owner, { auth: alice }))).role, 'owner');
  assert.equal((await read(call(owner, { auth: board.owner }))).role, 'owner');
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
  const cookie = { Cookie: '__session=' + alice };
  assert.equal((await read(call(notebook, { headers: cookie }))).urls.dev, origin + '/owner/' + board.owner);
  assert.equal((await read(call('/__sitenote_notebook' + notebook, { auth: board.owner }))).notebook_id, board.notebook_id);
  await read(call(notebook, { auth: board.guest }), 403);
  await read(call('/api/notebooks', { auth: board.owner }), 401);
  await read(call('/api/dev/active-notebook', { auth: agent, body: { notebook_id: '' } }), 400);
  assert.equal((await read(call('/api/dev/mcp-heartbeat', { auth: agent, body: {} }))).notebooks[0].notebook_id, board.notebook_id);
  assert.equal((await read(call(notebook + '/feedback', { auth: agent }))).notes[0].id, note.note.id);
  assert.equal((await read(call(notebook + '/share-link', { auth: agent }))).share_slug, board.guest);
  await read(call(notebook + '/share-link', { auth: agent, body: { action: 'regenerate', confirm: true } }), 404);
  await read(call(notebook, { auth: agent, method: 'DELETE' }), 401);

  const remote = new Client({ name: 'sitenote-test', version: '1.0.0' });
  t.after(() => remote.close());
  const endpoint = new URL('/mcp', origin);
  const browserOrigin = 'https://mcp-client.example';
  const preflight = await call('/mcp', { method: 'OPTIONS', headers: { Origin: browserOrigin,
    'Access-Control-Request-Method': 'POST',
    'Access-Control-Request-Headers': 'authorization, content-type, mcp-session-id, x-api-key, mcp-protocol-version' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), browserOrigin);
  assert.match(preflight.headers.get('Vary'), /\bOrigin\b/i);
  assert.match(preflight.headers.get('Access-Control-Allow-Methods'), /\bPOST\b/);
  for (const header of ['authorization', 'content-type', 'mcp-session-id', 'x-api-key', 'mcp-protocol-version']) {
    assert.ok(preflight.headers.get('Access-Control-Allow-Headers').toLowerCase().split(/,\s*/).includes(header), header);
  }
  const denied = await call('/mcp', { method: 'OPTIONS', headers: { Origin: 'https://unconfigured.example' } });
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get('Access-Control-Allow-Origin'), null);

  const badAgent = agent.slice(0, -1) + (agent.endsWith('x') ? 'y' : 'x');
  for (const [path, headers] of [
    ['/mcp', cookie], // An external browser must authenticate explicitly.
    ['/mcp', { 'X-API-Key': badAgent, ...cookie }],
    ['/mcp', { 'X-API-Key': board.guest }],
    ['/mcp?token=' + encodeURIComponent(' \t '), {}],
    ['/mcp?token=' + agent + '&token=' + agent, {}],
    ['/mcp?token=' + agent, { Authorization: 'Basic ignored', 'X-API-Key': agent }]
  ]) {
    const response = await call(path, { headers: { ...headers, Origin: browserOrigin, Accept: 'text/html' } });
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('Location'), null);
    assert.match(response.headers.get('Content-Type'), /^application\/json\b/);
    assert.equal(response.headers.get('WWW-Authenticate'), 'Bearer');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), browserOrigin);
    assert.match(response.headers.get('Access-Control-Expose-Headers'), /WWW-Authenticate/i);
    assert.equal(response.headers.get('Access-Control-Allow-Credentials'), null);
    assert.ok((await response.json()).error);
  }
  for (const [name, credential, operation, args] of [
    ['personal/agent token', agent, 'get_notes', { notebook_id: board.notebook_id }],
    ['notebook owner key', board.owner, 'list_notes', {}],
    ['developer key', 'sn_dev_' + 'a'.repeat(43), 'list_notebooks', {}]
  ]) {
    for (const carrier of ['bearer', 'api key', 'query']) {
      const url = new URL(endpoint);
      const headers = { Origin: browserOrigin };
      if (carrier === 'bearer') headers.Authorization = 'bEaReR     ' + credential + '  ';
      if (carrier === 'api key') headers['X-API-Key'] = '  ' + credential + '  ';
      if (carrier === 'query') url.searchParams.set('token', ' \t' + credential + ' ');
      const client = new Client({ name: 'mcp-auth-test', version: '1' });
      try {
        await client.connect(new StreamableHTTPClientTransport(url, { requestInit: { headers } }));
        const result = await client.callTool({ name: operation, arguments: args });
        assert.equal(!!result.isError, false, name + ' using ' + carrier);
        if (operation === 'list_notebooks') assert.deepEqual(result.structuredContent.notebooks, []);
        else assert.equal(result.structuredContent.notes[0].id, note.note.id);
      } finally { await client.close(); }
    }
  }
  const sameOrigin = await call('/mcp', { headers: { ...cookie, Origin: origin } });
  assert.equal(sameOrigin.status, 405); // Valid Clerk cookie, unsupported stateless GET.
  assert.equal(sameOrigin.headers.get('Access-Control-Allow-Origin'), origin);
  await remote.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { Authorization: 'Bearer ' + agent } } }));
  const listed = await remote.listTools();
  assert.deepEqual(Object.fromEntries(listed.tools.map(({ name, annotations }) =>
    [name, [annotations.readOnlyHint, annotations.destructiveHint]])), {
    create_notebook: [false, false], list_notebooks: [true, false], get_notebook: [true, false],
    get_notebook_links: [true, false], update_notebook: [false, false], archive_notebook: [false, false], add_note: [false, false],
    get_notes: [true, false], resolve_note: [false, false], get_client_link: [true, false],
    get_bridge_setup: [true, false], select_notebook: [false, false], reply_note: [false, false], get_note_context: [true, false],
    get_annotation_snapshot: [true, false], get_ai_inbox: [true, false], claim_note: [false, false], release_note: [false, false]
  });
  const tool = async (name, args = {}) => {
    const result = await remote.callTool({ name, arguments: args });
    assert.equal(!!result.isError, false, JSON.stringify(result.content));
    return result.structuredContent;
  };
  assert.equal((await tool('list_notebooks')).notebooks[0].notebook_id, board.notebook_id);
  assert.deepEqual((await tool('list_notebooks', { summary_only: true })).notebooks, [{
    notebook_id: board.notebook_id, project_name: board.project_name, mode_label: 'Zephyr', is_archived: false
  }]);
  assert.match(remote.getInstructions(), /When a user only asks for a client share link, call get_client_link/);
  assert.deepEqual(await tool('get_client_link', { notebook_id: board.notebook_id }), {
    notebook_id: board.notebook_id, project_name: 'Clerk site', client_url: origin + '/r/' + board.guest,
    expires_at: board.share_expires_at, bridge_status: null
  });
  const create = { project_name: 'Agent notebook', mode: 'flight_deck', raw_source: 'https://example.com/agent', request_id: randomUUID() };
  const created = await tool('create_notebook', create);
  assert.equal((await tool('create_notebook', create)).notebook_id, created.notebook_id);
  assert.equal(created.preview.source, 'url');
  assert.match(created.setup.next_step, /Setup complete/);
  const missingSource = await remote.callTool({ name: 'create_notebook', arguments: { project_name: 'Missing source' } });
  assert.equal(missingSource.isError, true);
  assert.match(missingSource.content[0].text, /running app port or a public HTTPS URL/);
  const publicBook = await tool('create_notebook', { project_name: 'Public preview', raw_source: 'https://example.com/preview' });
  const publicView = await read(call('/api/session/' + publicBook.urls.client.split('/').at(-1)));
  assert.equal(publicView.role, 'guest');
  assert.equal(publicView.url, 'https://example.com/preview');
  const inferred = await tool('create_notebook', { project_name: 'Local URL', raw_source: 'http://127.0.0.1:4321' });
  assert.equal(inferred.preview.source, 'localhost');
  assert.equal(inferred.mode_label, 'Zephyr');
  const encodedWebp = 'UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==';
  const queued = (await read(call(owner + '/notes', { auth: alice, body: {
    operationId: randomUUID(), text: 'Queued for an agent', viewport: { width: 32, height: 32 }, strokes: [], sendToAi: true,
    snapshot: { id: randomUUID(), width: 32, height: 32, data: encodedWebp }
  } }))).note;
  await tool('select_notebook', { project_name: board.project_name });
  assert.equal((await tool('get_ai_inbox')).notes[0].id, queued.id);
  const lease = { noteId: queued.id, agentId: 'review-agent' };
  assert.equal((await tool('claim_note', lease)).claimedBy, lease.agentId);
  assert.equal((await tool('get_note_context', { noteId: queued.id })).claimedBy, lease.agentId);
  assert.deepEqual((await tool('get_ai_inbox', { claimStatus: 'unclaimed' })).notes, []);
  await tool('release_note', lease);
  const picture = await remote.callTool({ name: 'get_annotation_snapshot', arguments: { annotation_id: queued.id, type: 'before' } });
  assert.equal(picture.content[0].data, encodedWebp);
  const reply = { note_id: queued.id, text: 'Checking this now.', request_id: randomUUID(), project_name: board.project_name };
  assert.equal((await tool('reply_note', reply)).note.replies.at(-1).text, reply.text);
  assert.equal((await tool('reply_note', reply)).replayed, true);
  await tool('claim_note', lease);
  const taskVersion = (await tool('get_note_context', { noteId: queued.id })).version;
  const finish = { notebook_id: board.notebook_id, note_id: queued.id, version: taskVersion, summary: 'Updated the reviewed heading.' };
  assert.equal((await remote.callTool({ name: 'resolve_note', arguments: { ...finish, agent_id: 'different-agent' } })).isError, true);
  assert.equal((await tool('resolve_note', { ...finish, agent_id: lease.agentId })).note.status, 'fixed');
  assert.deepEqual((await tool('get_ai_inbox')).notes, []);
  await read(call(notebook + '/feedback/' + queued.id + '/before', { auth: board.guest }), 404);
  assert.equal(created.owner, undefined);
  const args = { notebook_id: created.notebook_id, text: 'Agent feedback', request_id: randomUUID() };
  const added = (await tool('add_note', args)).note;
  assert.equal((await tool('add_note', args)).note.id, added.id);
  const fix = { notebook_id: created.notebook_id, note_id: added.id, version: added.version, summary: 'Adjusted the heading.' };
  const fixed = await tool('resolve_note', fix);
  assert.equal(fixed.note.status, 'fixed');
  assert.equal(fixed.note.after, undefined);
  assert.equal(fixed.note.history.at(-1).claim.implicit, true);
  assert.equal(fixed.note.history.at(-1).claim.claimedBy, 'personal-api-token');
  assert.equal((await tool('resolve_note', fix)).replayed, true);
  assert.equal((await remote.callTool({ name: 'resolve_note', arguments: { ...fix, summary: 'Different change.' } })).isError, true);
  assert.equal((await tool('get_notes', { notebook_id: created.notebook_id, status: 'fixed' })).notes[0].id, added.id);
  assert.equal((await tool('resolve_note', { ...fix, status: 'open', version: fixed.note.version, summary: 'One more adjustment.' })).note.status, 'open');
  const bobAgent = (await read(call('/api/dev/agent-key', { auth: bob, body: {} }))).agentKey;
  const other = new Client({ name: 'sitenote-other', version: '1.0.0' });
  t.after(() => other.close());
  await other.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { Authorization: 'Bearer ' + bobAgent } } }));
  assert.equal((await other.callTool({ name: 'get_notes', arguments: { notebook_id: created.notebook_id } })).isError, true);
  assert.equal((await other.callTool({ name: 'get_annotation_snapshot', arguments: {
    notebook_id: board.notebook_id, annotation_id: queued.id, type: 'before'
  } })).isError, true);
  assert.equal((await call('/mcp', { method: 'POST', auth: agent.slice(0, -1) + (agent.endsWith('x') ? 'y' : 'x'), body: {} })).status, 401);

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

  const canonical = resource => Object.fromEntries(['notebook_id', 'project_name', 'mode', 'mode_label', 'is_archived',
    'urls', 'preview', 'bridge', 'created_at', 'updated_at', 'owner_key'].map(key => [key, resource[key]]));
  const aliases = { client_review: ['zephyr', 'client', 'client_review'], flight_deck: ['slate', 'solo', 'flight_deck'] };
  for (const [mode, inputs] of Object.entries(aliases)) {
    for (const alias of inputs) {
      const request = { project_name: 'Alias ' + alias, mode: alias, preview_source: 'file_folder', raw_source: 'C:/My Project' };
      const rest = await read(call('/api/notebooks', { auth: alice, body: { ...request, operationId: randomUUID() } }));
      const mcp = await tool('create_notebook', request);
      assert.equal(rest.mode, mode);
      assert.equal(mcp.mode, mode);
      assert.equal(mcp.mode_label, mode === 'client_review' ? 'Zephyr' : 'Slate');
      assert.equal(!!mcp.urls.client, mode === 'client_review');
      assert.equal(mcp.preview.normalized_source, 'c:/my project');
    }
  }

  const fixture = createServer((_req, response) => response.end('bridge integration fixture'));
  fixture.listen(0, '127.0.0.1');
  await once(fixture, 'listening');
  t.after(() => fixture.close());
  const port = fixture.address().port;
  const localBook = await tool('create_notebook', {
    project_name: 'Bridge integration', port
  });
  assert.deepEqual(localBook.preview, {
    source: 'localhost', raw_source: String(port), normalized_source: 'http://localhost:' + port
  });
  assert.equal(localBook.bridge.status, 'offline');
  assert.match(localBook.setup.next_step, /bridge\.background_command/);
  assert.match(localBook.urls.dev, /\/owner\/[\w-]+$/);
  assert.match(localBook.urls.client, /\/r\/[\w-]+$/);
  const bookPath = '/api/notebooks/' + localBook.notebook_id;
  const { status_note, ...share } = await tool('get_client_link', { project_name: 'Bridge integration' });
  assert.deepEqual(share, {
    notebook_id: localBook.notebook_id, project_name: 'Bridge integration', client_url: localBook.urls.client,
    expires_at: (await read(call(bookPath, { auth: agent }))).share_expires_at, bridge_status: 'offline'
  });
  assert.equal(status_note, 'Client review page is accessible; only the live localhost preview is offline until the developer starts the bridge.');
  const offlineClient = await read(call('/api/session/' + localBook.urls.client.split('/').at(-1)));
  assert.equal(offlineClient.role, 'guest');
  assert.deepEqual(canonical(await tool('get_notebook')), canonical(localBook));
  assert.deepEqual(canonical(await read(call(bookPath, { auth: agent }))), canonical(localBook));
  assert.deepEqual(canonical(await read(call('/api/dev/review', { auth: agent }))), canonical(localBook));
  assert.deepEqual(canonical((await tool('list_notebooks', { mode: 'client' })).notebooks.find(
    row => row.notebook_id === localBook.notebook_id)), canonical(localBook));
  await read(call(bookPath, { auth: bobAgent }), 404);
  await read(call(bookPath, { auth: board.owner }), 404);
  await read(call('/api/dev/bridge?notebook_id=' + localBook.notebook_id, { auth: bobAgent }), 403);
  const credentials = await read(call('/api/dev/bridge', { auth: agent }));
  assert.equal(credentials.owner_key, localBook.owner_key);
  assert.equal((await read(call('/api/dev/bridge?notebook_id=' + localBook.notebook_id, { auth: alice }))).previewId, credentials.previewId);
  const launch = /^node -e '([^']+)' -- --background (\d+) ([\w-]+) '([^']+)'$/.exec(localBook.bridge.background_command);
  assert.ok(launch, 'MCP returned a background launcher');
  const [, script, localPort, key, backend] = launch;
  const run = require('node:util').promisify(execFile);
  async function launchBridge(command, argv) {
    if (process.platform !== 'win32') return run(process.execPath, argv, { timeout: 40000 });
    const shell = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command],
      { timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    shell.stdout.on('data', chunk => { stdout += chunk; });
    shell.stderr.on('data', chunk => { stderr += chunk; });
    // A detached process may inherit the harness pipes on Windows. Wait for
    // PowerShell itself to exit, not for the long-lived bridge to close.
    const [code] = await once(shell, 'exit');
    shell.stdout.destroy();
    shell.stderr.destroy();
    assert.equal(code, 0, stderr);
    return { stdout };
  }
  const { stdout } = await launchBridge(localBook.bridge.background_command, ['-e', script, '--', '--background', localPort, key, backend]);
  const pid = /Background process ID (\d+)/.exec(stdout);
  assert.ok(pid, stdout);
  t.after(() => { try { process.kill(Number(pid[1])); } catch (error) { if (error.code !== 'ESRCH') throw error; } });
  const live = await tool('get_notebook', { notebook_id: localBook.notebook_id });
  assert.equal(live.bridge.status, 'online');
  assert.deepEqual(await tool('get_client_link'), { ...share, bridge_status: 'online' });
  const localView = await read(call('/api/session/' + localBook.urls.client.split('/').at(-1)));
  assert.match(await (await call(localView.url)).text(), /bridge integration fixture/);
  const directory = await mkdtemp(join(tmpdir(), 'sitenote MCP '));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const index = join(directory, 'index.html');
  await writeFile(index, '<h1>Static preview through MCP</h1>');
  for (const [mode, input] of [['slate', { file_path: index }], ['zephyr', { folder_path: directory }]]) {
    const staticBook = await tool('create_notebook', { project_name: 'Static ' + mode, mode, ...input });
    const scope = { notebook_id: staticBook.notebook_id };
    const reconnect = await tool('get_bridge_setup', { ...scope, ...input });
    assert.equal(staticBook.bridge.background_command, reconnect.bridge.background_command);
    const match = /^node -e '([^']+)' -- --background (--file|--dir) (\S+) ([\w-]+) '([^']+)'$/.exec(reconnect.bridge.background_command);
    assert.ok(match);
    const [, bootstrap, kind, encoded, ownerKey, endpoint] = match;
    const launched = await launchBridge(reconnect.bridge.background_command, ['-e', bootstrap, '--', '--background', kind, encoded, ownerKey, endpoint]);
    const child = Number(/Background process ID (\d+)/.exec(launched.stdout)[1]);
    try {
      const token = (staticBook.urls.client || staticBook.urls.dev).split('/').at(-1);
      const view = await read(call('/api/session/' + token, staticBook.urls.client ? {} : { auth: ownerKey }));
      assert.match(await (await call(view.url)).text(), /Static preview through MCP/);
    } finally { process.kill(child); }
  }

  const updated = await tool('update_notebook', {
    notebook_id: localBook.notebook_id, project_name: 'Renamed', mode: 'slate', port, set_active: true
  });
  assert.equal(updated.project_name, 'Renamed');
  assert.equal(updated.mode, 'flight_deck');
  assert.equal(updated.urls.client, null);
  const privateShare = await tool('get_client_link', { notebook_id: updated.notebook_id });
  assert.equal(privateShare.client_url, null);
  assert.match(privateShare.status_note, /Slate is private/);
  const revoked = await call('/api/session/' + localBook.urls.client.split('/').at(-1));
  assert.equal(revoked.status, 410);
  await revoked.body.cancel();
  await read(call('/api/rooms/' + localBook.notebook_id + '/capture',
    { auth: localBook.urls.client.split('/').at(-1), body: frame }), 410);
  assert.deepEqual(canonical(await tool('get_notebook')), canonical(updated));
  assert.deepEqual(canonical(await read(call(bookPath, { auth: localBook.owner_key, method: 'PATCH', body: {
    raw_source: 'localhost:' + port, mode: 'zephyr'
  } }))).preview.normalized_source, 'http://localhost:' + port);
  const archiveArgs = { notebook_id: localBook.notebook_id };
  assert.equal((await tool('archive_notebook', archiveArgs)).is_archived, true);
  const missing = await read(call('/api/dev/bridge', { auth: agent }), 400);
  assert.equal(missing.error, 'NOTEBOOK_REQUIRED');
  assert.equal((await read(call('/api/dev/review?notebook_id=' + localBook.notebook_id, { auth: agent }))).is_archived, true);
  assert.ok(!(await tool('list_notebooks')).notebooks.some(row => row.notebook_id === localBook.notebook_id));
  assert.equal((await tool('list_notebooks', { include_archived: true })).notebooks.find(
    row => row.notebook_id === localBook.notebook_id).is_archived, true);
  assert.equal((await tool('archive_notebook', { ...archiveArgs, archived: false })).is_archived, false);
  await read(call('/api/dev/active-notebook', { auth: agent, body: archiveArgs }));
  assert.equal((await tool('get_notebook')).notebook_id, localBook.notebook_id);
  const sessionCreated = await read(call('/api/sessions', { auth: agent, body: { name: 'Agent REST session', mode: 'slate', port } }));
  assert.equal(sessionCreated.mode, 'flight_deck');
  assert.ok(sessionCreated.bridge.command);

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
  const remaining = temporaryView.temporaryExpiresAt - Date.now();
  assert.ok(remaining > 59 * 60000 && remaining <= 60 * 60000);
  assert.equal((await read(call(temporaryOwner))).temporaryExpiresAt, temporaryView.temporaryExpiresAt);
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
  const webp = Buffer.from(encodedWebp, 'base64');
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
  assert.equal(promotedGuest.temporaryExpiresAt, undefined);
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
