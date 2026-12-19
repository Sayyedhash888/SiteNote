const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomUUID } = require('node:crypto');
const { once, on } = require('node:events');
const { createServer } = require('node:http');
const { test } = require('node:test');
const { WebSocketServer } = require('ws');

const owner = 'test-owner';
const runner = 'public/bridge.js';

async function listen(server, host = '127.0.0.1') {
  server.listen(0, host);
  await once(server, 'listening');
  return 'http://' + (host === '::1' ? '[::1]' : host) + ':' + server.address().port;
}

function inbox(socket) {
  const incoming = on(socket, 'message', { signal: AbortSignal.timeout(12000) });
  return {
    async take(type, id) {
      for (;;) {
        const { done, value } = await incoming.next();
        if (done) break;
        const item = JSON.parse(value[0]);
        if (item.type === type && (!id || item.id === id)) return item;
      }
      throw Error('Missing ' + type);
    }
  };
}

const send = (socket, type, properties = {}) => socket.send(JSON.stringify({ type, ...properties }));

test('a slow relay drains a large response without disconnecting the next module', { timeout: 16000 }, async t => {
  const local = createServer((req, res) => {
    if (req.url === '/large') return res.end(Buffer.alloc(12 * 1024 * 1024));
    res.end('export default 42');
  });
  await listen(local);
  const hosted = createServer((req, res) => res.end(JSON.stringify({ role: 'owner', previewId: 'preview' })));
  const tunnels = new WebSocketServer({ server: hosted });
  const base = await listen(hosted);
  const first = once(tunnels, 'connection');
  const child = spawn(process.execPath, [runner, String(local.address().port), owner, base], { stdio: 'ignore' });
  t.after(() => {
    child.kill();
    for (const socket of tunnels.clients) socket.terminate();
    tunnels.close();
    hosted.close();
    local.close();
  });
  const [socket] = await first;
  const incoming = inbox(socket);
  send(socket, 'ready');
  socket.pause();
  const large = randomUUID(), small = randomUUID();
  send(socket, 'request', { id: large, method: 'GET', path: '/large' });
  await new Promise(resolve => setTimeout(resolve, 500));
  send(socket, 'request', { id: small, method: 'GET', path: '/next.js' });
  await new Promise(resolve => setTimeout(resolve, 250));
  socket.resume();
  const replies = [await incoming.take(undefined), await incoming.take(undefined)];
  assert.equal(replies.find(r => r.id === large).body.length, 16 * 1024 * 1024);
  assert.equal(Buffer.from(replies.find(r => r.id === small).body, 'base64').toString(), 'export default 42');
});

test('a rate-limited bridge tells the developer when to retry the same command', { timeout: 8000 }, async t => {
  const server = createServer((request, response) => {
    assert.equal(request.url, '/api/dev/bridge');
    response.writeHead(429, { 'Retry-After': '17' }).end();
  });
  const base = await listen(server);
  t.after(() => new Promise(resolve => server.close(resolve)));
  const child = spawn(process.execPath, [runner, '3210', owner, base], { stdio: ['ignore', 'ignore', 'pipe'] });
  t.after(() => { if (child.exitCode === null) child.kill(); });
  let stderr = '';
  child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
  assert.equal((await once(child, 'close'))[0], 1);
  assert.match(stderr, /retry this same bridge command in 17 seconds/i);
  assert.doesNotMatch(stderr, /copy a fresh|test-owner/i);
});

