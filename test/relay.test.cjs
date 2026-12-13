const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { WebSocket } = require('ws');
const express = require('express');
const { createRelay } = require('../relay');

test('Node relay rejects malformed paths and forwards only cookies scoped to the preview', async t => {
  const session = { previewId: 'test-preview', owner: 'test-owner' };
  const relay = createRelay({ findPreview: () => session, findPreviewAccess: () => session, viewChanged() {} });
  const app = express();
  app.all('/preview/:id/*path', relay.admit, relay.preview);
  const server = app.listen(0, '127.0.0.1');
  t.after(() => server.close());
  server.on('upgrade', (req, socket, head) => relay.upgrade(req, socket, head, session.previewId));
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const bridge = new WebSocket('ws://' + host, { headers: { Authorization: 'Bearer ' + session.owner } });
  t.after(() => bridge.terminate());
  await once(bridge, 'message');
  const forwarded = [];
  bridge.on('message', data => {
    const { id, path, headers } = JSON.parse(data);
    forwarded.push({ path, cookie: headers.cookie });
    bridge.send(JSON.stringify({ id, status: 200, body: '' }));
  });
  const preview = 'http://' + host + '/preview/' + session.previewId;
  const valid = await fetch(preview + '/asset?version=1', { headers: {
    Origin: 'null', Cookie: 'notebook=private; __Secure-sitenote-preview.test-preview.cart=42; __Secure-sitenote-preview.other.cart=99'
  } });
  const invalid = await fetch(preview + '//evil.com', { headers: { Origin: 'null' } });
  assert.deepEqual([valid.status, invalid.status], [200, 400]);
  assert.deepEqual(forwarded, [{ path: '/asset?version=1', cookie: 'cart=42' }]);
  assert.equal(valid.headers.get('Access-Control-Allow-Origin'), 'null');
  assert.equal(valid.headers.get('Access-Control-Allow-Credentials'), 'true');
  assert.equal(invalid.headers.get('Access-Control-Allow-Credentials'), null);
});

