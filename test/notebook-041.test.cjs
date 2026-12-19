const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { resolve } = require('node:path');

test('normalization and matching distinguish modes, ports and source migration', async () => {
  const { normalizeProjectSlug, normalizeSource, matchNotebook } = await import('../public/notebook-normalize.mjs');
  for (const name of ['Studio Website', 'studio-website', '  Studio   website ', 'ＳＴＵＤＩＯ_website']) {
    assert.equal(normalizeProjectSlug(name), 'studio-website');
  }
  for (const url of ['https://example.com/', 'https://EXAMPLE.com:443', 'example.com?utm_source=slack']) {
    assert.equal(normalizeSource('live_url', url).normalized_source, 'https://example.com/');
  }
  assert.equal(normalizeSource('live_url', 'example.com/pricing/?b=2&a=1&fbclid=3#/plan').normalized_source,
    'https://example.com/pricing?a=1&b=2#/plan');
  assert.deepEqual(normalizeSource('localhost', 'http://127.0.0.1:3000/'), normalizeSource('localhost', 'localhost:3000'));
  assert.notEqual(normalizeSource('localhost', '3000').normalized_source, normalizeSource('localhost', '5173').normalized_source);
  assert.equal(normalizeSource('file_folder', ' Dist\\Assets/ ').normalized_source, 'dist/assets');
  const existing = { notebook_id: '1', mode: 'client_review', project_slug: 'studio-website', ...normalizeSource('live_url', 'example.com') };
  assert.equal(matchNotebook([existing], { ...existing, mode: 'flight_deck' }).opposite, existing);
  assert.equal(matchNotebook([existing], { ...existing, ...normalizeSource('live_url', 'example.com/pricing') }).update, true);
  const moved = { ...existing, ...normalizeSource('localhost', '3210') };
  assert.equal(matchNotebook([existing], moved).conflict, existing);
  assert.equal(matchNotebook([existing], { ...moved, update_source: true }).match, existing);
});

test('CSS-normalized ZNCC finds shifted texture, rejects blank patches and flags viewpoint mismatches', async () => {
  const { extractPatch, cssFrame, matchPatch, viewportMismatch } = await import('../public/visual-patch.mjs');
  const width = 110, height = 90;
  function fixture(x, y, dpr) {
    const data = new Uint8Array(width * height * dpr * dpr * 4);
    for (let row = 0; row < height * dpr; row++) {
      for (let col = 0; col < width * dpr; col++) {
        const dx = Math.floor(col / dpr) - x, dy = Math.floor(row / dpr) - y;
        const lum = Math.abs(dx) < 11 && Math.abs(dy) < 10 ? 150 + Math.round(65 * Math.cos(dx / 3) * Math.sin(dy / 3)) : 18;
        data.fill(lum, (row * width * dpr + col) * 4, (row * width * dpr + col) * 4 + 3);
      }
    }
    return { data, width: width * dpr, height: height * dpr };
  }
  // Supply a nearest-neighbor canvas for this lossless, repeated-pixel DPR fixture.
  global.document = { createElement: () => {
    let image;
    const canvas = { getContext: () => ({
      drawImage: frame => { image = frame; },
      getImageData: () => {
        const dpr = image.width / canvas.width;
        const data = new Uint8Array(canvas.width * canvas.height * 4);
        for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
          const index = (y * dpr * image.width + x * dpr) * 4;
          data.set(image.data.subarray(index, index + 4), (y * canvas.width + x) * 4);
        }
        return { data };
      }
    }) };
    return canvas;
  } };
  try {
    const before = cssFrame(fixture(35, 40, 2), width, height);
    const after = cssFrame(fixture(61, 33, 1), width, height);
    const patch = extractPatch(before, 35, 40);
    const match = matchPatch(after, patch, 35, 40);
    assert.deepEqual([match.x, match.y, match.match_state], [61, 33, 'visual_matched']);
    assert.ok(match.confidence > .99);
    const empty = { width, height, data: new Uint8Array(width * height) };
    assert.equal(matchPatch(after, extractPatch(empty, 35, 40), 35, 40), undefined);
    assert.equal(matchPatch(empty, patch, 35, 40), undefined);
    assert.equal(viewportMismatch({ width: 390 }, { width: 1440 }), true);
  } finally { delete global.document; }
});

