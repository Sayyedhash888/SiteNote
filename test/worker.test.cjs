const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { createHash, randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { mkdtemp, rm, writeFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { unstable_dev } = require('wrangler');
const { WebSocket } = require('ws');

test('unknown HTML navigation serves the custom 404 without changing API or asset responses', { timeout: 30000 }, async t => {
  const worker = await unstable_dev('src/worker.js', {
    config: 'wrangler.jsonc', local: true, persist: false, port: 0, inspect: false, logLevel: 'error',
    vars: { DISABLE_AUTH: 'true' },
    experimental: { disableExperimentalWarning: true, watch: false }
  });
  t.after(() => worker.stop());
  const base = 'http://' + worker.address + ':' + worker.port;
  const navigation = { Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
  const get = (path, headers = navigation, method = 'GET') =>
    fetch(base + path, { method, headers, redirect: 'manual' });
  const unknown = '/somewhere-that-does-not-exist/deep?search=1';
  const response = await get(unknown, { ...navigation, 'If-None-Match': '*' });
  assert.equal(response.status, 404);
  assert.equal(response.headers.get('Location'), null);
  assert.match(response.headers.get('Content-Type') || '', /^text\/html\b/i);
  assert.match(await response.text(), /\bdark stacks\b/);
  const htmlDocument = await get('/missing-document.html');
  assert.equal(htmlDocument.status, 404);
  assert.match(await htmlDocument.text(), /\bdark stacks\b/);
  for (const path of ['/route.v2', '/client.name/', '/product%2Ev3?file=book.js', '/missing%2Ehtml']) {
    const page = await get(path);
    assert.equal(page.status, 404, path);
    assert.match(await page.text(), /\bdark stacks\b/, path);
  }
  for (const path of ['/gone%2Ejs', '/gone%2ecSs', '/missing.%6Djs/', '/font%2Ewoff2', '/cover.webp']) {
    const asset = await get(path);
    assert.equal(asset.status, 404, path);
    assert.doesNotMatch(asset.headers.get('Content-Type') || '', /html/i, path);
    assert.doesNotMatch(await asset.text(), /<html|dark stacks/i, path);
  }
  const image = await get('/cover.v2', { ...navigation, 'Sec-Fetch-Dest': 'image' });
  assert.equal(image.status, 404);
  assert.doesNotMatch(await image.text(), /<html|dark stacks/i);

  const head = await get(unknown, navigation, 'HEAD');
  assert.equal(head.status, 404);
  assert.equal(head.headers.get('Location'), null);
  assert.match(head.headers.get('Content-Type') || '', /^text\/html\b/i);
  assert.equal(await head.text(), '');

  const api = await get('/api/unknown-resource');
  assert.equal(api.status, 404);
  assert.match(api.headers.get('Content-Type') || '', /^application\/json\b/i);
  const nonHtml = await get(unknown, { Accept: 'application/json' });
  assert.equal(nonHtml.status, 404);
  assert.doesNotMatch(await nonHtml.text(), /\bdark stacks\b/);
  const missingAsset = await get('/missing-styles.css', { Accept: 'text/css,*/*;q=0.1',
    'Sec-Fetch-Dest': 'style', 'Sec-Fetch-Mode': 'no-cors' });
  assert.equal(missingAsset.status, 404);
  assert.doesNotMatch(await missingAsset.text(), /\bdark stacks\b/);
  const scriptNavigation = await get('/missing-script.js');
  assert.equal(scriptNavigation.status, 404);
  assert.doesNotMatch(await scriptNavigation.text(), /\bdark stacks\b/);
  const prefixedAsset = await get('/__sitenote_notebook/missing-document.html');
  assert.equal(prefixedAsset.status, 404);
  assert.doesNotMatch(await prefixedAsset.text(), /\bdark stacks\b/);
  const existingAsset = await get('/not-found.css', { Accept: 'text/css' });
  assert.equal(existingAsset.status, 200);
  assert.match(existingAsset.headers.get('Content-Type') || '', /^text\/css\b/i);
});

test('Worker keeps review writes, snapshot WebPs and hibernating sockets in their room', { timeout: 30000 }, async t => {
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
  const get = route => fetch(base + route);
  const post = (route, details) => fetch(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(details)
  });
  const read = async (response, status = 200) => {
    const result = await response;
    const body = await result.json();
    assert.equal(result.status, status, JSON.stringify(body));
    return body;
  };
  const operation = details => ({ operationId: randomUUID(), ...details });

  const creation = operation({ name: 'Worker test', url: 'https://example.com/' });
  const session = await read(post('/api/sessions', creation));
  assert.deepEqual(await read(post('/api/sessions', creation)), session);
  await read(post('/api/sessions', { ...creation, name: 'Conflicting create' }), 409);
  const fileCreation = operation({ name: 'Static site', source: 'file' });
  const fileReview = await read(post('/api/sessions', fileCreation));
  assert.deepEqual(await read(post('/api/sessions', fileCreation)), fileReview);
  const fileView = await read(get('/api/session/' + fileReview.owner));
  assert.equal(fileView.source, 'file');
  assert.equal(fileView.local, true);
  assert.equal(fileView.port, undefined);
  assert.ok(fileView.previewId);
  await read(post('/api/sessions', { ...fileCreation, source: 'local' }), 409);
  const outside = await read(post('/api/sessions', operation({ name: 'Other room', port: 3210 })));
  const { previewId } = await read(get('/api/session/' + outside.owner));
  const owner = '/api/session/' + session.owner;
  const guest = '/api/session/' + session.guest;
  const livePreview = await read(get(guest));
  assert.equal(livePreview.url, 'https://example.com/');
  assert.equal(livePreview.previewUrl, undefined);
  const formerProxyId = session.guest.slice(0, 32) + createHash('sha256').update('live-preview:' + session.guest).digest('hex').slice(0, 24);
  assert.equal((await get('/preview/' + formerProxyId + '/')).status, 404);
  assert.equal((await read(get(owner))).siteNoteVersion, require('../package.json').version);
  for (const route of ['/', '/workspace', '/owner/' + session.owner, '/r/' + session.guest]) {
    const shell = await fetch(base + route, { headers: { 'If-None-Match': '*' } });
    assert.equal(shell.status, 200);
    assert.equal(shell.headers.get('Cache-Control'), 'no-store');
    const html = (await shell.text()).replace(/\r\n?/g, '\n');
    assert.match(html, /<div id="sn-boot" hidden>/);
    for (const [tag, id] of [['style', 'sn-boot-css'], ['script', 'sn-boot-js']]) {
      const block = new RegExp('<' + tag + ' id="' + id + '">([\\s\\S]*?)</' + tag + '>').exec(html);
      assert.ok(block, id);
      const hash = "'sha256-" + createHash('sha256').update(block[1]).digest('base64') + "'";
      const directive = shell.headers.get('Content-Security-Policy').split(';').find(part => part.trim().startsWith(tag + '-src '));
      assert.ok(directive?.includes(hash), route + ' ' + tag + ' must authorize the bytes served in this response');
    }
  }
  const legacy = await get('/legacy');
  assert.equal(legacy.status, 200);
  assert.match(await legacy.text(), /Start a notebook/);
  assert.equal((await get('/legacy/')).status, 200);

  async function connect(key) {
    const socket = new WebSocket(base.replace(/^http/, 'ws') + '/__sitenote_notebook/live?key=' + key);
    t.after(() => socket.terminate());
    assert.equal(JSON.parse((await once(socket, 'message'))[0]).type, 'ready');
    return socket;
  }
  const developer = await connect(session.owner);
  const visitor = await connect(session.guest);
  const outsider = await connect(outside.owner);
  const wrongRoomEvents = [];
  outsider.on('message', data => wrongRoomEvents.push(JSON.parse(data)));

  const viewport = { width: 800, height: 400 };
  const strokes = [{ size: 0.5, points: [[20, 33], [40, 56]] }];
  const annotations = [{ text: 'Move this', position: [20, 33] }];
  const draft = { text: 'Move this', viewport, strokes, textAnnotations: annotations };
  const draftEvent = once(developer, 'message');
  visitor.send(JSON.stringify({ type: 'draft', draft }));
  const live = JSON.parse((await draftEvent)[0]);
  assert.equal(live.type, 'draft');
  assert.deepEqual(live.draft.textAnnotations, annotations);
  assert.deepEqual(live.draft.strokes, strokes);

  const webp = 'UklGRjIAAABXRUJQVlA4ICYAAADQAgCdASogACAAPm00lkekIyIhKAgAgA2JaQAAPaOgAP77nMAAAA==';
  const snapshot = { id: randomUUID(), width: 32, height: 32 };
  const imageViewport = { width: 400, height: 400 };
  const submission = operation({ ...draft, viewport: imageViewport, snapshot: { ...snapshot, data: webp } });
  const savedSnapshot = { ...snapshot, viewport: imageViewport, bytes: Buffer.from(webp, 'base64').length };
  await read(post(guest + '/notes', { ...submission, snapshot: 'UklGRgAAAABXRUJQ' }), 400);
  await read(post(guest + '/notes', { ...submission, snapshot: { ...snapshot, bytes: 'UklGRgAAAABXRUJQ' } }), 400);
  await read(post(guest + '/notes', { ...submission, snapshot: { ...snapshot, width: 31, data: webp } }), 400);
  await read(post(guest + '/notes', { ...submission, snapshot: { ...snapshot, data: 'YmFkIGltYWdl' } }), 400);
  // Leave the room idle with both sockets attached, then reuse them for the save.
  await delay(11000);
  const events = [];
  const collect = data => events.push(JSON.parse(data));
  developer.on('message', collect);
  const changed = new Promise(resolve => {
    const listener = data => {
      if (JSON.parse(data).type === 'changed') { developer.off('message', listener); resolve(); }
    };
    developer.on('message', listener);
  });
  const submissions = await Promise.all([post(guest + '/notes', submission), post(guest + '/notes', submission)].map(response => read(response)));
  assert.deepEqual(submissions.map(result => result.replayed).sort(), [false, true]);
  await changed;
  developer.off('message', collect);
  assert.deepEqual(events, [{ type: 'draft', id: live.id, draft: null }, { type: 'changed' }]);
  const { note } = submissions[0];
  assert.deepEqual(note.before, savedSnapshot);
  const { roomId } = await read(get(owner));
  const snapshotUrl = id => base + '/api/rooms/' + roomId + '/snapshots/' + id;
  const getSnapshot = (id, key) => fetch(snapshotUrl(id), { headers: key ? { Authorization: 'Bearer ' + key } : {} });
  const expectWebp = async (id, key) => {
    const response = await getSnapshot(id, key);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Content-Type'), 'image/webp');
    assert.equal(Buffer.from(await response.arrayBuffer()).toString('base64'), webp);
  };
  await expectWebp(snapshot.id, session.owner);
  assert.equal((await getSnapshot(snapshot.id)).status, 404);
  assert.equal((await getSnapshot(snapshot.id, outside.owner)).status, 404);
  assert.deepEqual((await read(get('/api/session/' + outside.owner))).notes, []);
  assert.deepEqual(wrongRoomEvents, []);

  const ownerNote = owner + '/notes/' + note.id;
  const guestNote = guest + '/notes/' + note.id;
  const fix = operation({ status: 'fixed', version: 1, snapshot: { ...snapshot, id: randomUUID(), data: webp }, viewport });
  await read(post(guestNote, fix), 403);
  await read(post(ownerNote, { ...fix, snapshot: undefined }), 400);
  const fixes = await Promise.all([post(ownerNote, fix), post(ownerNote, { ...fix, operationId: randomUUID() })]);
  assert.deepEqual(fixes.map(response => response.status).sort(), [200, 409]);
  const winner = (await fixes.find(response => response.ok).json()).note;
  assert.equal(winner.after.id, fix.snapshot.id);
  await expectWebp(winner.after.id, session.guest);
  const reopen = operation({ status: 'open', version: 2, feedback: 'Still shifted' });
  assert.equal((await read(post(guestNote, reopen))).note.status, 'open');
  const second = await read(post(ownerNote, { ...fix, operationId: randomUUID(), version: 3,
    snapshot: { ...snapshot, id: randomUUID(), data: webp } }));
  assert.equal(second.note.version, 4);
  const approve = operation({ status: 'approved', version: 4, reviewerName: 'Casey' });
  await read(post(ownerNote, approve), 403);
  const approvals = await Promise.all([post(guestNote, approve), post(guestNote, approve)].map(response => read(response)));
  assert.deepEqual(approvals.map(result => result.replayed).sort(), [false, true]);
  assert.equal(approvals[0].note.history.at(-1).snapshotId, second.note.after.id);
  assert.equal((await read(get(owner))).notes[0].status, 'approved');
  await read(post(guestNote, { ...reopen, operationId: randomUUID(), version: 5 }), 409);

  const packet = await get(owner + '/packet');
  assert.equal(packet.status, 200);
  assert.equal(Buffer.from(await packet.arrayBuffer()).subarray(0, 2).toString(), 'PK');
  const mcp = base + '/mcp';
  const endpoint = mcp + '?token=' + session.owner;
  const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
  let rpcId = 0;
  const rpc = (url, method, params = {}, options = {}) => fetch(url, {
    method: 'POST', headers: { ...headers, ...options.headers },
    body: JSON.stringify({ jsonrpc: '2.0', ...(options.notification ? {} : { id: ++rpcId }), method, params })
  });
  const init = { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'SiteNote test', version: '1' } };
  assert.equal((await rpc(mcp, 'initialize', init)).status, 401);
  assert.equal((await rpc(mcp + '?token=' + session.guest, 'initialize', init)).status, 401);
  assert.equal((await rpc(endpoint, 'initialize', init, { headers: { Authorization: 'Bearer invalid' } })).status, 401);
  assert.equal((await rpc(endpoint, 'initialize', init, { headers: { Origin: 'https://external.invalid' } })).status, 403);
  const initialized = await read(rpc(mcp, 'initialize', init, { headers: { Authorization: 'Bearer ' + session.owner } }));
  assert.equal(initialized.result.protocolVersion, init.protocolVersion);
  assert.ok(initialized.result.capabilities.tools);
  assert.equal((await rpc(endpoint, 'notifications/initialized', {}, { notification: true })).status, 202);
  const listed = await read(rpc(endpoint, 'tools/list'));
  assert.deepEqual(listed.result.tools.map(tool => tool.name).sort(),
    ['claim_note', 'get_ai_inbox', 'get_annotation_snapshot', 'get_note_context', 'get_notebook_overview', 'list_notes', 'mark_fix_ready', 'release_note', 'reply_note', 'respond_to_note']);
  const call = async (name, args, url = endpoint) =>
    (await read(rpc(url, 'tools/call', { name, arguments: args }))).result;
  const context = (await call('get_note_context', { noteId: note.id })).structuredContent;
  assert.deepEqual(context.strokes, strokes);
  assert.deepEqual(context.before, savedSnapshot);
  assert.equal(context.has_before_snapshot, true);
  const imageResult = await call('get_annotation_snapshot', { annotation_id: note.id, type: 'before' });
  assert.equal(imageResult.content[0].data, webp);
  assert.equal((await call('get_annotation_snapshot', { annotation_id: note.id, type: 'before' }, mcp + '?token=' + outside.owner)).isError, true);
  assert.equal((await call('get_note_context', { noteId: note.id }, mcp + '?token=' + outside.owner)).isError, true);

  const handoffEvent = once(developer, 'message');
  const handoff = await read(post(owner + '/notes', operation({ ...draft, sendToAi: true })));
  await handoffEvent;
  assert.equal((await call('get_ai_inbox', {})).structuredContent.id, handoff.note.id);
  const claimArgs = { noteId: handoff.note.id, agentId: 'worker-agent' };
  const claim = (await call('claim_note', claimArgs)).structuredContent;
  assert.equal(claim.claimedBy, claimArgs.agentId);
  const conflict = await call('claim_note', { ...claimArgs, agentId: 'other-agent' });
  assert.equal(conflict.isError, true);
  assert.match(conflict.content[0].text, /already claimed/);
  assert.equal((await call('get_ai_inbox', { claimStatus: 'claimed' })).structuredContent.leaseExpiresAt, claim.leaseExpiresAt);
  const releaseUrl = base + '/__sitenote_notebook/api/dev/notes/' + handoff.note.id + '/release';
  const release = token => fetch(releaseUrl, { method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify(claimArgs) });
  await read(release(session.guest), 403);
  assert.equal((await read(release(session.owner))).released, true);
  assert.equal((await call('get_ai_inbox', { claimStatus: 'claimed' })).structuredContent.notes.length, 0);
  assert.equal((await call('claim_note', claimArgs)).structuredContent.claimedBy, claimArgs.agentId);
  const fixArgs = { ...claimArgs, version: 1, fixSummary: 'Changed the spacing' };
  const mcpChanged = once(developer, 'message');
  const mcpFix = (await call('mark_fix_ready', fixArgs)).structuredContent;
  assert.equal(mcpFix.status, 'fixed');
  assert.equal(mcpFix.awaitingEvidence, true);
  assert.equal(JSON.parse((await mcpChanged)[0]).type, 'changed');
  assert.equal((await call('mark_fix_ready', fixArgs)).structuredContent.replayed, true);
  const staleFix = await call('mark_fix_ready', { ...fixArgs, fixSummary: 'A different change' });
  assert.equal(staleFix.isError, true);
  assert.match(staleFix.content[0].text, /latest version 2/);

  const closed = once(visitor, 'close');
  await read(post(owner + '/client-access', { action: 'end', guest: session.guest }));
  assert.equal((await closed)[0], 4003);
  await read(get(guest), 404);
  assert.equal((await getSnapshot(snapshot.id, session.guest)).status, 404);
  await read(fetch(base + ownerNote, { method: 'DELETE', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ version: 5 }) }));
  assert.equal((await getSnapshot(snapshot.id, session.owner)).status, 404);
  assert.equal((await getSnapshot(winner.after.id, session.owner)).status, 404);
  const preview = await fetch(`${base}/preview/${previewId}/`, { headers: { Origin: 'null' } });
  assert.equal(preview.status, 503);
  assert.equal(preview.headers.get('Access-Control-Allow-Origin'), 'null');
  assert.equal(preview.headers.get('Access-Control-Allow-Credentials'), null);

  const files = await mkdtemp(join(tmpdir(), 'sitenote-worker-preview-'));
  const selected = join(files, 'selected.pdf');
  const contents = '%PDF-1.7\nfixture';
  await writeFile(selected, contents);
  const launcher = "fetch(process.argv.at(-1)+'/bridge.js').then(r=>r.text()).then(eval)";
  const bridge = spawn(process.execPath, ['-e', launcher, '--', '--file', selected, outside.owner, base], {
    cwd: files, stdio: ['ignore', 'pipe', 'inherit']
  });
  const exited = once(bridge, 'exit');
  t.after(async () => {
    if (bridge.exitCode === null && bridge.signalCode === null) bridge.kill();
    await exited;
    await rm(files, { recursive: true, force: true });
  });
  await Promise.race([once(bridge.stdout, 'data'), exited.then(() => { throw Error('Worker bridge startup failed'); })]);
  const { url: filePreview } = await read(get('/api/session/' + outside.guest));
  assert.match(await (await get(filePreview)).text(), /PDF preview/);
  const pdf = await fetch(base + filePreview + '__file', { headers: { Range: 'bytes=0-3', Origin: 'null' } });
  assert.equal(pdf.status, 206);
  assert.equal(pdf.headers.get('Content-Type'), 'application/pdf');
  assert.equal(await pdf.text(), '%PDF');
  const pdfModule = await fetch(base + filePreview + '__sitenote_pdf/build/pdf.min.mjs', { headers: { Origin: 'null' } });
  assert.equal(pdfModule.status, 200);
  assert.match(pdfModule.headers.get('Content-Type'), /^application\/javascript\b/);
  assert.match(await pdfModule.text(), /PDFDataRangeTransport/);
  bridge.kill();
  await exited;
});
