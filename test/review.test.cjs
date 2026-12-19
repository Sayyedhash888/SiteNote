const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs');
const { WebSocket } = require('ws');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');
const { InMemoryTransport } = require('@modelcontextprotocol/sdk/inMemory.js');
const { createReviewMcp } = require('../review-mcp');
const yauzl = require('yauzl');
const { setTimeout: delay } = require('node:timers/promises');
const { DatabaseSync } = require('node:sqlite');

const before = { id: randomUUID(), width: 64, height: 32 };
const after = { id: randomUUID(), width: 32, height: 32 };
const legacyWebp = 'UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==';
const viewport = { width: 800, height: 400 };
const stroke = { size: 0.5, points: [[0, 25.5], [100, 99.6]] };
const computed_styles = Object.fromEntries(['display', 'position', 'width', 'height', 'margin', 'padding', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor', 'flexDirection', 'gap', 'zIndex', 'overflow'].map(key => [key, 'test']));
const dom_context = { selector: '#hero > button', tag: 'button', text: 'Buy', attributes: { id: 'buy', class: ['primary'], 'data-action': 'buy', 'aria-label': 'Buy' }, bounding_box: { x: 1, y: 2, width: 200, height: 100 }, viewport, computed_styles, outer_html_snippet: '<div><button>Buy</button></div>' };
const request = fields => ({ operationId: randomUUID(),
  ...(fields.status === 'approved' ? { reviewerName: 'Casey' } : {}), ...fields });

async function notebook(t, initial, legacySnapshots, env = {}) {
  const probe = http.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'scope-review-test-'));
  const file = path.join(dir, 'notes.json');
  if (initial) fs.writeFileSync(file, JSON.stringify(initial));
  if (legacySnapshots) {
    fs.mkdirSync(file + '.snapshots');
    for (const [id, bytes] of Object.entries(legacySnapshots)) {
      fs.writeFileSync(path.join(file + '.snapshots', id + '.webp'), Buffer.from(bytes, 'base64'));
    }
  }
  let child, stopped;
  async function stop() {
    if (child && child.exitCode === null) child.kill();
    if (stopped) await stopped;
    child = null;
  }
  async function start() {
    child = spawn(process.execPath, ['server.js'], { env: { ...process.env, ...env, PORT: String(port), DATA_FILE: file }, stdio: ['ignore', 'pipe', 'pipe'] });
    stopped = once(child, 'exit');
    await Promise.race([once(child.stdout, 'data'), stopped.then(() => { throw Error('Server failed to start'); })]);
  }
  t.after(async () => {
    await stop();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await start();
  const base = 'http://127.0.0.1:' + port;
  const post = (route, payload) => fetch(base + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
  const get = route => fetch(base + route);
  const remove = (route, version) => fetch(base + route, { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ version }) });
  const ws = (key, route = '/live') => new WebSocket('ws://127.0.0.1:' + port + route + '?key=' + key);
  return { base, post, get, remove, ws, file, restart: async () => { await stop(); await start(); } };
}

async function json(response, status = 200) {
  assert.equal(response.status, status, response.status === status ? '' : await response.text());
  return response.json();
}

test('local canvases commit with notes, survive restart and isolate identical IDs across rooms', async t => {
  const { get, post, restart } = await notebook(t);
  const create = name => post('/api/sessions', { name, port: 3210 }).then(json);
  const first = await create('First room');
  const second = await create('Second room');
  const room = key => '/api/session/' + key;
  const canvas = (key, path = '/pricing') => get(room(key) + '/canvas?route=' + path).then(json);
  const operationId = randomUUID();
  const shape = { id: randomUUID(), type: 'geo', geo_kind: 'rect', x: 20, y: 25, w: 30, h: 15,
    rotation: 0, seed: 1, z_index: 0, props: {}, anchor: { ...viewport, scrollX: 0, scrollY: 0 } };
  const commit = { operationId, commit_id: operationId, route_path: '/pricing',
    canvas_ops: [{ id: shape.id, version: 0, type: 'shape:upsert', shape }],
    viewport, strokes: [], text: 'Review the heading' };
  const save = (key, body, status = 200) => post(room(key) + '/notes', body).then(response => json(response, status));
  const earlier = await save(first.owner, request({ text: 'Earlier note', viewport, strokes: [] }));

  await save(first.guest, { ...commit, text: '' }, 400);
  assert.deepEqual((await canvas(first.owner)).shapes, []);
  const results = await Promise.all([save(first.guest, commit), save(first.guest, commit)]);
  assert.deepEqual(results.map(result => result.replayed).sort(), [false, true]);
  assert.equal(results[0].note.id, results[1].note.id);
  assert.deepEqual((await canvas(first.owner, '/')).shapes, []);
  assert.deepEqual((await canvas(second.guest)).shapes, []);
  const isolated = { ...commit, canvas_ops: [{ ...commit.canvas_ops[0], shape: { ...shape, x: 60 } }] };
  await save(second.guest, isolated);

  await restart();
  const stored = await get(room(first.owner)).then(json);
  assert.equal(stored.canvasEnabled, true);
  assert.deepEqual(new Set(stored.notes.map(note => note.id)), new Set([earlier.note.id, results[0].note.id]));
  const sketchPath = '/notes/' + results[0].note.id + '/sketch';
  assert.equal(results[0].note.hasCanvasSketch, true);
  assert.equal((await get(room(second.owner) + sketchPath)).status, 404);
  for (const key of [first.owner, first.guest]) {
    const { shapes } = await get(room(key) + sketchPath).then(json);
    assert.deepEqual(shapes.map(shape => [shape.id, shape.x]), [[shape.id, 20]]);
  }
  for (const [key, x] of [[first.guest, 20], [second.owner, 60]]) {
    const [saved] = (await canvas(key)).shapes;
    assert.equal(saved.id, shape.id);
    assert.equal(saved.x, x);
    assert.equal(saved.version, 1);
  }
  assert.equal((await save(first.guest, commit)).replayed, true);
});

test('developer context recovers only matching historical mark bounds and validates new pins', async t => {
  const { base, post } = await notebook(t);
  const { owner } = await post('/api/sessions', { name: 'Pin geometry', port: 3210 }).then(json);
  const path = '/api/session/' + owner + '/notes';
  const shape = { id: randomUUID(), type: 'geo', geo_kind: 'rect', x: 20, y: 25, w: 30, h: 15,
    rotation: 0, seed: 1, z_index: 0, props: {}, anchor: { ...viewport, scrollX: 0, scrollY: 0 } };
  const pin = { point: [20,25], route: '/', viewport };
  const operationId = randomUUID();
  const { note } = await post(path, { operationId, commit_id: operationId, route_path: '/', viewport, strokes: [],
    text: 'Old box', pin, canvas_ops: [{ id: shape.id, type: 'shape:upsert', shape, version: 0 }] }).then(json);
  const context = () => fetch(base + '/api/dev/notes/' + note.id, { headers: { Authorization: 'Bearer ' + owner } }).then(json);
  const historical = (await context()).pin;
  assert.equal(historical.bounds_source, 'matching_revision');
  assert.deepEqual(historical.marks[0].point, [35, 32.5]);
  const next = randomUUID();
  await post(path, { operationId: next, commit_id: next, route_path: '/', viewport, strokes: [], text: 'Changed',
    canvas_ops: [{ id: shape.id, type: 'shape:patch', shape: { ...shape, y: 45 }, version: 1 }] }).then(json);
  assert.equal((await context()).pin.marks, undefined);
  const invalid = await post(path, request({ text: 'Bad box', viewport, strokes: [],
    pin: { ...pin, marks: [{ ...historical.marks[0], to: [101, 20] }] } }));
  assert.equal(invalid.status, 400);
});

test('arrow evidence uses the rendered tip, including reverse direction and page scroll', async () => {
  const { markGeometry } = await import('../public/canvas-engine.mjs');
  const shape = { id: 'arrow', type: 'arrow', x: 10, y: 30, w: 50, h: 25, rotation: 0,
    props: { start: [1, 0], end: [0, 1], style: { endCap: 'arrow' } } };
  const mark = markGeometry(shape, { ...viewport, scrollY: 40 });
  assert.deepEqual(mark.from, [10, 20]);
  assert.deepEqual(mark.to, [60, 45]);
  assert.deepEqual(mark.start, [60, 20]);
  assert.deepEqual(mark.end, [10, 45]);
  assert.deepEqual(mark.point, mark.end);
});

test('detaching an arrow preserves the drawing revision linked to its review note', async t => {
  const { get, post, restart } = await notebook(t);
  const { owner, guest } = await post('/api/sessions', { name: 'Bound review arrow', port: 3210 }).then(json);
  const room = '/api/session/';
  const canvas = () => get(room + owner + '/canvas?route=/').then(json);
  const target = { id: randomUUID(), type: 'geo', geo_kind: 'rect', x: 20, y: 25, w: 30, h: 15,
    rotation: 0, seed: 1, z_index: 0, props: {}, anchor: { ...viewport, scrollX: 0, scrollY: 0 } };
  const arrow = { ...target, id: randomUUID(), type: 'arrow', seed: 2, z_index: 1,
    props: { endBinding: { kind: 'shape', id: target.id, x: .5, y: .5 } } };
  const share = (operation, text) => {
    const operationId = randomUUID();
    return post(room + guest + '/notes', { operationId, commit_id: operationId, route_path: '/', canvas_ops: [operation],
      viewport, strokes: [], text }).then(json);
  };
  const add = shape => share({ id: shape.id, version: 0, type: 'shape:upsert', shape }, 'Add drawing');
  await add(target);
  const { note } = await add(arrow);
  assert.deepEqual(note.canvasMarks, [{ id: arrow.id, version: 1 }]);

  await share({ id: target.id, version: 1, type: 'shape:delete' }, 'Erase target');
  await restart();
  const [detached] = (await canvas()).shapes;
  assert.equal(detached.id, arrow.id);
  assert.equal(detached.props.endBinding, undefined);
  assert.equal(detached.version, 2);
  assert.equal(detached.review_version, note.canvasMarks[0].version);

  // A deliberate edit produces a new reviewed drawing revision; the old note must not hide it.
  const { note: updated } = await share({ id: arrow.id, version: detached.version,
    type: 'shape:patch', shape: { ...detached, x: 40, props: { ...detached.props, review_version: 1 } } }, 'Move arrow');
  const [moved] = (await canvas()).shapes;
  assert.deepEqual(updated.canvasMarks, [{ id: arrow.id, version: 3 }]);
  assert.equal(moved.review_version, 3);
  assert.notEqual(moved.review_version, detached.review_version);
});

test('concurrent AI retries share the in-flight OpenCode handoff', { timeout: 10000 }, async t => {
  let handoffs = 0;
  const opencode = http.createServer((req, res) => {
    handoffs++;
    req.resume();
    delay(400).then(() => res.writeHead(204).end());
  }).listen(0, '127.0.0.1');
  t.after(() => opencode.close());
  await once(opencode, 'listening');
  const env = {};
  const { post, restart } = await notebook(t, undefined, undefined, env);
  const { owner } = await json(await post('/api/sessions', { name: 'Concurrent handoff', port: 3210 }));
  const route = `/api/session/${owner}/notes`;
  const { note } = await json(await post(route, request({ text: 'Check the hero', viewport, strokes: [] })));
  Object.assign(env, { SITENOTE_OPENCODE_OWNER: owner, SITENOTE_OPENCODE_PORT: String(opencode.address().port), SITENOTE_OPENCODE_SESSION: 'ses_test' });
  await restart();
  const input = request({});
  const path = `${route}/${note.id}/ai`;
  const started = once(opencode, 'request');
  const initial = post(path, input).then(json);
  await started;
  const [first, retry] = await Promise.all([initial, post(path, input).then(json)]);
  assert.equal(first.delivery, 'accepted');
  assert.equal(retry.delivery, first.delivery);
  assert.deepEqual(retry.note, first.note);
  assert.equal(first.replayed, false);
  assert.equal(retry.replayed, true);
  assert.equal(handoffs, 1);
});

test('AI inbox skips notes deleted after listing', async t => {
  const existing = { id: 'existing', status: 'open', aiRequestedAt: '2026-01-01T00:00:00.000Z' };
  const deleted = { ...existing, id: 'deleted', aiRequestedAt: '2026-01-01T00:00:01.000Z' };
  const server = createReviewMcp({ review: () => ({ notes: [existing, deleted] }), note: id => {
    if (id === deleted.id) throw Object.assign(new Error('This review item could not be found.'), { status: 404 });
    return existing;
  } });
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  t.after(() => Promise.all([client.close(), server.close()]));
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const result = await client.callTool({ name: 'get_ai_inbox', arguments: {} });
  assert.equal(!!result.isError, false);
  assert.deepEqual(result.structuredContent.notes.map(item => item.id), [existing.id]);
});

test('OpenCode acceptance survives retries and restart, and only the owner can delete the note and its evidence metadata', async t => {
  let handoffs = 0;
  const opencode = http.createServer((req, res) => {
    if (req.method !== 'POST' || req.url !== '/session/ses_checkpoint/prompt_async') return res.writeHead(404).end();
    handoffs++;
    req.resume();
    res.writeHead(204).end();
  }).listen(0, '127.0.0.1');
  t.after(() => opencode.close());
  await once(opencode, 'listening');
  const env = {};
  const { post, get, remove, restart, file } = await notebook(t, undefined, undefined, env);
  const { owner, guest } = await json(await post('/api/sessions', { name: 'Checkpoint', port: 3210 }));
  Object.assign(env, { SITENOTE_OPENCODE_OWNER: owner, SITENOTE_OPENCODE_PORT: String(opencode.address().port), SITENOTE_OPENCODE_SESSION: 'ses_checkpoint' });
  await restart();
  const route = '/api/session/' + owner;
  const draft = request({ text: 'Check the hero', viewport, strokes: [stroke], snapshot: before, sendToAi: true });
  const { note, delivery } = await json(await post(route + '/notes', draft));
  assert.equal(delivery, 'accepted');
  assert.ok(note.aiAcceptedAt);
  await restart();
  const retry = await json(await post(route + '/notes', draft));
  assert.equal(retry.delivery, 'accepted');
  assert.equal(retry.note.aiAcceptedAt, note.aiAcceptedAt);
  assert.equal(handoffs, 1);

  const itemPath = '/notes/' + note.id;
  await json(await remove('/api/session/' + guest + itemPath, note.version), 403);
  await json(await remove(route + itemPath, note.version + 1), 409);
  assert.equal((await get(route + '/snapshots/' + note.before.id)).status, 404);
  await json(await remove(route + itemPath, note.version));
  await json(await remove(route + itemPath, note.version));
  assert.deepEqual((await json(await get(route))).notes, []);
  assert.equal((await get(route + '/snapshots/' + note.before.id)).status, 404);
  const db = new DatabaseSync(file + '.sqlite', { readOnly: true });
  try { assert.equal(db.prepare('SELECT count(*) AS count FROM sqlite_schema WHERE name = ?').get('snapshots').count, 0); }
  finally { db.close(); }
});

test('Node routes notebook-prefixed widget and preview traffic', { timeout: 10000 }, async t => {
  const { base, get, post } = await notebook(t);
  const { owner } = await json(await post('/api/sessions', { name: 'Prefixed preview', port: 3210 }));
  const { previewId, siteNoteVersion } = await json(await get('/api/session/' + owner));
  assert.equal(siteNoteVersion, require('../package.json').version);
  const prefix = '/__sitenote_notebook';
  const preview = `/preview/${previewId}`;
  const snapshot = url => fetch(base + url + '/__sitenote/dom-snapshot.js', { headers: { Origin: 'null' } });
  await t.test('serves standalone auth and notebook discovery with either route prefix', async () => {
    for (const mount of ['', prefix, '/__scopeshield_notebook']) {
      assert.deepEqual(await json(await get(mount + '/api/auth/config')), { mode: 'local' });
      assert.deepEqual(await json(await get(mount + '/api/notebooks')), { notebooks: [], storage: 'browser' });
    }
  });
  await t.test('serves the widget bundle and its cross-origin preflight', async () => {
    const widget = await get(prefix + '/sitenote-widget.js');
    assert.equal(widget.status, 200);
    assert.equal(await widget.text(), await (await get('/sitenote-widget.js')).text());
    const staging = await json(await post('/api/sessions', { name: 'Staging', url: 'https://example.com/' }));
    const { widgetId, url, previewUrl } = await json(await get('/api/session/' + staging.owner));
    assert.equal(url, 'https://example.com/');
    assert.equal(previewUrl, undefined);
    const formerProxyId = createHash('sha256').update('live-preview:' + staging.owner).digest('hex').slice(0, 24);
    assert.equal((await get('/preview/' + formerProxyId + '/')).status, 404);
    const preflight = await fetch(`${base}${prefix}/api/widget/${widgetId}/notes`, {
      method: 'OPTIONS', headers: { Origin: 'https://example.com', 'Access-Control-Request-Method': 'POST' }
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), 'https://example.com');
  });
  await t.test('requires an online bridge for the snapshot helper', async () => {
    assert.equal((await snapshot(preview)).status, 503);
  });
  await t.test('upgrades a prefixed relay and forwards the canonical preview path', async () => {
    assert.equal((await get(prefix + preview + '/')).status, 503);
    const bridge = new WebSocket(base.replace(/^http/, 'ws') + prefix + '/relay/' + previewId, {
      headers: { Authorization: 'Bearer ' + owner }
    });
    t.after(() => bridge.terminate());
    assert.equal(JSON.parse((await once(bridge, 'message'))[0]).type, 'ready');
    bridge.on('message', data => {
      const { id, path } = JSON.parse(data);
      bridge.send(JSON.stringify({ id, status: 200, body: Buffer.from(path).toString('base64') }));
    });
    const response = await get(prefix + preview + '/asset?version=1');
    assert.equal(response.status, 200);
    assert.equal(await response.text(), '/asset?version=1');
    assert.equal((await snapshot(prefix + preview)).status, 200);
  });
});

async function readySocket(t, ws, key) {
  const socket = ws(key, '/__sitenote_notebook/live');
  t.after(() => socket.terminate());
  assert.deepEqual(JSON.parse((await once(socket, 'message'))[0]), { type: 'ready' });
  return socket;
}

async function disconnect(socket) {
  const closed = once(socket, 'close');
  socket.close();
  await closed;
}

function unzip(bytes) {
  return new Promise((resolve, reject) => {
    yauzl.fromBuffer(bytes, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      const entries = new Map();
      zip.on('error', reject);
      zip.on('end', () => resolve(entries));
      zip.on('entry', entry => {
        if (entry.fileName.endsWith('/')) { entries.set(entry.fileName, null); return zip.readEntry(); }
        zip.openReadStream(entry, async (error, stream) => {
          if (error) return reject(error);
          try {
            const chunks = [];
            for await (const chunk of stream) chunks.push(chunk);
            entries.set(entry.fileName, Buffer.concat(chunks));
            zip.readEntry();
          } catch (error) { reject(error); }
        });
      });
      zip.readEntry();
    });
  });
}

