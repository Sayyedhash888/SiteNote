const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

// Bundle Worker ESM and the shared CommonJS validators just as Wrangler does.
const bundle = buildSync({ entryPoints: ['src/cloud-capture.mjs'], bundle: true, platform: 'node',
  format: 'cjs', write: false }).outputFiles[0].text;
const { blocked, captureRequest } = Function('module', 'require', bundle + '\nreturn module.exports')({}, require);
const origin = new URL('https://review.example.org/');
const env = { BROWSER_WORKER_URL: 'https://browser.example.org', BROWSER_WORKER_TOKEN: 'private-token' };
const request = args => new Request(origin, { method: 'POST',
  headers: { Cookie: 'private', Authorization: 'Bearer session' },
  body: JSON.stringify({ url: 'https://www.example.com/', ...args }) });

test('framing policy uses enforcing ancestors and exact origins', () => {
  for (const [policy, expected] of [
    ["frame-ancestors 'none'", true], ["frame-ancestors 'self'", true],
    ["script-src 'none'; frame-ancestors https://*.example.org", false],
    ['frame-ancestors https://review.example.org:443', false],
    ['frame-ancestors https://review.example.org.attacker.com', true],
    ["frame-ancestors *, frame-ancestors 'none'", true], ['frame-ancestors https:', false]
  ]) assert.equal(blocked(new Headers({ 'Content-Security-Policy': policy }), origin), expected, policy);
  for (const value of ['DENY', 'sameorigin']) assert.ok(blocked(new Headers({ 'X-Frame-Options': value }), origin));
});

test('probe retries unsupported HEAD, remembers blocked hosts and skips future probes', async t => {
  const hosts = new Set();
  const registry = { cloudMode(host, remember) { if (remember) hosts.add(host); return hosts.has(host); } };
  const calls = [];
  t.mock.method(global, 'fetch', async (target, options) => {
    calls.push(options.method);
    assert.equal(options.headers, undefined);
    return options.method === 'HEAD' ? new Response(null, { status: 405 }) :
      new Response(null, { headers: { 'X-Frame-Options': 'DENY' } });
  });
  for (let i = 0; i < 2; i++) {
    const result = await captureRequest(request({}), env, registry, true);
    assert.equal((await result.json()).mode, 'cloud_browser');
  }
  assert.deepEqual(calls, ['HEAD', 'GET']);
});

test('capture forwards only approved options and masks upstream failures', async t => {
  let count = 0;
  t.mock.method(global, 'fetch', async (target, options) => {
    count++;
    assert.equal(target.href, 'https://browser.example.org/capture');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, { Authorization: 'Bearer private-token', 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(options.body), { url: 'https://www.example.com/', width: 1280, height: 720,
      fullPage: true, waitMs: 500, noCache: true });
    return count === 1 ? Response.json({ ok: true, pageSize: { width: 1280, height: 2400 }, screenshotBase64: 'abc' })
      : new Response('private-token', { status: 500 });
  });
  const capture = args => captureRequest(request({ noCache: true, waitMs: 0, cookies: 'bad', ...args }), env, {}, false);
  for (const url of ['https://localhost', 'https://[::1]', 'http://example.org', 'https://user@example.org',
    'https://review.example.org.', 'https://169.254.169.254']) assert.equal((await capture({ url })).status, 400);
  assert.equal((await capture({ width: -1 })).status, 400);
  assert.equal((await capture()).status, 200);
  const failure = await capture();
  assert.equal(failure.status, 502);
  assert.doesNotMatch(await failure.text(), /private-token/);
  assert.equal(count, 2);
});

test('framing probe stops before following a disallowed redirect', async t => {
  const calls = [];
  t.mock.method(global, 'fetch', async target => {
    calls.push(target.href);
    return Response.redirect('https://localhost/', 302);
  });
  const response = await captureRequest(request({}), env, { cloudMode: () => false }, true);
  assert.equal((await response.json()).mode, 'iframe');
  assert.deepEqual(calls, ['https://www.example.com/']);
});

test('a disallowed reported landing URL never reaches the viewer', async t => {
  t.mock.method(global, 'fetch', async () => Response.json({
    ok: true, finalUrl: 'https://localhost/', pageSize: { width: 800, height: 600 }, screenshotBase64: 'sensitive'
  }));
  const response = await captureRequest(request({}), env, {}, false);
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /sensitive|localhost/);
});