test('bundled bridge relays isolated HTTP previews with binary assets and request bodies', { timeout: 25000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-relay-'));
  const bytes = Buffer.from([0, 255, 128, 33, 13, 10, 0]);
  const website = http.createServer(async (req, res) => {
    if (req.url === '/module.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end('import value from "/dep.js"; import("/lazy.js");');
    }
    if (req.url === '/_next/static/chunks/runtime.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end('const CHUNK_BASE_PATH = "/_next/";');
    }
    if (req.url === '/_next/static/chunks/hmr.js') {
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end([
        'const socketPath = "/_next/webpack-hmr";',
        'function handleDisconnect() {',
        '  newWebSocket.onerror = null;',
        '  newWebSocket.onclose = null;',
        '  newWebSocket.close();',
        '  reconnections++;',
        '  // Reload after hitting the reconnect limit.',
        '  if (reconnections > _constants.WEB_SOCKET_MAX_RECONNECTIONS) {',
        '    reloading = true;',
        '    window.location.reload();',
        '    return;',
        '  }',
        '  clearTimeout(timer);',
        '  // Wait before retrying.',
        '  timer = setTimeout(init, reconnections > 5 ? 5000 : 1000);',
        '}',
        'function reloadOnRequest() { window.location.reload(); }'
      ].join('\n'));
    }
    if (req.url === '/next-app') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<script src="/_next/static/chunks/runtime.js"></script>' +
        String.raw`<script>self.__next_f.push([1,"[\"/_next/static/chunks/page.js\",\"/_next/static/media/font.woff2\"]"])</script>` +
        String.raw`<script>const unrelated = "\"/_next/static/leave-alone.js\"";</script>`);
    }
    if (req.url === '/importmap') {
      const port = website.address().port;
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<html><head><meta http-equiv="Content-Security-Policy" content="script-src \'strict-dynamic\'">' +
        `<script type="importmap">{"imports":{"app":"/app.js","lib":"http://127.0.0.1:${port}/lib.js"}}</script></head>` +
        `<body><img srcset="http://localhost:${port}/a.png 1x, /b.png 2x"></body></html>`);
    }
    if (req.url === '/styles.css') {
      const port = website.address().port;
      res.writeHead(200, { 'content-type': 'text/css' });
      return res.end(`@import "http://127.0.0.1:${port}/base.css"; body{background:url(http://localhost:${port}/bg.png)}`);
    }
    if (req.url === '/asset') {
      res.writeHead(206, { 'content-type': 'image/png', 'content-range': 'bytes 0-6/7' });
      return res.end(bytes);
    }
    if (req.url === '/jump') {
      res.writeHead(302, { location: '/next?q=1' });
      return res.end();
    }
    if (req.url === '/nested/missing?raw=a%2Bb&raw=2') {
      res.writeHead(404, {
        'content-type': 'application/json', 'x-frame-options': 'DENY',
        'content-security-policy': "frame-ancestors 'none'; img-src 'self'",
        'content-security-policy-report-only': "frame-ancestors 'none'; default-src 'self'"
      });
      return res.end(JSON.stringify({ source: 'upstream', url: req.url }));
    }
    if (req.url === '/?entry=1' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      return res.end(req.url);
    }
    if (req.url === '/deep/base') {
      res.writeHead(200, { 'content-type': 'text/html' });
      return res.end('<base href="../shop/"><a href="../info?x=1#more">Info</a><a href="//localhost:' +
        website.address().port + '/start">Local alias</a><a href="https://example.org/out">External</a>');
    }
    if (req.url === '/deep/a') {
      res.writeHead(301, { Location: '../shop/b?x=1#section' });
      return res.end();
    }
    if (req.url === '/shop/b?x=1') {
      res.writeHead(307, { Location: '//localhost:' + website.address().port + '/shop/c' });
      return res.end();
    }
    if (req.url === '/shop/c') {
      res.writeHead(308, { Location: '?done=1#anchor' });
      return res.end();
    }
    if (req.url === '/shop/external-redirect') {
      res.writeHead(302, { Location: 'https://example.org/out' });
      return res.end();
    }
    if (req.url === '/@vite/client' || req.url === '/app/@vite/client') {
      const viteBase = req.url === '/@vite/client' ? '/' : '/app/';
      res.writeHead(200, { 'content-type': 'text/javascript' });
      return res.end('const base$1 = "/" || "/";\nconst base = ' + JSON.stringify(viteBase) +
        ' || "/";\nconst wsToken = "vite-fixture";\n' +
        'async function importUpdatedModule({ acceptedPath, timestamp }) {\n' +
        '  return import(/* @vite-ignore */ base + acceptedPath.slice(1) + `?t=${timestamp}`);\n}\n');
    }
    if (req.url === '/echo?source=relay') {
      assert.equal(req.headers['content-type'], 'application/octet-stream');
      assert.equal(req.headers.authorization, undefined);
      assert.equal(req.headers.cookie, undefined);
      req.pipe(res);
      return;
    }
    res.writeHead(200, {
      'content-type': 'text/html', 'x-frame-options': 'DENY',
      'content-security-policy': "default-src 'self'; frame-ancestors 'none'",
      'set-cookie': 'preview=private', 'clear-site-data': '"storage"'
    });
    res.end('<html><body><img src="/asset"><script type="module">import "/module.js";</script></body></html>');
  }).listen(0, '127.0.0.1');
  await once(website, 'listening');

  let base = process.env.SITENOTE_TEST_ORIGIN;
  let server, stopped;
  const bridges = [];
  try {
    if (!base) {
      const probe = http.createServer().listen(0, '127.0.0.1');
      await once(probe, 'listening');
      const port = probe.address().port;
      await new Promise(resolve => probe.close(resolve));
      server = spawn(process.execPath, ['server.js'], {
        env: { ...process.env, PORT: String(port), DATA_FILE: path.join(dir, 'data.json') },
        stdio: ['ignore', 'pipe', 'inherit']
      });
      stopped = once(server, 'exit');
      base = 'http://127.0.0.1:' + port;
      await Promise.race([once(server.stdout, 'data'), stopped.then(() => { throw new Error('Server exited'); })]);
    }
    async function session() {
      const response = await fetch(base + '/api/sessions', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: 'Relay test' })
      });
      return response.json();
    }
    const { owner, guest } = await session();
    const other = await session();
    const ownerView = await (await fetch(base + '/api/session/' + owner)).json();
    const otherOwner = await (await fetch(base + '/api/session/' + other.owner)).json();
    const previewId = ownerView.previewId;
    assert.notEqual(previewId, guest);
    assert.equal((await fetch(base + '/api/session/' + previewId)).status, 404);
    const preview = base + '/preview/' + previewId;
    assert.equal((await fetch(preview + '/')).status, 503);
    const rejected = new WebSocket(base.replace(/^http/, 'ws') + '/relay/' + previewId, {
      headers: { Authorization: 'Bearer ' + other.owner }
    });
    const [error] = await once(rejected, 'error');
    assert.match(error.message, /401/);

    const script = "fetch('" + base + "/bridge.js').then(r=>r.text()).then(eval)";
    async function connect(ownerKey, source = website.address().port) {
      const hosted = Array.isArray(source);
      const args = hosted ? source : [String(source)];
      const processHandle = spawn(process.execPath, ['-e', script, '--', ...args, ownerKey, base], {
        cwd: dir, stdio: hosted ? ['ignore', 'pipe', 'inherit', 'ipc'] : ['ignore', 'pipe', 'inherit']
      });
      const exited = once(processHandle, 'exit');
      bridges.push({ processHandle, exited });
      await Promise.race([once(processHandle.stdout, 'data'), exited.then(() => { throw new Error('Bridge exited'); })]);
      return async () => {
        if (hosted) processHandle.disconnect();
        else processHandle.kill();
        return exited;
      };
    }
    const disconnect = await connect(owner);

    const rootRedirect = await fetch(preview + '?entry=1', { redirect: 'manual' });
    assert.equal(rootRedirect.status, 307);
    assert.equal(rootRedirect.headers.get('location'), '/preview/' + previewId + '/?entry=1');
    const rootPost = await fetch(preview + '?entry=1', { method: 'POST' });
    assert.equal(await rootPost.text(), '/?entry=1');
    const missingPath = '/nested/missing?raw=a%2Bb&raw=2';
    const missing = await fetch(preview + missingPath);
    assert.equal(missing.status, 404);
    assert.deepEqual(await missing.json(), { source: 'upstream', url: missingPath });
    assert.equal(missing.headers.get('x-frame-options'), null);
    assert.doesNotMatch(missing.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(missing.headers.get('content-security-policy-report-only')?.trim(), "default-src 'self'");

    const response = await fetch(preview + '/');
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, new RegExp('/preview/' + previewId + '/asset'));
    assert.match(html, new RegExp('import "/preview/' + previewId + '/module.js"'));
    const moduleResponse = await fetch(preview + '/module.js', { headers: { Origin: 'null' } });
    assert.match(moduleResponse.headers.get('content-type'), /^application\/javascript\b/);
    assert.equal(moduleResponse.headers.get('access-control-allow-origin'), 'null');
    const moduleText = await moduleResponse.text();
    assert.match(moduleText, new RegExp('from "/preview/' + previewId + '/dep.js"'));
    assert.match(moduleText, new RegExp('import\\("/preview/' + previewId + '/lazy.js"\\)'));
    const nextHtml = await (await fetch(preview + '/next-app')).text();
    const prefix = '/preview/' + previewId;
    assert.ok(nextHtml.includes('src="' + prefix + '/_next/static/chunks/runtime.js"'));
    assert.ok(nextHtml.includes('\\"' + prefix + '/_next/static/chunks/page.js'));
    assert.ok(nextHtml.includes('\\"' + prefix + '/_next/static/media/font.woff2'));
    assert.ok(nextHtml.includes('\\"/_next/static/leave-alone.js'));
    const runtime = await (await fetch(preview + '/_next/static/chunks/runtime.js')).text();
    assert.equal(runtime, 'const CHUNK_BASE_PATH = "' + prefix + '/_next/";');
    const hmr = await (await fetch(preview + '/_next/static/chunks/hmr.js')).text();
    assert.match(hmr, /newWebSocket\.close\(\);\s*\}/);
    assert.doesNotMatch(hmr, /setTimeout\(init|reconnections\+\+/);
    assert.match(hmr, /reloadOnRequest\(\) \{ window\.location\.reload\(\); \}/);
    const importMapHtml = await (await fetch(preview + '/importmap')).text();
    assert.ok(importMapHtml.includes('"app":"' + prefix + '/app.js"'));
    assert.ok(importMapHtml.includes('"lib":"' + prefix + '/lib.js"'));
    assert.ok(importMapHtml.includes('srcset="' + prefix + '/a.png 1x, ' + prefix + '/b.png 2x"'));
    assert.match(importMapHtml, /content="script-src 'strict-dynamic' 'nonce-[^']+'"/);
    const cssText = await (await fetch(preview + '/styles.css')).text();
    assert.equal(cssText, `@import "${prefix}/base.css"; body{background:url(${prefix}/bg.png)}`);
    assert.match(html, /^<html><script src="[^"]+\/__sitenote\/preview-hook\.js"[^>]*><\/script><body>/);
    assert.equal(response.headers.get('x-frame-options'), null);
    assert.deepEqual(response.headers.getSetCookie(), [
      `__Secure-sitenote-preview.${previewId}.preview=private; Path=${prefix}/; Secure; HttpOnly; SameSite=None`,
      `__Secure-sitenote-preview.${previewId}.preview=private; Path=${prefix}/; Secure; HttpOnly; SameSite=None; Partitioned`
    ]);
    assert.equal(response.headers.get('clear-site-data'), null);
    assert.doesNotMatch(response.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(response.headers.get('content-security-policy'), /sandbox allow-scripts allow-forms/);

    const [asset, post, redirected, hook, legacyHook, isolated] = await Promise.all([
      fetch(preview + '/asset', { headers: { Range: 'bytes=0-6' } }),
      fetch(preview + '/echo?source=relay', {
        method: 'POST', body: bytes, headers: { 'Content-Type': 'application/octet-stream', Authorization: 'Bearer example', Cookie: 'notebook=private' }
      }),
      fetch(preview + '/jump', { redirect: 'manual' }),
      fetch(preview + '/__sitenote/preview-hook.js'),
      fetch(preview + '/__scopeshield/preview-hook.js'),
      fetch(base + '/preview/' + otherOwner.previewId + '/')
    ]);
    assert.equal(asset.status, 206);
    assert.equal(asset.headers.get('content-range'), 'bytes 0-6/7');
    assert.deepEqual(Buffer.from(await asset.arrayBuffer()), bytes);
    assert.deepEqual(Buffer.from(await post.arrayBuffer()), bytes);
    assert.equal(redirected.headers.get('location'), '/preview/' + previewId + '/next?q=1');
    const deep = await (await fetch(preview + '/deep/base')).text();
    assert.ok(deep.includes('<base href="' + prefix + '/shop/">'));
    assert.ok(deep.includes('href="' + prefix + '/info?x=1#more"'));
    assert.ok(deep.includes('href="' + prefix + '/start"'));
    assert.ok(deep.includes('href="https://example.org/out"'));
    for (const [route, status, next] of [
      ['/deep/a', 301, '/shop/b?x=1#section'],
      ['/shop/b?x=1', 307, '/shop/c'],
      ['/shop/c', 308, '/shop/c?done=1#anchor']
    ]) {
      const response = await fetch(preview + route, { redirect: 'manual' });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('location'), prefix + next);
      await response.body?.cancel();
    }
    const externalRedirect = await fetch(preview + '/shop/external-redirect', { redirect: 'manual' });
    assert.equal(externalRedirect.status, 502);
    assert.equal(externalRedirect.headers.get('location'), null);
    assert.match(await externalRedirect.text(), /outside its configured local site/);
    for (const [route, viteBase] of [['/@vite/client', '/'], ['/app/@vite/client', '/app/']]) {
      const runtime = await fetch(preview + route);
      assert.equal(runtime.status, 200);
      const source = await runtime.text();
      assert.ok(source.includes('const base = ' + JSON.stringify(prefix + viteBase) + ' || "/";'));
      assert.ok(source.includes('const base$1 = "/" || "/";'));
      assert.ok(source.includes('import(/* @vite-ignore */ base + acceptedPath.slice(1)'));
    }
    assert.match(await hook.text(), /scopeshield:anchor/);
    assert.equal(legacyHook.status, 200);
    assert.equal(isolated.status, 503);

    await connect(other.owner);
    const otherPreview = base + '/preview/' + otherOwner.previewId + '/';
    assert.match(await (await fetch(otherPreview)).text(), new RegExp('/preview/' + otherOwner.previewId + '/asset'));
    const oversized = await fetch(preview + '/echo?source=relay', {
      method: 'POST', body: Buffer.alloc(4 * 1024 * 1024 + 1), headers: { 'Content-Type': 'application/octet-stream' }
    });
    assert.equal(oversized.status, 413);
    await disconnect();
    for (let attempt = 0; attempt < 20; attempt++) {
      if ((await fetch(preview + '/')).status === 503) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal((await fetch(preview + '/')).status, 503);
    assert.equal((await fetch(otherPreview)).status, 200);
    await connect(owner);
    assert.equal((await fetch(preview + '/')).status, 200);

    const revoke = await fetch(base + '/api/session/' + owner + '/client-access', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'end', guest })
    });
    assert.equal(revoke.status, 200);
    assert.equal((await fetch(preview + '/')).status, 404);
    assert.equal((await fetch(preview + '/__sitenote/preview-hook.js')).status, 404);
    const updated = await (await fetch(base + '/api/session/' + owner)).json();
    assert.equal(updated.previewId, previewId);
    assert.notEqual(updated.url, '/preview/' + previewId + '/');
    const ownerPreview = await fetch(base + updated.url);
    assert.equal(ownerPreview.status, 200);
    assert.ok((await ownerPreview.text()).includes(updated.url + 'asset'));
    assert.deepEqual(Buffer.from(await (await fetch(base + updated.url + 'asset')).arrayBuffer()), bytes);

    const ipv6Site = http.createServer((req, res) => res.end('IPv6 loopback')).listen(0, '::1');
    await once(ipv6Site, 'listening');
    try {
      const ipv6Session = await session();
      const ipv6View = await (await fetch(base + '/api/session/' + ipv6Session.owner)).json();
      await connect(ipv6Session.owner, ipv6Site.address().port);
      const ipv6Response = await fetch(base + '/preview/' + ipv6View.previewId + '/');
      assert.equal(ipv6Response.status, 200);
      assert.equal(await ipv6Response.text(), 'IPv6 loopback');
    } finally {
      await new Promise(resolve => ipv6Site.close(resolve));
    }

    const shared = path.join(dir, 'static site');
    fs.mkdirSync(shared);
    fs.writeFileSync(path.join(shared, 'index.html'), '<html><head><link rel="stylesheet" href="/theme.css"></head><body>Folder preview</body></html>');
    fs.writeFileSync(path.join(shared, 'theme.css'), 'body{color:black}');
    const folder = await session();
    const closeFolder = await connect(folder.owner, ['--dir', shared]);
    const folderView = await (await fetch(base + '/api/session/' + folder.guest)).json();
    const folderPage = await fetch(base + folderView.url);
    assert.equal(folderPage.status, 200);
    const folderHtml = await folderPage.text();
    assert.ok(folderHtml.includes(folderView.url + 'theme.css'));
    assert.match(folderHtml, /__sitenote\/preview-hook\.js/);
    const stylesheet = await fetch(base + folderView.url + 'theme.css');
    assert.match(stylesheet.headers.get('content-type'), /^text\/css\b/);
    assert.equal(await stylesheet.text(), 'body{color:black}');
    assert.deepEqual(await closeFolder(), [0, null]);
    assert.equal((await fetch(base + folderView.url)).status, 503);
  } finally {
    for (const { processHandle, exited } of bridges) {
      if (processHandle.exitCode === null && processHandle.signalCode === null) processHandle.kill();
      await exited;
    }
    if (server?.exitCode === null) server.kill();
    await stopped;
    await new Promise(resolve => website.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