test('Slate keeps notes private and lets the owner verify agent fixes', async t => {
  const { base, post, get, restart } = await notebook(t);
  const creation = request({ name: 'Slate', mode: 'solo', port: 3210 });
  const { owner, guest } = await json(await post('/api/sessions', creation));
  assert.equal(guest, null);
  const route = '/api/session/' + owner;
  await json(await post('/api/sessions', { ...creation, mode: 'client' }), 409);
  await json(await post(route + '/client-access', { action: 'invite', guest }), 403);
  const { note } = await json(await post(route + '/notes', request({ text: 'Move the button', strokes: [], viewport, snapshot: before })));
  const headers = { Authorization: 'Bearer ' + owner, 'Content-Type': 'application/json' };
  const dev = base + '/api/dev';
  const overview = await json(await fetch(dev + '/review', { headers }));
  assert.equal(overview.notebookMode, 'solo');
  assert.equal(overview.notes[0].id, note.id);
  const item = route + '/notes/' + note.id;
  const fix = version => fetch(dev + '/notes/' + note.id + '/fix', {
    method: 'POST', headers, body: JSON.stringify(request({ version, fixSummary: 'Moved the button' }))
  });
  await json(await fix(1));
  await json(await post(item, request({ status: 'approved', version: 2 })), 409);
  await json(await post(item, request({ status: 'open', version: 2, feedback: 'Still too low' })));
  await json(await fix(3));
  await json(await post(item, request({ status: 'fixed', version: 4, viewport, snapshot: before })));
  const approval = request({ status: 'approved', version: 5 });
  const stale = request({ status: 'open', version: 5, feedback: 'Try again' });
  const decisions = await Promise.all([post(item, approval), post(item, stale)]);
  assert.deepEqual(decisions.map(response => response.status).sort(), [200, 409]);
  const winner = decisions[0].ok ? approval : stale;
  assert.equal((await json(await post(item, winner))).replayed, true);
  await restart();
  const saved = await json(await get(route));
  assert.equal(saved.mode, 'solo');
  assert.equal(saved.guest, null);
  assert.equal(saved.notes[0].status, winner.status);
});

