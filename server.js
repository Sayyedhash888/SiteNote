const express = require('express');
const { version: siteNoteVersion } = require('./package.json');
const { createRelay } = require('./relay');
const { openStore, publicNote, ReviewError, readLiveDraft, packetVersion } = require('./review-store');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { createReviewMcp } = require('./review-mcp');
const { developerReview, mcpCredential } = require('./review-developer');
const { packetZip } = require('./review-export');
const { WebSocketServer, WebSocket } = require('ws');
const { createHash, randomUUID } = require('node:crypto');
const { creationInput } = require('./review-input');
const { pipeline } = require('node:stream/promises');
const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { preloaderHashes, preloaderCsp } = require('./preloader-csp.cjs');
const { notifyOpenCode } = require('./opencode-handoff');
const { routePath, validRoute } = require('./public/canvas-engine.mjs');
const { errorPayload } = require('./api-error');

const app = express();
const file = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const store = openStore(file);
const publicDir = path.join(__dirname, 'public');
const appShell = path.join(publicDir, 'index.html');
const { workspaceDemo } = require('./public/demo-books.mjs');
const notebookPrefixes = ['/__sitenote_notebook', '/__scopeshield_notebook'];
function stripNotebookPrefix(url) {
  const prefix = notebookPrefixes.find(value => url.startsWith(value + '/'));
  return prefix ? url.slice(prefix.length) : url;
}
const wss = new WebSocketServer({ noServer: true, maxPayload: 128 * 1024 });
const relay = createRelay({ findPreview: store.findPreview, findPreviewAccess: store.findPreviewAccess, viewChanged: broadcast });
const presence = new Map();
const packetTransfers = new Set();
const aiHandoffs = new Map();

function sendLive(client, message) {
  if (client.readyState !== WebSocket.OPEN) return;
  if (client.bufferedAmount > 256 * 1024) client.terminate();
  else client.send(message, error => { if (error) client.terminate(); });
}

function broadcast(session, message = '{"type":"changed"}', role, exclude) {
  for (const client of wss.clients) {
    if (client.reviewId === session.owner && client.role === 'guest' && !store.find(client.guestKey)) {
      client.close(4003, 'Client access ended');
      continue;
    }
    if (client !== exclude && client.reviewId === session.owner && (!role || client.role === role)) sendLive(client, message);
  }
}

function clearGuestDrafts(session) {
  for (const client of wss.clients) {
    if (client.reviewId !== session.owner || client.role !== 'guest' || !client.liveDraft) continue;
    client.liveDraft = null;
    broadcast(session, JSON.stringify({ type: 'draft', id: client.draftId, draft: null }), 'owner');
  }
}

function notifyPacket(session, visit) {
  if (visit.clients || !visit.pending) return;
  const version = packetVersion(session);
  if (!version || visit.offered === version || version === session.downloadedPacket) return;
  const developers = [...wss.clients].filter(client => client.reviewId === session.owner &&
    client.role === 'owner' && client.readyState === WebSocket.OPEN);
  if (!developers.length) return;
  visit.offered = version;
  const message = JSON.stringify({ type: 'client_disconnected_packet_ready', version });
  for (const client of developers) sendLive(client, message);
}