for (const host of ['127.0.0.1', '::1']) test('opt-in CLI multiplexes bounded HMR and reconnects for ' + host, { timeout: 16000 }, async t => {
  const local = createServer();
  const dev = new WebSocketServer({ server: local });
  const opened = [];
  dev.on('connection', (websocket, request) => {
    opened.push(request.url);
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.origin, undefined);
    websocket.on('message', (message, binary) => {
      assert.equal(binary, false);
      websocket.send(request.url + ':' + message.toString());
    });
  });
  await listen(local, host);

  const hosted = createServer((request, response) => {
    assert.equal(request.url, '/api/dev/bridge');
    assert.equal(request.headers.authorization, 'Bearer ' + owner);
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify({ role: 'owner', previewId: 'preview' }));
  });
  const tunnels = new WebSocketServer({ server: hosted });
  const base = await listen(hosted);
  const first = once(tunnels, 'connection');
  const child = spawn(process.execPath, [runner, String(local.address().port), owner, base], {
    env: { ...process.env, SITENOTE_BRIDGE_HMR: '1' }, stdio: 'ignore'
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    for (const sockets of [tunnels, dev]) {
      for (const websocket of sockets.clients) websocket.terminate();
      await new Promise(resolve => sockets.close(resolve));
    }
    for (const server of [hosted, local]) {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  });

  const [socket, request] = await first;
  assert.equal(request.url, '/relay/preview');
  assert.equal(request.headers.authorization, 'Bearer ' + owner);
  const messages = inbox(socket);
  send(socket, 'ready');
  assert.equal((await messages.take('bridge-capabilities')).hmr, true);
  const vite = randomUUID(), next = randomUUID(), invalid = randomUUID();
  send(socket, 'hmr-open', { id: invalid, path: '/not-an-hmr-endpoint' });
  await messages.take('hmr-close', invalid);
  send(socket, 'hmr-open', { id: vite, path: '/?token=fixture', protocol: 'vite-hmr' });
  assert.equal((await messages.take('hmr-opened', vite)).protocol, 'vite-hmr');
  send(socket, 'hmr-open', { id: next, path: '/_next/webpack-hmr' });
  await messages.take('hmr-opened', next);
  send(socket, 'hmr-data', { id: vite, data: 'vite message' });
  assert.equal((await messages.take('hmr-data', vite)).data, '/?token=fixture:vite message');
  send(socket, 'hmr-data', { id: next, data: 'next message' });
  assert.equal((await messages.take('hmr-data', next)).data, '/_next/webpack-hmr:next message');
  assert.deepEqual(opened, ['/?token=fixture', '/_next/webpack-hmr']);

  send(socket, 'hmr-data', { id: vite, data: 'a'.repeat(65537) });
  await messages.take('hmr-close', vite);
  send(socket, 'hmr-data', { id: next, data: 'still open' });
  assert.equal((await messages.take('hmr-data', next)).data, '/_next/webpack-hmr:still open');

  const reconnected = once(tunnels, 'connection');
  const localClosed = Promise.all([...dev.clients].map(channel => once(channel, 'close')));
  socket.send('not JSON');
  await localClosed;
  const [replacement] = await reconnected;
  const fresh = inbox(replacement);
  send(replacement, 'ready');
  assert.equal((await fresh.take('bridge-capabilities')).hmr, true);
});

test('bridge --check returns structured local and hosted diagnostics without upgrading a socket', { timeout: 8000 }, async t => {
  const fixture = createServer((request, response) => {
    if (request.url === '/api/dev/bridge/health') {
      assert.equal(request.headers.authorization, 'Bearer ' + owner);
      return response.end(JSON.stringify({ tunnel: { reachable: true, roundTripMs: 10 },
        websocket: { connected: true }, framing: { mode: 'scoped-preview' } }));
    }
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.method, 'HEAD');
    response.writeHead(200, { 'X-Frame-Options': 'DENY' }).end();
  });
  fixture.on('upgrade', () => assert.fail('Diagnostics must not replace an active bridge'));
  t.after(() => { fixture.closeAllConnections(); fixture.close(); });
  const origin = await listen(fixture);
  const args = [runner, '--check', String(fixture.address().port), owner, origin];
  const child = spawn(process.execPath, args);
  let output = '';
  child.stdout.on('data', bytes => { output += bytes; });
  assert.equal((await once(child, 'close'))[0], 0);
  assert.ok(!output.includes(owner));
  const report = JSON.parse(output);
  assert.equal(report.local.reachable, true);
  assert.equal(report.local.sendsFrameRestrictions, true);
  assert.equal(report.hosted.tunnel.roundTripMs, 10);
});
