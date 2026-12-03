const { test } = require('node:test');
const assert = require('node:assert/strict');
const { randomBytes, randomUUID } = require('node:crypto');
const { once } = require('node:events');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

test('Browse commits persist drawings and notes atomically, isolate routes, and expose arrow bindings through MCP', { timeout: 60000 }, async t => {
  let origin = process.env.SITENOTE_TEST_ORIGIN;
  if (!origin) {
    const worker = await unstable_dev('src/worker.js', { config: 'wrangler.jsonc', local: true, persist: false,
      vars: { DISABLE_AUTH: 'true' },
      port: 0, inspect: false, logLevel: 'error', experimental: { disableExperimentalWarning: true, watch: false } });
    t.after(() => worker.stop());
    origin = 'http://' + worker.address + ':' + worker.port;
  }
  const dev = 'sn_dev_' + randomBytes(32).toString('base64url');
  const request = (path, { key, body, headers = {} } = {}) => fetch(origin + path, {
    method: body ? 'POST' : 'GET', headers: { ...headers, ...(key ? { Authorization: 'Bearer ' + key } : {}),
      ...(body ? { 'Content-Type': 'application/json' } : {}) }, body: body && JSON.stringify(body)
  });
  async function read(promise, status = 200) {
    const response = await promise;
    const body = await response.json();
    assert.equal(response.status, status, body.error || JSON.stringify(body));
    return body;
  }
  const { notebook_id: id, owner, guest } = await read(request('/api/notebooks/open-or-create', {
    key: dev, headers: { 'Idempotency-Key': randomUUID() }, body: {
      project_name: 'Canvas test', preview_source: 'live_url', mode: 'client_review', raw_source: 'https://example.com'
    }
  }));
  const room = '/api/notebooks/' + id;
  const canvas = (route, key = owner) => read(request(room + '/canvas?route=' + encodeURIComponent(route), { key }));
  const viewport = { width: 800, height: 600 };
  const geo = { id: randomUUID(), type: 'geo', geo_kind: 'rect', x: 20, y: 25, w: 30, h: 15, rotation: 0, seed: 1, z_index: 0,
    props: { text: 'Heading', style: { dash: 'draw', fill: 'pattern' } }, anchor: { ...viewport, scrollX: 0, scrollY: 0 } };
  const arrow = { ...geo, id: randomUUID(), type: 'arrow', seed: 2, z_index: .5,
    props: { text: 'Change this', endBinding: { id: geo.id, kind: 'shape', x: .25, y: .5 } } };
  const add = shape => ({ id: shape.id, version: 0, type: 'shape:upsert', shape });
  const bodyFor = (ops, route = '/pricing') => {
    const operationId = randomUUID();
    return { operationId, commit_id: operationId, route_path: route, canvas_ops: ops, viewport, strokes: [], text: 'Review the heading' };
  };
  const post = body => request('/api/session/' + guest + '/notes', { body });
  async function socket(key) {
    const ws = new WebSocket(origin.replace(/^http/, 'ws') + '/live?key=' + key);
    t.after(() => ws.terminate());
    await once(ws, 'message');
    return ws;
  }
  const devSocket = await socket(owner);
  const guestSocket = await socket(guest);
  const events = [];
  devSocket.on('message', packet => events.push(JSON.parse(packet)));
  guestSocket.send(JSON.stringify({ type: 'shape:draft', route_path: '/pricing', draft: geo }));
  guestSocket.send(JSON.stringify({ type: 'laser:point', route_path: '/pricing', point: [25, 45] }));
  await new Promise(resolve => {
    devSocket.on('message', function handle(message) {
      if (JSON.parse(message).type === 'laser:point') { devSocket.off('message', handle); resolve(); }
    });
  });
  assert.equal(events.some(event => event.type === 'shape:draft'), false);
  assert.deepEqual((await canvas('/pricing')).shapes, []);
  assert.deepEqual((await read(request('/api/session/' + owner))).notes, []);

  const bad = bodyFor([add(geo), add({ ...arrow, seed: 'untrusted' })]);
  await read(post(bad), 400);
  assert.deepEqual((await canvas('/pricing')).shapes, []);
  const invalidNote = { ...bodyFor([add(geo)]), text: '' };
  await read(post(invalidNote), 400);
  assert.deepEqual((await canvas('/pricing')).shapes, []);
  const drawing = { ...bodyFor([add(geo), add(arrow)]), canvas_composited: true };
  await read(post(drawing), 400);
  assert.deepEqual((await canvas('/pricing')).shapes, []);
  const webp = 'UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==';
  const commit = { ...drawing, snapshot: { id: randomUUID(), width: 32, height: 32, data: webp } };
  const [one, two] = await Promise.all([read(post(commit)), read(post(commit))]);
  assert.deepEqual([one.replayed, two.replayed].sort(), [false, true]);
  assert.equal(one.note.id, two.note.id);
  assert.equal(one.note.before.bytes, Buffer.from(webp, 'base64').length);
  const savedImage = await request(room + '/assets/' + commit.snapshot.id, { key: guest });
  assert.equal(savedImage.status, 200);
  assert.equal(Buffer.from(await savedImage.arrayBuffer()).toString('base64'), webp);
  const { shapes } = await canvas('/pricing/', guest);
  assert.deepEqual(shapes.map(shape => shape.id), [geo.id, arrow.id]);
  assert.deepEqual((await canvas('/')).shapes, []);
  assert.equal((await read(request('/api/session/' + owner))).notes.length, 1);
  const stale = { ...geo, x: 45 };
  await read(post(bodyFor([{ id: geo.id, version: 0, type: 'shape:patch', shape: stale }])), 409);

  const client = new Client({ name: 'Canvas tests', version: '1' });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ['sitenote-mcp.cjs'],
    env: { SITENOTE_API_URL: origin, SITENOTE_DEV_KEY: dev, SITENOTE_NOTEBOOK_ID: id }, stderr: 'pipe' }));
  const feedback = await client.callTool({ name: 'sitenote_get_feedback', arguments: { route: '/pricing' } });
  assert.equal(feedback.structuredContent.markups[1].connected_to[0].id, geo.id);
  await read(post(bodyFor([{ type: 'shape:delete', id: geo.id, version: 1 }])));
  const [remaining] = (await canvas('/pricing')).shapes;
  assert.equal(remaining.id, arrow.id);
  assert.equal(remaining.version, 2);
  assert.equal(remaining.props.endBinding, undefined);
  const noSnapshot = await read(post(bodyFor([{ id: arrow.id, version: remaining.version, type: 'shape:patch',
    shape: { ...remaining, x: 40 } }])));
  assert.equal(noSnapshot.note.hasCanvasSketch, true);
  await read(post(bodyFor([{ id: arrow.id, version: remaining.version + 1, type: 'shape:patch',
    shape: { ...remaining, x: 70 } }])));
  const { shapes: sketch } = await read(request('/api/session/' + owner + '/notes/' + noSnapshot.note.id + '/sketch'));
  assert.deepEqual(sketch.map(shape => [shape.id, shape.x]), [[arrow.id, 40]]);
  const draft = await read(post({ ...bodyFor([]), viewport: { width: 32, height: 32 } }));
  const beforePath = key => '/api/session/' + key + '/notes/' + draft.note.id + '/before';
  const body = { operationId: randomUUID(), version: 1,
    snapshot: { id: randomUUID(), width: 32, height: 32, data: webp } };
  await read(request(beforePath(owner), { body }), 403);
  const saved = await read(request(beforePath(guest), { body }));
  assert.equal(saved.note.id, draft.note.id);
  assert.equal(saved.note.version, 2);
  assert.equal(saved.note.before.id, body.snapshot.id);
  assert.equal((await read(request(beforePath(guest), { body }))).note.version, 2);
  await read(request(beforePath(guest), { body: { ...body, operationId: randomUUID() } }), 409);
  assert.equal(remaining.props.end.length, 2);
  await read(request('/api/session/' + owner + '/client-access', { body: { action: 'end', guest } }));
  await read(post(bodyFor([])), 410);
});