function subscribe(client, session, role) {
  client.reviewId = session.owner;
  client.role = role;
  if (role === 'guest') client.guestKey = session.guest;
  client.alive = true;
  client.on('error', () => client.terminate());
  client.on('pong', () => { client.alive = true; });
  const id = client.draftId = randomUUID();
  const draftMessage = draft => JSON.stringify({ type: 'draft', id, draft });
  let windowStart = 0, updates = 0;
  client.on('message', (data, binary) => {
    if (role === 'guest' && !store.find(session.guest)) return client.close(4003, 'Client access ended');
    const now = Date.now();
    if (now - windowStart >= 1000) { windowStart = now; updates = 0; }
    if (binary) return client.close(1008);
    if (++updates > 35) return;
    try {
      const input = JSON.parse(data);
      if (input?.type === 'laser:point') {
        const { point, route_path: route } = input;
        if (!validRoute(route) || !Array.isArray(point) || point.length !== 2 ||
            !point.every(value => Number.isFinite(value) && value >= 0 && value <= 100)) return;
        const message = JSON.stringify({ type: 'laser:point', actorId: id, route_path: routePath(route), point });
        return broadcast(session, message, undefined, client);
      }
      if (role !== 'guest' || input?.type !== 'draft') throw Error();
      const draft = readLiveDraft(input.draft);
      const message = draftMessage(draft);
      const next = draft ? message : null;
      if (next === (client.liveDraft ?? null)) return;
      client.liveDraft = next;
      broadcast(session, message, 'owner');
    } catch { client.close(1008); }
  });
  sendLive(client, '{"type":"ready"}');
  if (role === 'owner') {
    for (const peer of wss.clients) {
      if (peer.reviewId === session.owner && peer.liveDraft) sendLive(client, peer.liveDraft);
    }
    const visit = presence.get(session.owner);
    if (visit) notifyPacket(session, visit);
    return;
  }

  const visit = presence.get(session.owner) ?? { clients: 0 };
  presence.set(session.owner, visit);
  clearTimeout(visit.timer);
  visit.pending = undefined;
  visit.clients++;
  broadcast(session, undefined, 'owner');

  client.on('close', () => {
    if (client.liveDraft) broadcast(session, draftMessage(null), 'owner');
    --visit.clients;
    broadcast(session, undefined, 'owner');
    if (visit.clients) return;
    visit.timer = setTimeout(() => {
      const current = store.find(session.owner);
      visit.pending = true;
      notifyPacket(current, visit);
    }, 10000).unref();
  });
}

const widgetId = session => createHash('sha256').update('widget:' + session.owner).digest('hex').slice(0, 32);

const roomId = session => createHash('sha256').update('room:' + session.owner).digest('hex').slice(0, 32);

function view(session, role) {
  return {
    roomId: roomId(session),
    canvasEnabled: true,
    name: session.name,
    url: session.local ? (relay.online(session.previewId) ? '/preview/' +
      ((role === 'guest' && session.guestPreviewId) || session.previewAccessId || session.previewId) + '/' : '') : session.url,
    local: session.local,
    mode: session.mode ?? 'client',
    notes: session.notes.map(note => store.canvas.reviewNote(note, roomId(session))),
    role,
    draftId: createHash('sha256').update(session[role]).digest('hex').slice(0, 32),
    ...(role === 'owner' ? { siteNoteVersion, guestOnline: !!presence.get(session.owner)?.clients, guest: session.guest ?? null, guestExpiresAt: session.guestExpiresAt,
      source: session.source, port: session.port, previewId: session.previewId, widgetId: session.local ? undefined : widgetId(session) } : {})
  };
}

function review(req, _res, next) {
  const session = store.find(req.params.key);
  if (!session) throw new ReviewError(404, 'This review link is invalid or is no longer available.');
  req.review = session;
  req.role = session.owner === req.params.key ? 'owner' : 'guest';
  next();
}

function developer(req, _res, next) {
  const key = /^Bearer ([\w-]+)$/i.exec(req.get('Authorization') || '')?.[1];
  const session = key && store.find(key);
  if (!session || session.owner !== key) throw new ReviewError(403, 'Use the developer review credential.');
  req.review = session;
  next();
}

const developerApi = owner => developerReview(store, owner, relay.online, broadcast,
  note => store.canvas.withMarkBounds(note, roomId(store.find(owner))));