test('widget notes require the guest secret and staging origin, and approvals record a name', async t => {
  const { base, post, get, restart } = await notebook(t);
  const { owner, guest } = await json(await post('/api/sessions', { name: 'Staging', url: 'https://example.com/preview' }));
  const ownerApi = '/api/session/' + owner;
  const { widgetId } = await json(await get(ownerApi));
  const script = await (await get('/sitenote-widget.js')).text();
  assert.ok(script.includes('SiteNote feedback') && !script.includes(guest));
  const widget = base + '/api/widget/' + widgetId + '/notes';
  const input = request({ text: 'Move the staging button', viewport, strokes: [stroke],
    anchor: { page: '/preview', path: [1, 2], tag: 'button', elementId: 'save', dom_context } });
  const send = (key, origin) => fetch(widget, { method: 'POST', body: JSON.stringify(input),
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key, Origin: origin } });
  await json(await send(guest, 'https://other.example.com'), 403);
  await json(await send(owner, 'https://example.com'), 403);
  const { note } = await json(await send(guest, 'https://example.com'));
  assert.deepEqual(note.anchor, input.anchor);
  assert.equal(note.before, undefined);
  assert.equal((await json(await send(guest, 'https://example.com'))).replayed, true);
  const suffix = '/notes/' + note.id;
  await json(await post(ownerApi + suffix, request({ version: 1, status: 'fixed', snapshot: after, viewport })));
  const approval = request({ version: 2, status: 'approved', reviewerName: '  Morgan Lee  ' });
  await json(await post('/api/session/' + guest + suffix, { ...approval, reviewerName: '' }), 400);
  await json(await post('/api/session/' + guest + suffix, approval));
  const next = await json(await post(ownerApi + '/client-access', { action: 'invite', guest, expiresInDays: 1 }));
  assert.notEqual(next.guest, guest);
  assert.ok(next.guestExpiresAt > Date.now());
  await json(await send(guest, 'https://example.com'), 403);
  await restart();
  const view = await json(await get(ownerApi));
  assert.equal(view.guestExpiresAt, next.guestExpiresAt);
  assert.equal(view.notes[0].history.at(-1).reviewerName, 'Morgan Lee');
  assert.deepEqual(view.notes[0].anchor.dom_context, dom_context);
});