test('managed links expire at the seven-day boundary and can reactivate the same slug', t => {
  const { createStore } = require('../review-model');
  const ttl = 7 * 86400000;
  let now = 1000000;
  t.mock.method(Date, 'now', () => now);
  const store = createStore({ sessions: () => [], write() {} });
  const { owner, guest } = store.create({ name: 'Timed', url: 'https://example.com/', notebook: {}, linkTtl: ttl });
  assert.equal(store.find(guest).guestExpiresAt, now + ttl);
  now += ttl;
  assert.equal(store.find(guest), undefined);
  assert.equal(store.find(owner).guest, guest);
  const extended = store.notebookAccess(store.find(owner), 'extend', ttl, guest);
  assert.equal(extended.guest, guest);
  assert.equal(extended.guestExpiresAt, now + ttl);
  assert.ok(store.find(guest));
});

test('Worker notebooks retain shares, enforce isolation and hydrate deduplicated WebPs through MCP', { timeout: 45000 }, async t => {
  let base = process.env.SITENOTE_TEST_ORIGIN;
  if (!base) {
    const worker = await unstable_dev('src/worker.js', {
      config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
      vars: { DISABLE_AUTH: 'true' },
      experimental: { disableExperimentalWarning: true, watch: false }
    });
    t.after(() => worker.stop());
    base = 'http://' + worker.address + ':' + worker.port;
  }
  const dev = 'sn_dev_' + randomBytes(32).toString('base64url');
  const other = 'sn_dev_' + randomBytes(32).toString('base64url');
  const call = (path, { auth, body, method, headers = {} } = {}) => fetch(base + path, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { ...(auth ? { Authorization: 'Bearer ' + auth } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body && JSON.stringify(body)
  });
  const json = async (pending, status = 200) => {
    const response = await pending;
    const data = await response.json();
    assert.equal(response.status, status, JSON.stringify(data));
    return data;
  };
  const open = (body, operation = randomUUID()) => call('/api/notebooks/open-or-create', { auth: dev, body,
    headers: { 'Idempotency-Key': operation } });
  const input = { project_name: 'Studio Website', mode: 'client_review', preview_source: 'live_url', raw_source: 'example.com' };
  const operation = randomUUID();
  const [a, b] = await Promise.all([open(input, operation), open(input, operation)].map(response => json(response)));
  assert.equal(a.notebook_id, b.notebook_id);
  assert.equal(a.guest, b.guest);
  const notebook = '/api/notebooks/' + a.notebook_id;
  const share = notebook + '/share-link';
  const original = await json(call(share, { auth: dev }));
  assert.equal(original.share_slug, a.guest);
  assert.ok(original.expires_at - Date.now() > 7 * 86400000 - 30000);
  const resumed = await json(open({ ...input, project_name: 'studio-website', raw_source: 'https://EXAMPLE.com:443?utm_source=slack' }));
  assert.equal(resumed.owner, a.owner);
  assert.equal(resumed.guest, a.guest);
  assert.deepEqual(await json(call(share, { auth: dev })), original);
  assert.equal((await json(open({ ...input, raw_source: '127.0.0.1:3210', preview_source: 'localhost' }), 409)).code, 'SOURCE_CONFLICT');
  const independent = await json(open({ ...input, mode: 'flight_deck' }));
  assert.notEqual(a.notebook_id, independent.notebook_id);
  assert.equal(independent.guest, null);
  await json(call('/api/notebooks', { auth: a.guest }), 401);
  await json(call(share, { auth: other }), 404);

  const viewport = { width: 32, height: 32 };
  const note = (await json(call('/api/session/' + a.guest + '/notes', { body: {
    operationId: randomUUID(), text: 'Needs spacing', viewport, strokes: [], pin: { point: [25, 75], route: '/', viewport: { ...viewport, dpr: 2 } }
  }, headers: { 'X-Review-Session': randomUUID() } }))).note;
  const image = Buffer.from('UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==', 'base64');
  const sha = createHash('sha256').update(image).digest('hex');
  const context = randomUUID(), crop = randomUUID();
  const assetPath = id => notebook + '/assets/' + id;
  const put = (id, kind, key = a.guest, data = image, hash = sha) => fetch(base + assetPath(id) + '?' +
    new URLSearchParams({ kind, annotation_id: note.id, dpr: '2' }), {
      method: 'PUT', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'image/webp', 'X-Content-SHA256': hash }, body: data
    });
  const before = await json(put(context, 'context'));
  assert.equal(before.stored, true);
  await json(put(crop, 'crop'));
  await json(put(randomUUID(), 'crop', a.guest, Buffer.alloc(100 * 1024 + 1)), 413);
  assert.equal((await call(assetPath(context), { auth: other })).status, 404);
  assert.equal((await call(assetPath('blob/' + sha), { auth: dev, method: 'HEAD' })).status, 200);
  const asset = await call(assetPath(context), { auth: dev });
  assert.equal(asset.headers.get('ETag'), '"' + sha + '"');
  assert.deepEqual(Buffer.from(await asset.arrayBuffer()), image);
  assert.equal((await call(assetPath(context), { auth: a.guest, headers: { 'If-None-Match': '"' + sha + '"' } })).status, 304);
  assert.equal((await json(call('/api/session/' + a.owner))).storageBytes, image.length);

  const client = new Client({ name: 'SiteNote integration', version: '1' });
  const transport = new StdioClientTransport({ command: process.execPath, args: [resolve('sitenote-mcp.cjs')],
    env: { SITENOTE_API_URL: base, SITENOTE_DEV_KEY: dev }, stderr: 'pipe' });
  t.after(() => client.close());
  await client.connect(transport);
  const advertised = (await client.listTools()).tools;
  assert.ok(advertised.every(tool => typeof tool.annotations?.readOnlyHint === 'boolean' &&
    typeof tool.annotations?.destructiveHint === 'boolean'));
  assert.ok(advertised.some(tool => tool.name === 'create_notebook'));
  assert.ok(advertised.some(tool => tool.name === 'claim_note'));
  const tool = async (name, args = {}) => {
    const response = await client.callTool({ name: 'sitenote_' + name, arguments: args });
    assert.equal(response.isError, undefined, JSON.stringify(response));
    return response;
  };
  assert.equal((await tool('list_notebooks')).structuredContent.notebooks.length, 2);
  assert.deepEqual((await tool('get_feedback')).structuredContent.notes, []);
  await json(call('/api/dev/active-notebook', { auth: dev, body: { notebook_id: a.notebook_id } }));
  const found = (await tool('get_feedback')).structuredContent.notes[0];
  assert.equal(found.id, note.id);
  assert.equal(found.before.id, context);
  const sharedPicture = await client.callTool({ name: 'get_annotation_snapshot', arguments: { annotation_id: note.id, type: 'before' } });
  assert.deepEqual(Buffer.from(sharedPicture.content[0].data, 'base64'), image);
  assert.equal(found.crop.id, crop);
  const detail = await client.callTool({ name: 'get_note_context', arguments: { noteId: note.id } });
  assert.equal(detail.structuredContent.crop.id, crop);
  assert.deepEqual(detail.structuredContent.pin.point, [25, 75]);
  const closeup = await client.callTool({ name: 'get_annotation_snapshot', arguments: { annotation_id: note.id, type: 'crop' } });
  assert.deepEqual(Buffer.from(closeup.content[0].data, 'base64'), image);
  const picture = await tool('get_annotation_screenshot', { annotation_id: note.id, kind: 'crop', save_to_temp: true });
  assert.deepEqual(Buffer.from(picture.content[0].data, 'base64'), image);
  assert.match(picture.content[1].text, /\.webp$/);
  await tool('reply_annotation', { annotation_id: note.id, text: 'I will adjust the heading.' });
  const resolveArgs = { annotation_id: note.id, version: found.version, agent_id: 'stdio-agent' };
  const fixed = (await tool('resolve_annotation', resolveArgs)).structuredContent.note;
  assert.equal(fixed.status, 'fixed');
  assert.equal(fixed.version, found.version + 1);
  assert.equal(fixed.history.at(-1).claim.claimedBy, 'stdio-agent');
  assert.equal(fixed.history.at(-1).claim.implicit, true);
  assert.ok((await tool('resolve_annotation', resolveArgs)).structuredContent.replayed);
  const fixedContext = await json(call(notebook + '/feedback/' + note.id, { auth: dev }));
  assert.equal(fixedContext.claimedBy, undefined);

  const fresh = async text => (await json(call(notebook + '/feedback', { auth: dev,
    body: { text, operationId: randomUUID() } }))).note;
  const unqueued = await fresh('Reserve directly from MCP');
  const reserve = (agentId) => client.callTool({ name: 'claim_note', arguments: { noteId: unqueued.id, agentId } });
  const claimed = await reserve('studio-agent');
  assert.equal(claimed.structuredContent.claimedBy, 'studio-agent');
  assert.equal((await reserve('other-agent')).isError, true);
  const resolveTool = (item, agentId, version = item.version) => client.callTool({ name: 'resolve_note',
    arguments: { note_id: item.id, version, agent_id: agentId, summary: 'Adjusted spacing.' } });
  assert.equal((await resolveTool(unqueued, 'other-agent')).isError, true);
  assert.equal((await resolveTool(unqueued, undefined)).isError, true);
  assert.equal((await resolveTool(unqueued, 'studio-agent')).structuredContent.note.status, 'fixed');

  const racing = await fresh('Concurrent fixes');
  const path = notebook + '/feedback/' + racing.id;
  await json(call(path + '/resolve', { auth: other, body: { version: racing.version, fixSummary: 'Not my note',
    operationId: randomUUID(), agentId: 'other-agent' } }), 404);
  assert.equal((await resolveTool(racing, 'first', racing.version + 1)).isError, true);
  assert.equal((await json(call(path, { auth: dev }))).claimedBy, undefined);
  const outcomes = await Promise.all([resolveTool(racing, 'first'), resolveTool(racing, 'second')]);
  assert.equal(outcomes.filter(result => !!result.isError).length, 1);
  const winner = outcomes.find(result => !result.isError).structuredContent.note;
  assert.equal(winner.version, racing.version + 1);
  assert.equal(winner.history.length, 1);
  assert.equal(winner.history[0].claim.implicit, true);
  const after = randomUUID();
  const fix = { status: 'fixed', operationId: randomUUID(), version: fixed.version, viewport,
    snapshot: { id: after, width: 32, height: 32 } };
  const ownerNote = '/api/session/' + a.owner + '/notes/' + note.id;
  await json(call(ownerNote, { body: fix }), 400);
  await json(put(after, 'session_snapshot', a.owner));
  const withEvidence = (await json(call(ownerNote, { body: fix }))).note;
  assert.equal(withEvidence.after.id, after);
  assert.equal((await json(call(ownerNote, { body: fix }))).replayed, true);
  const approved = await json(call('/api/session/' + a.guest + '/notes/' + note.id, { body: {
    status: 'approved', version: withEvidence.version, operationId: randomUUID(), reviewerName: 'Client'
  } }));
  assert.equal(approved.note.status, 'approved');
  assert.deepEqual((await tool('get_share_link')).structuredContent, original);

  const visitor = new WebSocket(base.replace(/^http/, 'ws') + '/live?key=' + a.guest);
  t.after(() => visitor.terminate());
  await once(visitor, 'open');
  const ended = once(visitor, 'close');
  const revoked = new Promise(resolve => visitor.on('message', data => {
    const message = JSON.parse(data);
    if (message.type === 'LINK_REVOKED') resolve(message);
  }));
  const extended = await json(call(share, { auth: dev, body: { action: 'extend' } }));
  assert.equal(extended.share_slug, original.share_slug);
  assert.equal(extended.expires_at, original.expires_at + 7 * 86400000);
  const rotated = await json(call(share, { auth: dev, body: { action: 'regenerate', confirm: true, share_slug: original.share_slug } }));
  assert.notEqual(rotated.share_slug, original.share_slug);
  assert.equal((await revoked).type, 'LINK_REVOKED');
  assert.equal((await ended)[0], 4010);
  assert.equal((await json(call('/api/session/' + a.guest), 410)).code, 'LINK_REVOKED');
  assert.equal((await json(call(assetPath(context), { auth: a.guest }), 410)).code, 'LINK_REVOKED');
  const replacement = await json(call('/api/session/' + rotated.share_slug));
  assert.equal(replacement.notes[0].before.id, context);
  assert.equal(replacement.notes[0].replies.length, 1);
  await json(call(notebook + '/archive', { auth: dev, body: { archived: true } }));
  await json(call(notebook, { auth: dev, method: 'DELETE' }));
  await json(call('/api/session/' + a.owner), 404);

  const legacy = await json(call('/api/sessions', { body: { name: 'Legacy review', url: 'https://example.net/' } }));
  const legacyImage = randomUUID();
  await json(call('/api/session/' + legacy.guest + '/notes', { body: { operationId: randomUUID(), text: 'Legacy feedback',
    viewport, strokes: [], snapshot: { id: legacyImage, width: 32, height: 32, data: image.toString('base64') } } }));
  const migrated = await json(call('/api/notebooks/import', { auth: dev, body: { owner: legacy.owner } }));
  assert.equal(migrated.notebook_id, legacy.owner.slice(0, 32));
  const legacyView = await json(call('/api/session/' + legacy.guest));
  assert.equal(legacyView.notes[0].text, 'Legacy feedback');
  assert.equal(legacyView.notes[0].before.id, legacyImage);
  const imported = await call('/api/notebooks/' + migrated.notebook_id + '/assets/' + legacyImage, { auth: dev });
  assert.deepEqual(Buffer.from(await imported.arrayBuffer()), image);
});