app.disable('x-powered-by');
app.use((req, res, next) => {
  const originalUrl = req.url;
  req.url = stripNotebookPrefix(req.url);
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Content-Type-Options', 'nosniff');
  if (req.get('Origin') === 'null' && (req.method === 'GET' || req.method === 'HEAD') &&
      originalUrl !== req.url && /\.(?:js|mjs|css|svg)$/i.test(req.path)) {
    res.set('Access-Control-Allow-Origin', 'null');
  }
  next();
});
app.get('/preview/:id', (req, res, next) => {
  if (req.path.endsWith('/')) return next();
  res.set('Cache-Control', 'no-store');
  if (!store.findPreviewAccess(req.params.id)) return res.status(404).send('This preview link is invalid or no longer available.');
  res.redirect(307, '/preview/' + encodeURIComponent(req.params.id) + '/' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));
});
app.get(['/preview/:id/__sitenote/preview-hook.js', '/preview/:id/__scopeshield/preview-hook.js'], (req, res) => {
  res.set('Cache-Control', 'no-store');
  const session = store.findPreviewAccess(req.params.id);
  if (!session) return res.sendStatus(404);
  if (!relay.online(session.previewId)) return res.sendStatus(503);
  if (req.get('Origin') === 'null') res.set('Access-Control-Allow-Origin', 'null');
  res.type('js').send(previewHook);
});
const browserBuild = (entry, format) => require('esbuild').buildSync({
  entryPoints: [path.join(publicDir, entry)], bundle: true, platform: 'browser', format, write: false, loader: { '.wasm': 'binary' }
}).outputFiles[0].text;
const webpEncoder = browserBuild('../src/webp-encoder.js', 'esm');
app.get('/webp-encoder.js', (_req, res) => {
  res.set('Content-Security-Policy', "default-src 'none'; script-src 'wasm-unsafe-eval'");
  res.type('js').send(webpEncoder);
});
const domSnapshot = browserBuild('dom-snapshot.js', 'esm');
const previewHook = browserBuild('preview-hook.js', 'iife');
const widgetBundle = browserBuild('sitenote-widget.js', 'iife');
app.get('/sitenote-widget.js', (_req, res) => res.type('js').send(widgetBundle));
app.get('/preview/:id/__sitenote/dom-snapshot.js', (req, res) => {
  const session = store.findPreviewAccess(req.params.id);
  const opaque = req.get('Origin') === 'null';
  res.set('Cache-Control', 'no-store');
  if (opaque) res.set('Access-Control-Allow-Origin', 'null');
  if (!session) return res.sendStatus(404);
  if (!relay.online(session.previewId)) return res.sendStatus(503);
  if (!opaque) return res.sendStatus(404);
  res.type('js').send(domSnapshot);
});
app.all('/preview/:id{/*path}', relay.admit,
  express.raw({ type: () => true, limit: '4mb', inflate: false }), relay.preview);

