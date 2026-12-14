const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { resolve, join } = require('node:path');
const { tmpdir } = require('node:os');
const { buildSync } = require('esbuild');
const { unstable_dev } = require('wrangler');

const bundle = buildSync({ entryPoints: ['src/rate-limit.js'], bundle: true, platform: 'node',
  format: 'cjs', write: false }).outputFiles[0].text;
const { enforceRateLimit } = Function('module', 'require', bundle + '\nreturn module.exports')({}, require);
const edgeRequest = headers => new Request('https://sitenote.example/', { headers });

async function assertLimited(response, origin) {
  assert.equal(response.status, 429);
  assert.equal(response.headers.get('Retry-After'), '60');
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  assert.equal((await response.json()).code, 'RATE_LIMITED');
  if (origin) {
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
    assert.match(response.headers.get('Access-Control-Expose-Headers') || '', /\bRetry-After\b/i);
  }
}

test('edge limiting isolates policy and source keys, and ignores forwarded headers', async () => {
  const counters = new Map();
  let now = 0;
  const names = {
    create: 'ROOM_CREATE_LIMITER', createAccount: 'ACCOUNT_ROOM_CREATE_LIMITER',
    write: 'PUBLIC_WRITE_LIMITER', probe: 'AUTH_PROBE_LIMITER',
    capture: 'CLOUD_CAPTURE_LIMITER', proxy: 'PREVIEW_PROXY_LIMITER'
  };
  const env = Object.fromEntries(Object.values(names).map(name => [name, { async limit({ key }) {
    const index = name + '/' + key;
    const success = (counters.get(index) ?? 0) <= now;
    if (success) counters.set(index, now + 60_000);
    return { success };
  } }]));
  const byIp = (ip, extra) => edgeRequest({ 'CF-Connecting-IP': ip, ...extra });
  const ip = byIp('192.0.2.1');
  for (const policy of Object.keys(names)) assert.equal(await enforceRateLimit(ip, env, policy), null);
  for (const policy of Object.keys(names)) {
    await assertLimited(await enforceRateLimit(byIp('192.0.2.1', { 'X-Forwarded-For': '192.0.2.2' }), env, policy));
  }
  assert.equal(await enforceRateLimit(byIp('192.0.2.2'), env, 'create'), null);
  assert.equal(await enforceRateLimit(edgeRequest({ 'X-Forwarded-For': '192.0.2.1' }), env, 'create'), null);
  assert.equal(await enforceRateLimit(byIp('192.0.2.1, 192.0.2.2'), env, 'create'), null);
  assert.equal(await enforceRateLimit(byIp('2001:DB8:0:0:0:0:0:1'), env, 'create'), null);
  await assertLimited(await enforceRateLimit(byIp('2001:db8::1'), env, 'create'));
  assert.equal(await enforceRateLimit(ip, env, 'capture', { key: 'verified-account' }), null);
  await assertLimited(await enforceRateLimit(byIp('192.0.2.2'), env, 'capture', { key: 'verified-account' }));
  now = 59_999;
  await assertLimited(await enforceRateLimit(ip, env, 'create'));
  now = 60_000;
  assert.equal(await enforceRateLimit(ip, env, 'create'), null);
  assert.equal((await enforceRateLimit(ip, {}, 'create')).status, 503);
  for (const binding of [{}, { limit() { throw Error('private'); } },
    { async limit() { throw Error('private'); } },
    ...[null, undefined, {}, { success: 'false' }, { success: 1 }].map(result => ({ limit: () => result }))]) {
    const response = await enforceRateLimit(ip, { ROOM_CREATE_LIMITER: binding }, 'create',
      { headers: { 'Access-Control-Allow-Origin': 'null' } });
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'null');
    assert.equal(response.headers.has('Retry-After'), false);
    assert.doesNotMatch(await response.text(), /private/);
  }
});

test('real Worker rate bindings return scoped 429 before routing and preserve normal traffic and CORS', { timeout: 30000 }, async t => {
  const temp = await mkdtemp(join(tmpdir(), 'sitenote-rate-limits-'));
  let worker;
  t.after(async () => {
    await worker?.stop();
    await rm(temp, { recursive: true, force: true });
  });
  const config = JSON.parse(readFileSync('wrangler.jsonc', 'utf8'));
  config.main = resolve(config.main);
  config.assets.directory = resolve(config.assets.directory);
  config.build.cwd = process.cwd();
  for (const entry of config.ratelimits) entry.simple.limit = 2;
  const configPath = join(temp, 'wrangler.json');
  await writeFile(configPath, JSON.stringify(config));
  worker = await unstable_dev('src/worker.js', {
    config: configPath, local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: { DISABLE_AUTH: 'true' }, experimental: { disableExperimentalWarning: true, watch: false }
  });
  const base = 'http://' + worker.address + ':' + worker.port;
  const request = (path, { ip = '192.0.2.10', origin, body, method } = {}) => fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'), headers: { 'CF-Connecting-IP': ip,
      ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  const status = async (promise, expected) => {
    const response = await promise;
    assert.equal(response.status, expected, await response.text());
  };
  const create = ip => request('/api/sessions', { ip, body: { name: 'Rate limit fixture', url: 'https://example.com/' } });
  const room = await create();
  assert.equal(room.status, 200);
  const session = await room.json();
  await status(create(), 200);
  await assertLimited(await create());
  await status(create('192.0.2.11'), 200);

  const getView = () => request('/api/session/' + session.guest);
  await status(getView(), 200);
  await status(getView(), 200);
  await assertLimited(await getView());
  await status(request('/api/auth/config'), 200);
  await status(request('/api/session/' + session.guest, { ip: '192.0.2.11' }), 200);

  const widget = '/api/widget/' + 'a'.repeat(32) + '/notes';
  const staging = 'https://staging.example.org';
  const widgetPost = () => request(widget, { origin: staging, body: {} });
  await status(widgetPost(), 403);
  await status(widgetPost(), 403);
  await assertLimited(await widgetPost(), staging);
  await status(request(widget, { origin: staging, method: 'OPTIONS' }), 204);

  // Invalid local preview credentials never contact a bridge or upstream site.
  const proxy = () => request('/preview/not-a-link/image.png', { origin: 'null' });
  await status(proxy(), 404);
  await status(proxy(), 404);
  await assertLimited(await proxy(), 'null');
  await assertLimited(await request('/preview/not-a-link/image.png', { method: 'OPTIONS' }));

  // An unauthenticated capture stays entirely local. No renderer is configured.
  const capture = () => request('/api/capture', { body: { url: 'https://example.com/' } });
  await status(capture(), 401);
  await status(capture(), 401);
  await assertLimited(await capture());
});
