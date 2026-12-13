const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { test } = require('node:test');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');
const { hmrTarget, hmrMaxFrame } = require('../bridge-hmr');

test('dev sockets admit only supported loopback framework paths and protocols', () => {
  assert.equal(hmrTarget('/?token=dev', 'vite-hmr'), '/?token=dev');
  assert.equal(hmrTarget('/_next/webpack-hmr?state=123'), '/_next/webpack-hmr?state=123');
  assert.equal(hmrTarget('/ws'), '/ws');
  assert.equal(hmrTarget('/sockjs-node/websocket'), '/sockjs-node/websocket');
  for (const [path, protocol] of [['/'], ['/ws', 'other'], ['/private'], ['//outside.example/ws'],
    ['/nested/../ws'], ['/ws#fragment'], ['/ws\n']]) assert.equal(hmrTarget(path, protocol), null);
});

test('Worker multiplexes opted-in owner HMR channels and checks the live bridge without replacing it', { timeout: 30000 }, async t => {
  const worker = await unstable_dev('src/worker.js', {
    config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: { DISABLE_AUTH: 'true' },
    experimental: { disableExperimentalWarning: true, watch: false }
  });
  t.after(() => worker.stop());
  const base = 'http://' + worker.address + ':' + worker.port;
  const wsBase = base.replace(/^http/, 'ws');
  const call = (path, key, body) => fetch(base + path, {
    method: body ? 'POST' : 'GET',
    headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(key ? { Authorization: 'Bearer ' + key } : {}) },
    body: body && JSON.stringify(body)
  });
  const created = await call('/api/notebooks/open-or-create', 'sn_dev_' + 'a'.repeat(43),
    { project_name: 'Private HMR fixture', mode: 'client_review', preview_source: 'localhost', raw_source: '4311',
      operationId: randomUUID() });
  assert.equal(created.status, 200);
  const { owner, guest } = await created.json();
  const json = async response => (await response).json();
  const ownerView = await json(call('/api/session/' + owner, owner));
  const bridge = new WebSocket(wsBase + '/relay/' + ownerView.previewId, { headers: { Authorization: 'Bearer ' + owner } });
  t.after(() => bridge.terminate());
  assert.equal(JSON.parse((await once(bridge, 'message', { signal: AbortSignal.timeout(5000) }))[0]).type, 'ready');
  const preview = async key => (await json(call('/api/session/' + key, key))).url.replace(/\/$/, '');
  const ownerPath = await preview(owner);
  const guestPath = await preview(guest);
  assert.notEqual(ownerPath, guestPath);
  const hmr = (prefix, path, protocols = []) => {
    const socket = new WebSocket(wsBase + prefix + '/__sitenote/hmr?path=' + encodeURIComponent(path), protocols, { origin: 'null' });
    t.after(() => socket.terminate());
    return socket;
  };
  const unsupported = hmr(ownerPath, '/ws');
  const [unsupportedError] = await once(unsupported, 'error', { signal: AbortSignal.timeout(5000) });
  assert.match(unsupportedError.message, /503/);
  bridge.send(JSON.stringify({ type: 'bridge-capabilities', hmr: true }));

  const upstream = new Map();
  bridge.on('message', raw => {
    const message = JSON.parse(raw);
    if (message.type === 'hmr-open') {
      upstream.set(message.id, message.path);
      bridge.send(JSON.stringify({ id: message.id, type: 'hmr-opened', protocol: message.protocol }));
    } else if (message.type === 'hmr-data') {
      bridge.send(JSON.stringify({ id: message.id, type: 'hmr-data', data: upstream.get(message.id) + ':' + message.data }));
    } else if (message.type === 'request') {
      assert.equal(message.method, 'HEAD');
      bridge.send(JSON.stringify({ id: message.id, status: 200,
        headers: { 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; frame-ancestors 'none'" }, body: '' }));
    }
  });
  const healthResponse = await call('/api/dev/bridge/health', owner);
  assert.equal(healthResponse.status, 200);
  const health = await healthResponse.json();
  assert.equal(health.tunnel.reachable, true);
  assert.equal(health.tunnel.targetStatus, 200);
  assert.ok(health.tunnel.roundTripMs >= 0);
  assert.deepEqual(health.websocket, { upgraded: true, developmentOptIn: true, openDevelopmentChannels: 0 });
  assert.equal(health.framing.verified, true);
  assert.equal((await call('/api/dev/bridge/health', guest)).status, 403);
  assert.match(await (await call(ownerPath + '/__sitenote/preview-hook.js')).text(), /^globalThis\.__siteNoteHmrEnabled/);
  assert.doesNotMatch(await (await call(guestPath + '/__sitenote/preview-hook.js')).text(), /^globalThis\.__siteNoteHmrEnabled/);

  for (const [prefix, path] of [[guestPath, '/ws'], [ownerPath, '/not-dev']]) {
    const denied = hmr(prefix, path);
    assert.match((await once(denied, 'error', { signal: AbortSignal.timeout(5000) }))[0].message, /404/);
  }
  const first = hmr(ownerPath, '/ws');
  const second = hmr(ownerPath, '/?token=fixture', ['vite-hmr']);
  await Promise.all([first, second].map(ws => once(ws, 'open', { signal: AbortSignal.timeout(5000) })));
  assert.equal(second.protocol, 'vite-hmr');
  const answers = [first, second].map(ws => once(ws, 'message', { signal: AbortSignal.timeout(5000) }));
  first.send('first');
  second.send('second');
  assert.deepEqual((await Promise.all(answers)).map(([raw]) => raw.toString()), ['/ws:first', '/?token=fixture:second']);
  const closedFirst = once(first, 'close', { signal: AbortSignal.timeout(5000) });
  first.send('a'.repeat(hmrMaxFrame + 1));
  await closedFirst;
  assert.equal(second.readyState, WebSocket.OPEN);
  const closedSecond = once(second, 'close', { signal: AbortSignal.timeout(5000) });
  bridge.close();
  await closedSecond;
});