test('an expired local invitation leaves only the developer with preview access', async t => {
  const owner = 'expired-owner-credential';
  const guest = 'expired-guest-credential';
  const { get, post } = await notebook(t, { [owner]: { owner, guest, guestExpiresAt: Date.now() - 1,
    previewId: 'existing-bridge-id', guestPreviewId: 'expired-preview-credential', name: 'Expired', local: true, notes: [] } });
  assert.equal((await get('/api/session/' + guest)).status, 404);
  assert.equal((await get('/preview/expired-preview-credential/')).status, 404);
  assert.equal((await get('/preview/existing-bridge-id/')).status, 503);
  assert.equal((await get('/api/session/' + owner)).status, 200);
  const result = await json(await post('/api/session/' + owner + '/client-access', { action: 'invite', guest }));
  assert.notEqual(result.guest, guest);
});

test('SQLite imports legacy note metadata and preserves review links without serving images', async t => {
  const owner = 'existing-owner-credential';
  const guest = 'existing-guest-credential';
  const imageId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const { get, file, restart } = await notebook(t, { [owner]: { owner, guest, local: false,
    url: 'https://example.com/', name: 'Migrated', notes: [{ id: 'existing-note', text: 'Keep this', author: 'guest',
      status: 'open', version: 1, strokes: [], viewport, history: [],
      before: { id: imageId, width: 64, height: 32, size: Buffer.from(legacyWebp, 'base64').length, viewport } }] }
  }, { [imageId]: legacyWebp });
  const route = '/api/session/' + guest;
  assert.equal((await json(await get(route))).notes[0].before.id, imageId);
  await restart();
  assert.equal(fs.existsSync(file), true);
  assert.equal((await get(route + '/snapshots/' + imageId)).status, 404);
  assert.equal((await json(await get(route))).notes[0].before.id, imageId);
  assert.equal(fs.existsSync(file + '.snapshots/' + imageId + '.webp'), true);
});

