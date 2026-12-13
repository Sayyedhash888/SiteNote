const assert = require('node:assert/strict');
const { once } = require('node:events');
const { test } = require('node:test');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');

test('Worker Local Bridge preserves its own preview cookies but not notebook or unrelated credentials', { timeout: 30000 }, async t => {
  const worker = await unstable_dev('src/worker.js', {
    config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: { DISABLE_AUTH: 'true' },
    experimental: { disableExperimentalWarning: true, watch: false }
  });
  t.after(() => worker.stop());
  const base = 'http://' + worker.address + ':' + worker.port;
  const create = await fetch(base + '/api/sessions', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Cookie isolation fixture', source: 'local', port: 3210 })
  });
  assert.equal(create.status, 200);
  const { owner } = await create.json();
  const view = await (await fetch(base + '/api/session/' + owner)).json();
  const socket = new WebSocket(base.replace(/^http/, 'ws') + '/relay/' + view.previewId,
    { headers: { Authorization: 'Bearer ' + owner } });
  t.after(() => socket.terminate());
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).type, 'ready');
  const online = await (await fetch(base + '/api/session/' + owner)).json();
  const prefix = new URL(online.url, base).pathname.replace(/\/$/, '');
  assert.match(prefix, /^\/preview\/[\w-]+$/);
  const ownCookie = '__Secure-sitenote-preview.' + prefix.split('/').at(-1) + '.theme=dark';
  const relayRequest = once(socket, 'message', { signal: AbortSignal.timeout(8000) });
  const response = fetch(base + prefix + '/settings?raw=1%2B2', {
    headers: { Cookie: '__session=account-secret; __Secure-sitenote-preview.other.theme=other; ' + ownCookie,
      Authorization: 'Bearer private-header', Origin: 'null', 'X-SiteNote-User': 'untrusted' }
  });
  const packet = JSON.parse((await relayRequest)[0]);
  assert.equal(packet.type, 'request');
  assert.equal(packet.path, '/settings?raw=1%2B2');
  assert.equal(packet.headers.cookie, 'theme=dark');
  for (const header of ['authorization', 'origin', 'x-sitenote-user', 'host', 'referer']) {
    assert.ok(!Object.hasOwn(packet.headers, header), header);
  }
  socket.send(JSON.stringify({ id: packet.id, status: 200, headers: { 'content-type': 'text/plain' },
    cookies: ['theme=blue; Path=/settings; Domain=example.org; Secure'], body: Buffer.from('fixture').toString('base64') }));
  const result = await response;
  assert.equal(result.status, 200);
  assert.equal(await result.text(), 'fixture');
  assert.equal(result.headers.get('Referrer-Policy'), 'no-referrer');
  for (const cookie of result.headers.getSetCookie()) {
    assert.match(cookie, /\.theme=blue;/);
    assert.ok(cookie.includes('Path=' + prefix + '/settings'));
    assert.doesNotMatch(cookie, /Domain=/i);
  }
  assert.equal(result.headers.getSetCookie().length, 2);
});