app.options('/api/widget/:id/notes', (req, res) => {
  const origin = req.get('Origin');
  if (!origin || !/^https:\/\//.test(origin)) throw new ReviewError(403, 'Use an HTTPS staging origin.');
  res.vary('Origin').set('Access-Control-Allow-Origin', origin)
    .set('Access-Control-Allow-Headers', 'Authorization, Content-Type')
    .set('Access-Control-Allow-Methods', 'POST').sendStatus(204);
});
app.post('/api/widget/:id/notes', (req, res, next) => {
  const origin = req.get('Origin');
  if (origin && /^https:\/\//.test(origin)) res.vary('Origin').set('Access-Control-Allow-Origin', origin);
  const key = /^Bearer ([\w-]{24})$/.exec(req.get('Authorization') || '')?.[1];
  const session = key && store.find(key);
  if (!session || session.local || key !== session.guest || widgetId(session) !== req.params.id ||
      new URL(session.url).origin !== origin) throw new ReviewError(403, 'Use the current widget invitation on the configured staging site.');
  req.review = session;
  next();
}, express.json({ limit: '1200kb' }), (req, res) => {
  if (!req.body || Array.isArray(req.body)) throw new ReviewError(400, 'Send a valid JSON request.');
  if (store.find(req.review.guest) !== req.review) throw new ReviewError(409, 'The review changed. Try again.');
  const result = store.add(req.review, 'guest', req.body, { widget: true });
  if (result.session) clearGuestDrafts(req.review);
  respond(res, result);
});

app.use((req, res, next) => {
  res.set('Content-Security-Policy', "default-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'");
  res.set('Cache-Control', 'no-store');
  if (req.method === 'POST' || req.method === 'DELETE') {
    const origin = req.get('Origin');
    if (origin && !sameHost(origin, req)) throw new ReviewError(403, 'Open the notebook directly to make changes.');
  }
  next();
});

function sameHost(origin, request) {
  try { return new URL(origin).host === request.headers.host; } catch { return false; }
}

const bridgeBundle = require('esbuild').buildSync({
  entryPoints: [path.join(publicDir, 'bridge.js')], bundle: true, platform: 'node', format: 'cjs', write: false,
  define: require('./scripts/bridge-defines.cjs').bridgeDefines()
}).outputFiles[0].text;
app.get('/bridge.js', (_req, res) => res.type('js').send(bridgeBundle));

app.all('/mcp', (req, res, next) => {
  const origin = req.get('Origin');
  if (origin !== undefined && !sameHost(origin, req)) throw new ReviewError(403, 'Connect from the SiteNote origin or a native MCP client.');
  const key = mcpCredential(req.get('Authorization'), req.query.token);
  const session = store.find(key);
  if (!session || session.owner !== key) {
    res.set('WWW-Authenticate', 'Bearer');
    throw new ReviewError(401, 'Use the notebook owner key to connect to this local MCP server.');
  }
  if (req.method !== 'POST') return res.set('Allow', 'POST').sendStatus(405);
  req.review = session;
  next();
}, express.json({ limit: '16kb', inflate: false }), async (req, res) => {
  const server = createReviewMcp(developerApi(req.review.owner));
  const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
  } finally { await server.close(); }
});

app.use('/api', express.json({ limit: '1200kb' }), (req, _res, next) => {
  if ((req.method === 'POST' || req.method === 'DELETE') && (!req.body || Array.isArray(req.body) || typeof req.body !== 'object')) {
    throw new ReviewError(400, 'Send a valid JSON request.');
  }
  next();
});
app.get('/api/auth/config', (_req, res) => res.json({ mode: 'local' }));
app.get('/api/notebooks', (_req, res) => res.json({ notebooks: [], storage: 'browser' }));
app.post('/api/sessions', (req, res) => {
  if (req.get('Authorization')?.startsWith('Bearer sn_agent_')) {
    throw Object.assign(new ReviewError(403, 'This local server does not support hosted personal API tokens.'), {
      code: 'INVALID_TOKEN_TYPE', hint: 'Connect to the account’s hosted /mcp endpoint to use create_notebook.'
    });
  }
  res.json(store.create(creationInput(req.body, req.get('Host'))));
});
const mcpScript = path.join(__dirname, 'mcp-server.js');
let mcpBundle;
app.get('/api/rooms/:roomId/snapshots/:snapshotId', (req, res) => {
  const key = /^Bearer ([\w-]+)$/i.exec(req.get('Authorization') || '')?.[1];
  const session = store.find(key);
  const image = session && roomId(session) === req.params.roomId && store.snapshotBytes(session, req.params.snapshotId);
  if (!image) throw new ReviewError(404, 'This snapshot could not be found.');
  res.type('webp').send(Buffer.from(image));
});
app.get('/api/session/:key', review, (req, res) => res.json(view(req.review, req.role)));
app.get('/api/session/:key/canvas', review, (req, res) => {
  const { route } = req.query;
  if (route !== undefined && !validRoute(route)) throw new ReviewError(400, 'Invalid preview route.');
  res.set('Cache-Control', 'no-store').json({
    shapes: store.canvas.list(route === undefined ? undefined : routePath(route), roomId(req.review))
  });
});
app.get('/api/session/:key/mcp-launcher', review, (req, res) => {
  if (req.role !== 'owner') throw new ReviewError(403, 'Use the developer review link to get the MCP launcher.');
  mcpBundle ??= require('esbuild').buildSync({ entryPoints: [mcpScript], bundle: true, platform: 'node',
    target: 'node22', format: 'cjs', write: false, minify: true }).outputFiles[0].text;
  res.attachment('sitenote-mcp.cjs').type('application/octet-stream').send(mcpBundle);
});
function respond(res, result) {
  if (result.session) broadcast(result.session);
  res.json({ note: publicNote(result.note), replayed: !!result.replayed });
}
async function respondAi(req, res, result) {
  if (result.session) broadcast(result.session);
  const { owner } = req.review;
  const { note } = result;
  const key = JSON.stringify([owner, note.id, note.aiRequestId]);
  let pending = aiHandoffs.get(key);
  if (!pending && !result.replayed) {
    pending = notifyOpenCode(owner, note.id).then(delivery => {
      if (delivery !== 'accepted') return { delivery, note };
      const accepted = store.acceptAi(owner, note.id, note.aiRequestId);
      if (!accepted.note) throw new ReviewError(404, 'This review note was deleted.');
      if (accepted.session) broadcast(accepted.session);
      return { delivery, note: accepted.note };
    }).finally(() => aiHandoffs.delete(key));
    aiHandoffs.set(key, pending);
  }
  const handoff = pending ? await pending : { note, delivery: note.aiAcceptedAt ? 'accepted' : 'queued' };
  res.json({ note: publicNote(handoff.note), replayed: !!result.replayed, delivery: handoff.delivery });
}
app.post('/api/session/:key/notes', review, (req, res) => {
  const sessionId = req.get('X-Review-Session');
  const reviewSessionId = /^[a-f0-9-]{36}$/i.test(sessionId || '') ? sessionId : undefined;
  const save = (hasCanvasSketch, canvasMarks) => store.add(req.review, req.role, req.body, { reviewSessionId, hasCanvasSketch, canvasMarks });
  if (req.body.canvas_ops !== undefined && req.get('Origin') && !sameHost(req.get('Origin'), req)) {
    throw new ReviewError(403, 'Open the notebook directly to make changes.');
  }
  const result = req.body.canvas_ops === undefined ? save() :
    store.canvas.commit(req.body, req.review, req.role, reviewSessionId, save, roomId(req.review));
  if (req.role === 'guest' && result.session) clearGuestDrafts(req.review);
  if (req.role === 'owner' && req.body.sendToAi === true) return respondAi(req, res, result);
  respond(res, result);
});
app.post('/api/session/:key/notes/:id/replies', review, (req, res) => respond(res, store.addReply(req.review, req.role, req.params.id, req.body)));
app.post('/api/session/:key/notes/:id/before', review, (req, res) => respond(res, store.attachBefore(req.review, req.role, req.params.id, req.body)));
app.get('/api/session/:key/notes/:id/sketch', review, (req, res) => {
  const note = req.review.notes.find(item => item.id === req.params.id);
  const shapes = store.canvas.noteSketch(note, roomId(req.review));
  if (!shapes) throw new ReviewError(404, 'This note has no saved drawing.');
  res.set('Cache-Control', 'private, no-store').json({ shapes });
});
app.post('/api/session/:key/notes/:id/ai', review, (req, res) => {
  if (req.role !== 'owner') throw new ReviewError(403, 'Only the developer can queue a note for AI.');
  return respondAi(req, res, store.requestAi(req.review, req.params.id, req.body));
});
app.post('/api/session/:key/notes/:id', review, (req, res) => respond(res, store.transition(req.review, req.role, req.params.id, req.body)));
app.delete('/api/session/:key/notes/:id', review, (req, res) => {
  const { review: session, role } = req;
  const id = req.params.id;
  const version = req.body?.version;
  const next = store.transactionSync(() => {
    const note = session.notes.find(item => item.id === id);
    if (note && note.version === version && (role === 'owner' || note.role === 'guest')) {
      store.canvas.removeNote(note, session.notes, roomId(session));
    }
    return store.deleteNote(session, id, version, role);
  });
  if (next) broadcast(next);
  res.json({ deleted: true });
});
app.post('/api/session/:key/client-access', review, (req, res) => {
  if (req.role !== 'owner') throw new ReviewError(403, 'Only the developer can change access.');
  const next = store.setClientAccess(req.review, req.body.action, req.body.guest, req.body.expiresInDays);
  if (next !== req.review) {
    if (!next.guest) {
      for (const client of wss.clients) {
        if (client.reviewId === next.owner && client.role === 'guest') client.close(4003, 'Client access ended');
      }
    }
    broadcast(next, undefined, 'owner');
  }
  res.json({ guest: next.guest, guestExpiresAt: next.guestExpiresAt });
});
app.get('/api/dev/bridge', developer, (req, res) => {
  if (!req.review.local) throw new ReviewError(400, 'Choose a localhost or file preview to start a bridge.');
  res.json({ role: 'owner', previewId: req.review.previewId, owner_key: req.review.owner });
});
app.get('/api/dev/review', developer, (req, res) => res.json(developerApi(req.review.owner).review()));
app.get('/api/dev/notes/:id', developer, (req, res) => res.json(developerApi(req.review.owner).note(req.params.id)));
app.get('/api/dev/notes/:id/snapshot/:type', developer, (req, res) => res.json(developerApi(req.review.owner).snapshot(req.params.id, req.params.type)));
app.post('/api/dev/notes/:id/fix', developer, (req, res) => res.json(developerApi(req.review.owner).fix(req.params.id, req.body)));
for (const action of ['claim', 'release', 'reply']) {
  app.post('/api/dev/notes/:id/' + action, developer, (req, res) =>
    res.json(developerApi(req.review.owner)[action](req.params.id, req.body)));
}
app.get('/api/session/:key/packet', review, async (req, res) => {
  if (req.role !== 'owner') throw new ReviewError(403, 'Use the developer review link to download a packet.');
  const session = req.review;
  const version = packetVersion(session);
  const automatic = req.query.version !== undefined;
  if (automatic && (!version || req.query.version !== version || session.downloadedPacket === version ||
      presence.get(session.owner)?.clients || packetTransfers.has(session.owner))) return res.sendStatus(204);
  if (req.method === 'HEAD') return res.type('zip').end();
  if (packetTransfers.has(session.owner) || packetTransfers.size >= 2) {
    throw new ReviewError(429, 'Feedback packet export is busy. Try again.');
  }
  const controller = new AbortController();
  res.once('close', () => controller.abort());
  packetTransfers.add(session.owner);
  try {
    res.attachment('sitenote-feedback' + (version ? '-' + version.slice(0, 10) : '') + '.zip');
    await pipeline(packetZip(session, version), res);
    if (version) store.recordPacket(session.owner, version);
  } catch (error) {
    if (!controller.signal.aborted || res.writableFinished) console.error('Feedback packet export failed', error.code || error.name);
    if (!res.headersSent && !res.destroyed) throw error;
  } finally { packetTransfers.delete(session.owner); }
});
app.get(['/', '/index.html', '/workspace', '/legacy', '/r/:key', '/owner/:key'], async (req, res) => {
  if (workspaceDemo(new URL(req.url, 'http://localhost'))) {
    return res.sendFile(path.join(publicDir, 'sample-review', 'index.html'));
  }
  const html = await readFile(appShell, 'utf8');
  res.set('Content-Security-Policy', preloaderCsp(res.get('Content-Security-Policy'), preloaderHashes(html)));
  res.type('html').end(req.method === 'HEAD' ? undefined : html);
});
app.use(express.static(publicDir, { extensions: ['html'] }));
app.use((req, res, next) => {
  if (['GET', 'HEAD'].includes(req.method) &&
      !/^\/(?:api|preview|relay|live|__sitenote_notebook|__scopeshield_notebook)(?:\/|$)/.test(req.path) &&
      req.accepts(['html', 'json']) === 'html') {
    return res.status(404).sendFile(path.join(publicDir, '404.html'));
  }
  next(new ReviewError(404, 'This page could not be found.'));
});
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status || 500;
  const message = error instanceof ReviewError ? error.message
    : status === 413 ? (req.path.startsWith('/preview/') ? 'The preview request exceeds 4 MiB.' : 'The attachment or drawing is too large.')
    : status === 415 ? 'This request encoding is unsupported.'
    : status === 400 ? 'The request is invalid.'
    : status === 404 ? 'The requested file could not be found.'
    : 'SiteNote could not complete this request. Try again.';
  res.set('Cache-Control', 'no-store').status(status).json(errorPayload(status, message, error instanceof ReviewError ? error : {}));
});