test('downloaded MCP launcher reads review metadata and sends versioned fixes to both roles', { timeout: 15000 }, async t => {
  const client = new Client({ name: 'test-client', version: '1.0.0' });
  t.after(() => client.close());
  const { base, file, post, ws } = await notebook(t);
  const { owner, guest } = await json(await post('/api/sessions', { name: 'MCP review', port: 3210 }));
  const anchors = { point: [25, 30], offset: [50, 50], path: [1, 3], key: '12ab34cd', size: [200, 100], viewport, page: '/home', context: '9a8b7c6d', dom_context };
  const { note } = await json(await post('/api/session/' + guest + '/notes', request({ text: 'Move the button',
    textAnnotations: [{ text: 'Here < please', position: [25, 30], witness: anchors }],
    strokes: [{ ...stroke, witness: anchors }], viewport, snapshot: before })));
  await json(await fetch(base + '/api/dev/review', { headers: { Authorization: 'Bearer ' + guest } }), 403);
  const ownerSocket = await readySocket(t, ws, owner);
  const guestSocket = await readySocket(t, ws, guest);
  assert.equal((await fetch(`${base}/api/session/${guest}/mcp-launcher`)).status, 403);
  const launcher = await fetch(`${base}/api/session/${owner}/mcp-launcher`);
  assert.match(launcher.headers.get('Content-Disposition'), /sitenote-mcp\.cjs/);
  const source = await launcher.text();
  assert.ok(!source.includes(owner));
  const script = path.join(path.dirname(file), 'sitenote-mcp.cjs');
  fs.writeFileSync(script, source);
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [script], cwd: path.dirname(file),
    env: { SITENOTE_REVIEW_URL: base + '/owner/' + owner }, stderr: 'inherit' }));
  const call = (name, args = {}) => client.callTool({ name, arguments: args });
  const overview = (await call('get_notebook_overview')).structuredContent;
  assert.deepEqual(overview, { projectName: 'MCP review', notebookMode: 'client', previewMode: 'Local', bridgeStatus: 'offline', counts: { open: 1, fixed: 0, approved: 0 } });
  const list = (await call('list_notes', { status: 'open' })).structuredContent.notes;
  assert.deepEqual(list, [{ id: note.id, status: 'open', text: note.text, labels: ['Here < please'],
    createdAt: note.created, version: 1, hasBeforeSnapshot: true, hasAfterSnapshot: false,
    has_before_snapshot: false, has_after_snapshot: false, dom_context: [dom_context, dom_context] }]);
  assert.deepEqual((await call('list_notes', { status: 'approved' })).structuredContent.notes, []);
  const context = await call('get_note_context', { noteId: note.id });
  assert.deepEqual(context.structuredContent.anchors[0], { kind: 'stroke', index: 0, ...anchors });
  assert.deepEqual(context.structuredContent.viewport, viewport);
  assert.deepEqual(context.structuredContent.before, { ...before, viewport });
  assert.equal(context.content.some(item => item.type === 'image'), false);
  assert.equal(JSON.stringify(context).includes(legacyWebp), false);
  const imageNote = (await json(await post('/api/session/' + guest + '/notes', request({ text: 'Image', strokes: [], viewport: { width: 400, height: 400 }, snapshot: { ...after, data: legacyWebp } })))).note;
  const image = await call('get_annotation_snapshot', { annotation_id: imageNote.id, type: 'before' });
  assert.equal(image.content[0].type, 'image');
  assert.equal(image.content[0].data, legacyWebp);
  assert.equal((await call('get_annotation_snapshot', { annotation_id: note.id, type: 'before' })).isError, true);
  assert.deepEqual((await call('get_ai_inbox')).structuredContent, { note: null, notes: [] });
  const handoff = request({});
  await json(await post(`/api/session/${guest}/notes/${note.id}/ai`, handoff), 403);
  const queuedEvents = [ownerSocket, guestSocket].map(socket => once(socket, 'message'));
  const queued = await json(await post(`/api/session/${owner}/notes/${note.id}/ai`, handoff));
  assert.equal(queued.delivery, 'queued');
  await Promise.all(queuedEvents);
  await json(await post(`/api/session/${owner}/notes/${imageNote.id}/ai`, request({})));
  assert.equal((await json(await post(`/api/session/${owner}/notes/${note.id}/ai`, handoff))).replayed, true);
  const inbox = await call('get_ai_inbox');
  assert.deepEqual(inbox.structuredContent.notes?.map(item => item.id), [note.id, imageNote.id]);
  assert.equal(inbox.structuredContent.id, imageNote.id);
  assert.equal(inbox.content.some(item => item.type === 'image'), false);

  const waiting = [ownerSocket, guestSocket].map(socket => once(socket, 'message'));
  const claimArgs = { noteId: note.id, agentId: 'stdio-agent' };
  const claim = (await call('claim_note', claimArgs)).structuredContent;
  assert.equal(claim.claimedBy, claimArgs.agentId);
  assert.equal((await call('get_ai_inbox', { claimStatus: 'claimed' })).structuredContent.leaseExpiresAt, claim.leaseExpiresAt);
  assert.equal((await call('release_note', claimArgs)).structuredContent.released, true);
  assert.equal((await call('claim_note', claimArgs)).structuredContent.claimedBy, claimArgs.agentId);
  const fix = { ...claimArgs, version: 1, fixSummary: 'Adjusted the spacing' };
  const fixed = (await call('mark_fix_ready', fix)).structuredContent;
  assert.deepEqual(fixed, { id: note.id, status: 'fixed', version: 2, replayed: false, hasAfterSnapshot: false, awaitingEvidence: true });
  for (const [message] of await Promise.all(waiting)) assert.deepEqual(JSON.parse(message), { type: 'changed' });
  assert.deepEqual((await call('get_ai_inbox')).structuredContent.notes.map(item => item.id), [imageNote.id]);
  assert.equal((await call('mark_fix_ready', fix)).structuredContent.replayed, true);
  const stale = await call('mark_fix_ready', { ...fix, fixSummary: 'A different update' });
  assert.equal(stale.isError, true);
  assert.match(stale.content[0].text, /latest version 2/);
  await json(await post(`/api/session/${guest}/notes/${note.id}`, request({ status: 'approved', version: 2 })), 409);
  const evidence = await json(await post(`/api/session/${owner}/notes/${note.id}`,
    request({ version: 2, status: 'fixed', snapshot: after, viewport })));
  assert.equal(evidence.note.after.id, after.id);
  const ready = await call('get_note_context', { noteId: note.id });
  assert.equal(ready.structuredContent.history[0].summary, 'Adjusted the spacing');
  assert.equal(ready.content.some(item => item.type === 'image'), false);
  await json(await post(`/api/session/${guest}/notes/${note.id}`, request({ status: 'open', version: 3, feedback: 'Too wide' })));
  assert.equal((await call('get_note_context', { noteId: note.id })).structuredContent.history.at(-1).feedback, 'Too wide');
  const second = await call('mark_fix_ready', { noteId: note.id, version: 4, fixSummary: 'Narrowed the button' });
  assert.equal(second.structuredContent.hasAfterSnapshot, false);
});

