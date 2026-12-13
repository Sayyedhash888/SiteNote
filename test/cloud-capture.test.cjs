const { test } = require('node:test');
const assert = require('node:assert/strict');
const { buildSync } = require('esbuild');

// Bundle Worker ESM and the shared CommonJS validators just as Wrangler does.
const bundle = buildSync({ entryPoints: ['src/cloud-capture.mjs'], bundle: true, platform: 'node',
  format: 'cjs', write: false }).outputFiles[0].text;
const { blocked, captureRequest } = Function('module', 'require', bundle + '\nreturn module.exports')({}, require);
const origin = new URL('https://review.example.org/');
const env = { BROWSER_WORKER_URL: 'https://browser.example.org', BROWSER_WORKER_TOKEN: 'private-token' };
const request = (args, consent = '1') => new Request(origin, { method: 'POST',
  headers: { Cookie: 'private', Authorization: 'Bearer session', ...(consent && { 'X-SiteNote-Cloud-Consent': consent }) },
  body: JSON.stringify({ url: 'https://www.example.com/', ...args }) });

test('Cloud Render and its mode probe cannot send a URL without explicit consent', async t => {
  const upstream = t.mock.method(global, 'fetch', async () => assert.fail('Cloud Render reached an upstream service'));
  for (const consent of ['', '0', 'false']) {
    for (const [mode, guest] of [[false, undefined], [true, undefined], [false, { url: 'https://www.example.com/' }]]) {
      const response = await captureRequest(request({}, consent), env, null, mode, guest);
      assert.equal(response.status, 403);
      assert.equal((await response.json()).code, 'CLOUD_CONSENT_REQUIRED');
    }
  }
  assert.equal(upstream.mock.callCount(), 0);
});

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
    assert.equal(options.redirect, 'manual');
    assert.deepEqual(options.headers, { Authorization: 'Bearer private-token', 'Accept-Encoding': 'identity', 'Content-Type': 'application/json' });
    assert.deepEqual(JSON.parse(options.body), { url: 'https://www.example.com/', width: 1280, height: 720,
      fullPage: true, waitMs: 3000, noCache: true });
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

test('Cloud Render timeout reports the configured 45-second budget', async t => {
  t.mock.method(global, 'fetch', async () => { throw new DOMException('Timed out', 'TimeoutError'); });
  const response = await captureRequest(request({}), env, {}, false);
  assert.equal(response.status, 502);
  assert.match((await response.json()).message, /45 seconds/);
});

test('a disallowed reported landing URL never reaches the viewer', async t => {
  t.mock.method(global, 'fetch', async () => Response.json({
    ok: true, finalUrl: 'https://localhost/', pageSize: { width: 800, height: 600 }, screenshotBase64: 'sensitive'
  }));
  const response = await captureRequest(request({}), env, {}, false);
  assert.equal(response.status, 502);
  assert.doesNotMatch(await response.text(), /sensitive|localhost/);
});

test('public redirects are allowed for accounts, guests only receive their exact room image', async t => {
  const url = 'https://www.example.com/path?review=1';
  let finalUrl = 'https://www.example.org/landing';
  t.mock.method(global, 'fetch', async (_, options) => {
    assert.equal(options.headers.Authorization, 'Bearer private-token');
    const sent = JSON.parse(options.body);
    assert.equal(sent.url, url);
    assert.equal(sent.fullPage, false);
    assert.equal(sent.waitMs, 3000);
    assert.equal(sent.noCache, true);
    return Response.json({ ok: true, finalUrl, screenshotBase64: 'image', pageSize: { width: 800, height: 600 },
      elements: [{ name: 'private' }], consoleErrors: ['private'] });
  });
  const guest = () => captureRequest(request({}), env, null, false, { url });
  assert.equal((await captureRequest(request({ url, viewportOnly: true }), env, {}, false)).status, 200);
  assert.equal((await guest()).status, 403);
  finalUrl = undefined;
  assert.equal((await guest()).status, 502);
  finalUrl = url;
  assert.deepEqual(await (await guest()).json(), { screenshotBase64: 'image' });
});

test('full-page review stills use the server settle budget without disabling optional caching', async t => {
  t.mock.method(global, 'fetch', async (_, options) => {
    const sent = JSON.parse(options.body);
    assert.equal(sent.fullPage, true);
    assert.equal(sent.waitMs, 3000);
    assert.equal(sent.noCache, false);
    return Response.json({ ok: true, pageSize: { width: 1280, height: 2400 }, screenshotBase64: 'image' });
  });
  assert.equal((await captureRequest(request({ waitMs: 60000 }), env, {}, false)).status, 200);
});

test('workerd reaches the browser service without following service redirects', async t => {
  const { Miniflare, convertV4MiniflareOptions, Response: WorkerResponse } = require('miniflare');
  const script = buildSync({
    stdin: { resolveDir: process.cwd(), contents: `
      import { captureRequest } from './src/cloud-capture.mjs';
      export default { fetch(request, env) { return captureRequest(request, env, null, false); } };
    ` },
    banner: { js: "import { createRequire } from 'node:module'; const require = createRequire('/test.mjs');" },
    bundle: true, platform: 'node', format: 'esm', write: false
  }).outputFiles[0].text;
  const calls = [];
  const mf = new Miniflare(convertV4MiniflareOptions({
    modules: true, script, compatibilityDate: '2026-11-29', compatibilityFlags: ['nodejs_compat'],
    bindings: env, outboundService: async req => {
      calls.push(req.url);
      if (calls.length === 1) return WorkerResponse.redirect('https://other.example.org/', 302);
      return WorkerResponse.json({ ok: true, finalUrl: 'https://www.example.com/',
        screenshotBase64: 'image', pageSize: { width: 1280, height: 720 } });
    }
  }));
  t.after(() => mf.dispose());
  const capture = () => mf.dispatchFetch(origin, { method: 'POST', headers: { 'X-SiteNote-Cloud-Consent': '1' }, body: JSON.stringify({ url: 'https://www.example.com/' }) });
  const redirect = await capture();
  assert.equal(redirect.status, 502);
  assert.match((await redirect.json()).message, /endpoint redirected/);
  assert.equal((await capture()).status, 200);
  assert.deepEqual(calls, Array(2).fill('https://browser.example.org/capture'));
});