const port = process.env.PORT || 3000;
const server = app.listen(port, error => {
  if (error) {
    console.error(error.code === 'EADDRINUSE' ?
      'SiteNote could not start because port ' + port + ' is already in use. Set PORT to a free port.' :
      'SiteNote could not start: ' + error.message);
    process.exitCode = 1;
    return;
  }
  console.log('SiteNote listening on ' + server.address().port);
});
server.requestTimeout = 30000;
server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return socket.destroy(); }
  const pathname = stripNotebookPrefix(url.pathname);
  const match = /^\/relay\/([\w-]+)$/.exec(pathname);
  if (match) return relay.upgrade(req, socket, head, match[1]);
  if (pathname === '/live') {
    const key = url.searchParams.get('key');
    const session = store.find(key);
    if (!session || (req.headers.origin && !sameHost(req.headers.origin, req))) {
      return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    }
    return wss.handleUpgrade(req, socket, head, client => {
      subscribe(client, session, session.owner === key ? 'owner' : 'guest');
    });
  }
  socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
});
setInterval(() => {
  for (const client of wss.clients) {
    if (client.role === 'guest' && !store.find(client.guestKey)) client.close(4003, 'Client access ended');
    else if (!client.alive) client.terminate();
    else if (client.readyState === WebSocket.OPEN) {
      client.alive = false;
      client.ping();
    }
  }
}, 15000).unref();