test('developer packet ZIP contains feedback and snapshot metadata only', { timeout: 15000 }, async t => {
  const { base, post, get } = await notebook(t);
  const { owner, guest } = await json(await post('/api/sessions', { name: 'Packet review', url: 'https://example.com/' }));
  const { note } = await json(await post(`/api/session/${guest}/notes`, request({ text: 'Move the button',
    textPosition: [50, 50], strokes: [stroke], viewport, snapshot: before })));
  await json(await post(`/api/session/${owner}/notes/${note.id}`, request({ status: 'fixed', version: 1, snapshot: { ...after, data: legacyWebp }, viewport })));
  const { roomId } = await json(await get(`/api/session/${guest}`));
  const image = await fetch(base + `/api/rooms/${roomId}/snapshots/${after.id}`, {
    headers: { Authorization: 'Bearer ' + guest }
  });
  assert.equal(image.headers.get('Content-Type'), 'image/webp');
  assert.equal(Buffer.from(await image.arrayBuffer()).toString('base64'), legacyWebp);
  assert.equal((await get(`/api/session/${guest}/packet`)).status, 403);
  const response = await get(`/api/session/${owner}/packet`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'application/zip');
  assert.match(response.headers.get('content-disposition'), /attachment;.*\.zip/);
  const files = await unzip(Buffer.from(await response.arrayBuffer()));
  assert.deepEqual([...files.keys()], ['packet.json', 'NOTES.md']);
  const packet = JSON.parse(files.get('packet.json'));
  assert.equal(packet.projectName, 'Packet review');
  assert.equal(packet.notes[0].before.id, before.id);
  assert.equal(packet.notes[0].after.id, after.id);
  assert.equal(packet.notes[0].history[0].to, 'fixed');
  assert.deepEqual(packet.notes[0].labels, [{ text: note.text, position: [50, 50] }]);
  assert.equal((await get(`/api/session/${owner}/packet?version=${packet.version}`)).status, 204);
});

test('last client disconnect waits ten seconds, cancels on reconnect and offers each revision once', { timeout: 45000 }, async t => {
  const { post, get, ws } = await notebook(t);
  const { owner, guest } = await json(await post('/api/sessions', { name: 'Presence review', port: 3210 }));
  await json(await post(`/api/session/${guest}/notes`, request({ text: 'Review this', strokes: [], viewport, snapshot: before })));
  const developer = await readySocket(t, ws, owner);
  const received = [];
  developer.on('message', raw => {
    const message = JSON.parse(raw);
    if (message.type === 'client_disconnected_packet_ready') received.push(message);
  });
  const first = await readySocket(t, ws, guest);
  await disconnect(first);
  await delay(200);
  const reconnected = await readySocket(t, ws, guest);
  const otherTab = await readySocket(t, ws, guest);
  await disconnect(reconnected);
  await delay(10150);
  assert.deepEqual(received, [], 'A quick reload cancels the timer and another open client tab keeps the review active.');

  const inactiveAt = performance.now();
  const event = new Promise((resolve, reject) => {
    const signal = AbortSignal.timeout(12500);
    const listener = raw => {
      const message = JSON.parse(raw);
      if (message.type === 'client_disconnected_packet_ready') { developer.off('message', listener); resolve(message); }
    };
    signal.addEventListener('abort', () => { developer.off('message', listener); reject(signal.reason); }, { once: true });
    developer.on('message', listener);
  });
  await disconnect(otherTab);
  const { version } = await event;
  assert.ok(performance.now() - inactiveAt >= 9800);
  assert.equal(received.length, 1);
  assert.match(version, /^[0-9a-f]{64}$/);
  const downloaded = await get(`/api/session/${owner}/packet?version=${version}`);
  assert.equal(downloaded.status, 200);
  await downloaded.arrayBuffer();
  assert.equal((await get(`/api/session/${owner}/packet?version=${version}`)).status, 204);
  await disconnect(await readySocket(t, ws, guest));
  await delay(10150);
  assert.equal(received.length, 1, 'Leaving again without a new note does not offer another archive.');
});

test('live guest drafts reach only the matching developer before any note is saved', { timeout: 10000 }, async t => {
  const { post, get, ws, file } = await notebook(t);
  const review = await json(await post('/api/sessions', { name: 'Live draft', source: 'local', port: 3210 }));
  const other = await json(await post('/api/sessions', { name: 'Other review', url: 'https://example.com' }));
  const receive = async client => JSON.parse((await once(client, 'message'))[0]);
  async function open(key, route) {
    const client = ws(key, route);
    t.after(() => client.terminate());
    assert.deepEqual(await receive(client), { type: 'ready' });
    return client;
  }
  const developer = await open(review.owner, '/__scopeshield_notebook/live');
  const guest = await open(review.guest, '/__sitenote_notebook/live');
  const guestPeer = await open(review.guest);
  const outside = await open(other.owner);
  const leaked = [];
  for (const client of [guestPeer, outside]) client.on('message', data => {
    if (JSON.parse(data).type === 'draft') leaked.push(data);
  });
  function send(draft) { guest.send(JSON.stringify({ type: 'draft', draft })); }
  const draft = { viewport, strokes: [stroke], textAnnotations: [], text: '' };
  const markUpdate = receive(developer);
  send(draft);
  const mark = await markUpdate;
  assert.equal(mark.type, 'draft');
  assert.deepEqual(mark.draft, draft);
  assert.deepEqual((await json(await get('/api/session/' + review.owner))).notes, []);
  assert.equal(fs.existsSync(file + '.snapshots'), false);

  const noteUpdate = receive(developer);
  const witness = { point: [25, 30], offset: [50, 50], path: [1, 3], key: '12ab34cd', size: [200, 100], viewport, page: '/home' };
  const updated = { ...draft, text: 'Move it right', textAnnotations: [{ text: 'Here', position: [25, 30], witness }] };
  send(updated);
  assert.deepEqual(await noteUpdate, { ...mark, draft: updated });
  const reconnected = ws(review.owner);
  t.after(() => reconnected.terminate());
  const replay = [];
  reconnected.on('message', data => replay.push(JSON.parse(data)));
  await receive(reconnected);
  if (replay.length < 2) await receive(reconnected);
  assert.deepEqual(replay, [{ type: 'ready' }, { ...mark, draft: updated }]);

  const cleared = receive(developer);
  send(null);
  assert.deepEqual(await cleared, { ...mark, draft: null });
  const visibleAgain = receive(developer);
  send(updated);
  await visibleAgain;
  const gone = receive(developer);
  const closed = once(guest, 'close');
  guest.close();
  await closed;
  assert.deepEqual(await gone, { ...mark, draft: null });
  assert.deepEqual(leaked, []);

  const rejected = once(guestPeer, 'close');
  guestPeer.send(JSON.stringify({ type: 'draft', draft: { ...updated, strokes: [{ ...stroke, points: [[300, 0]] }] } }));
  assert.equal((await rejected)[0], 1008);
  const forbidden = once(developer, 'close');
  developer.send(JSON.stringify({ type: 'draft', draft: updated }));
  assert.equal((await forbidden)[0], 1008);
});

test('local markup remains attached to the shared note after restart', async t => {
  const { post, get, restart } = await notebook(t);
  const { owner, guest } = await json(await post('/api/sessions', { name: 'Anchored note', source: 'local', port: 3210 }));
  const witness = { point: [25, 30], offset: [50, 50], path: [1, 3], key: '12ab34cd', size: [200, 100], viewport, page: '/home#/details' };
  const textAnnotations = [{ text: 'Here', position: [25, 30], witness }];
  const strokes = [{ ...stroke, witness }];
  const body = request({ text: 'Move it right', strokes, textAnnotations, viewport, snapshot: before });
  const { note } = await json(await post('/api/session/' + guest + '/notes', body));
  await restart();
  for (const key of [owner, guest]) {
    const view = await json(await get('/api/session/' + key));
    assert.equal(view.notes[0].id, note.id);
    assert.deepEqual(view.notes[0].strokes, strokes);
    assert.deepEqual(view.notes[0].textAnnotations, textAnnotations);
  }
  const replay = await json(await post('/api/session/' + guest + '/notes', body));
  assert.equal(replay.replayed, true);
  const offscreenWitness = { ...witness, point: [-5, 30] };
  const offscreen = request({ text: 'Partly scrolled', viewport,
    strokes: [{ ...stroke, points: [[-5, 30], [10, 40]], witness: offscreenWitness }],
    textAnnotations: [{ text: 'Partly visible', position: [-5, 30], witness: offscreenWitness }] });
  const guestNotes = '/api/session/' + guest + '/notes';
  await json(await post(guestNotes, { ...offscreen, strokes: [{ ...offscreen.strokes[0], witness: undefined }] }), 400);
  await json(await post(guestNotes, { ...offscreen, textAnnotations: [{ ...offscreen.textAnnotations[0], witness: { ...offscreenWitness, key: 'invalid' } }] }), 400);
  const saved = await json(await post(guestNotes, offscreen));
  await restart();
  const reloaded = (await json(await get('/api/session/' + owner))).notes.find(item => item.id === saved.note.id);
  assert.deepEqual(reloaded.strokes, offscreen.strokes);
  assert.deepEqual(reloaded.textAnnotations, offscreen.textAnnotations);
});

test('only the developer can end and reissue client access without losing saved notes', { timeout: 12000 }, async t => {
  const { post, get, ws, restart } = await notebook(t);
  const { owner, guest } = await json(await post('/api/sessions', { name: 'Client access', url: 'https://example.com/' }));
  const ownerApi = '/api/session/' + owner;
  const guestApi = '/api/session/' + guest;
  const { note } = await json(await post(guestApi + '/notes', request({ text: 'Keep this', strokes: [], viewport, snapshot: before })));
  const ownerSocket = await readySocket(t, ws, owner);
  const tabs = [await readySocket(t, ws, guest), await readySocket(t, ws, guest)];
  await json(await post(guestApi + '/client-access', { action: 'end', guest }), 403);
  const ended = Promise.all(tabs.map(socket => once(socket, 'close')));
  const changed = once(ownerSocket, 'message');
  assert.deepEqual(await json(await post(ownerApi + '/client-access', { action: 'end', guest })), { guest: null });
  assert.deepEqual((await ended).map(([code]) => code), [4003, 4003]);
  assert.equal(JSON.parse((await changed)[0]).type, 'changed');
  assert.equal((await get(guestApi)).status, 404);
  assert.equal((await get(guestApi + '/snapshots/' + note.before.id)).status, 404);
  const blocked = ws(guest);
  assert.match((await once(blocked, 'error'))[0].message, /401/);
  assert.equal((await json(await get(ownerApi))).notes[0].id, note.id);
  await restart();
  assert.equal((await json(await get(ownerApi))).guest, null);
  assert.equal((await get(guestApi)).status, 404);
  const replacement = (await json(await post(ownerApi + '/client-access', { action: 'invite', guest: null }))).guest;
  assert.notEqual(replacement, guest);
  assert.equal((await json(await get('/api/session/' + replacement))).notes[0].id, note.id);
  await json(await post(ownerApi + '/client-access', { action: 'end', guest }), 409);
  assert.equal((await get('/api/session/' + replacement)).status, 200);
});

test('versioned reviews commit evidence, replay retries, reject conflicts, and resync after restart', { timeout: 20000 }, async t => {
  const { post, get, ws, file, restart } = await notebook(t);
  const create = request({ name: 'Test review', source: 'url', url: 'https://example.com/page' });
  const session = await json(await post('/api/sessions', create));
  assert.deepEqual(await json(await post('/api/sessions', create)), session);
  await json(await post('/api/sessions', { ...create, name: 'Different' }), 409);
  for (const url of ['http://example.com', 'https://127.0.0.1', 'https://user@example.com', 'https://[::1]', 'https://host.local']) {
    await json(await post('/api/sessions', { ...create, operationId: randomUUID(), url }), 400);
  }
  await json(await post('/api/sessions', { source: 'local', name: 'Bad port', port: 0 }), 400);
  const { guest: outside } = await json(await post('/api/sessions', { name: 'Separate review', source: 'local', port: 3210 }));
  const guest = '/api/session/' + session.guest;
  const owner = '/api/session/' + session.owner;
  const ownerView = await json(await get(owner));
  const guestView = await json(await get(guest));
  assert.equal(ownerView.guest, session.guest);
  assert.equal(guestView.guest, undefined);
  assert.notEqual(ownerView.draftId, guestView.draftId);
  assert.equal(guestView.url, create.url);
  const socket = ws(session.owner);
  t.after(() => socket.terminate());
  assert.equal(JSON.parse((await once(socket, 'message'))[0]).type, 'ready');

  const noteData = request({ text: 'Move it right', strokes: [stroke], textPosition: [76.25, 20], viewport, snapshot: before });
  await json(await post(guest + '/notes', { ...noteData, snapshot: legacyWebp }), 400);
  await json(await post(guest + '/notes', { ...noteData, snapshot: after }), 400);
  await json(await post(guest + '/notes', { ...noteData, strokes: [{ ...stroke, points: [[103, 0.5]] }] }), 400);
  await json(await post(guest + '/notes', { ...noteData, textPosition: [-1, 20] }), 400);
  await json(await post(guest + '/notes', { ...noteData, strokes: [], snapshot: after }), 400);
  const changed = once(socket, 'message');
  const addResults = await Promise.all([post(guest + '/notes', noteData), post(guest + '/notes', noteData)].map(async response => json(await response)));
  const { note } = addResults[0];
  assert.deepEqual(addResults.map(item => item.replayed).sort(), [false, true]);
  assert.equal(JSON.parse((await changed)[0]).type, 'changed');
  const current = await json(await get(owner));
  assert.equal(current.notes.length, 1);
  assert.equal(current.notes[0].id, note.id);
  assert.deepEqual(note.strokes, [stroke]);
  assert.deepEqual(note.textPosition, noteData.textPosition);
  assert.equal(note.author, 'Client');
  assert.equal(note.status, 'open');
  assert.equal(note.version, 1);
  assert.equal(note.operation, undefined);
  await json(await post(guest + '/notes', { ...noteData, text: 'Other text' }), 409);
  await json(await post(guest + '/notes', { ...noteData, textPosition: [0, 0] }), 409);

  const firstImageUrl = '/snapshots/' + note.before.id;
  assert.deepEqual(note.before, { ...before, viewport });
  assert.equal((await get(owner + firstImageUrl)).status, 404);
  assert.equal((await get('/api/session/' + outside + firstImageUrl)).status, 404);

  const ownerNote = owner + '/notes/' + note.id;
  const guestNote = guest + '/notes/' + note.id;
  const fix = request({ status: 'fixed', version: 1, snapshot: after, viewport });
  await json(await post(ownerNote, { ...fix, snapshot: undefined }), 400);
  await json(await post(guestNote, fix), 403);
  await json(await post(guestNote, request({ status: 'approved', version: 1 })), 409);
  await json(await post(ownerNote, request({ status: 'closed', version: 1 })), 400);
  const lock = new DatabaseSync(file + '.sqlite');
  lock.exec('BEGIN IMMEDIATE');
  try {
    await json(await post(ownerNote, fix), 503);
    assert.equal((await json(await get(owner))).notes[0].status, 'open');
    assert.equal(lock.prepare('SELECT COUNT(*) AS count FROM sqlite_schema WHERE name = ?').get('snapshots').count, 0);
  } finally { lock.close(); }

  const results = await Promise.all([post(ownerNote, fix), post(ownerNote, { ...fix, operationId: randomUUID() })]);
  assert.deepEqual(results.map(response => response.status).sort(), [200, 409]);
  const fixed = (await json(await post(ownerNote, fix))).note;
  assert.equal(fixed.status, 'fixed');
  assert.ok(fixed.after);
  assert.equal(fixed.version, 2);
  assert.equal(fixed.history.length, 1);
  const conflicting = await json(await post(ownerNote, { ...fix, snapshot: before }), 409);
  assert.equal(conflicting.note.version, 2);
  await json(await post(ownerNote, request({ status: 'approved', version: 2 })), 403);
  await json(await post(guestNote, request({ status: 'open', version: 2, feedback: '  ' })), 400);
  const reopen = request({ status: 'open', version: 2, feedback: 'Please make it larger' });
  const reopened = (await json(await post(guestNote, reopen))).note;
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.after.id, fixed.after.id);
  assert.equal(reopened.history[1].feedback, reopen.feedback);
  assert.equal(reopened.history[1].snapshotId, fixed.after.id);

  const fixedAgain = (await json(await post(ownerNote, request({ status: 'fixed', version: 3, snapshot: before, viewport })))).note;
  const approve = request({ status: 'approved', version: 4 });
  const stale = await json(await post(guestNote, { ...approve, version: 2 }), 409);
  assert.equal(stale.note.after.id, fixedAgain.after.id);
  const decisions = await Promise.all([post(guestNote, approve), post(guestNote, approve)].map(async response => json(await response)));
  assert.deepEqual(decisions.map(result => result.replayed).sort(), [false, true]);
  const approved = decisions[0].note;
  assert.equal(approved.status, 'approved');
  assert.equal(approved.history.at(-1).snapshotId, fixedAgain.after.id);
  assert.equal(approved.history.length, 4);
  await json(await post(guestNote, request({ status: 'open', version: 5, feedback: 'Revisit' })), 409);
  await json(await post(ownerNote, request({ status: 'fixed', version: 5, snapshot: after, viewport })), 409);
  assert.equal((await json(await post(guestNote, reopen))).replayed, true);
  for (const item of approved.history) assert.equal(item.operation, undefined);

  socket.terminate();
  await restart();
  const resynced = await json(await get(guest));
  assert.deepEqual(resynced.notes, [approved]);
  assert.equal((await get(guest + '/snapshots/' + fixed.after.id)).status, 404);
  assert.equal((await json(await post(guestNote, approve))).replayed, true);
  const textAnnotations = [{ text: 'Header', position: [4, 5] }, { text: 'Footer', position: [82.25, 96] }];
  const annotated = request({ text: 'Header\nFooter', strokes: [], viewport, snapshot: before, textAnnotations });
  await json(await post(guest + '/notes', { ...annotated, snapshot: after }), 400);
  await json(await post(guest + '/notes', { ...annotated, textAnnotations: [{ text: 'Header', position: [102, 5] }] }), 400);
  const multiple = (await json(await post(guest + '/notes', annotated))).note;
  assert.deepEqual(multiple.textAnnotations, textAnnotations);
  assert.equal((await json(await post(guest + '/notes', annotated))).replayed, true);
});

test('earlier drawings survive migration with their review keys', async t => {
  const owner = 'legacy-developer';
  const guest = 'legacy-client';
  const { get, post } = await notebook(t, { [owner]: { owner, guest, name: 'Imported review', local: true, notes: [
    { id: 'old-note', status: 'ready', text: 'Fix spacing', created: '2025-01-01T00:00:00.000Z', strokes: [[[0.1, 0.2], [0.3, 0.4]]] },
    { id: 'approved-note', status: 'closed', text: 'Fix heading', strokes: [] }
  ] } });
  const review = await json(await get('/api/session/' + guest));
  assert.equal(review.notes[0].legacyStatus, 'ready');
  assert.equal(review.notes[0].status, 'open');
  assert.deepEqual(review.notes[0].strokes, [{ size: 0.5, points: [[10, 20], [30, 40]] }]);
  assert.equal(review.notes[1].status, 'approved');
  const fixed = (await json(await post('/api/session/' + owner + '/notes/old-note', request({ status: 'fixed', version: 0, snapshot: after, viewport })))).note;
  assert.equal(fixed.status, 'fixed');
  assert.equal(fixed.before, undefined);
});
