const express = require('express');
const { createRelay } = require('./relay');
const { openStore, publicNote, ReviewError } = require('./review-store');
const { WebSocketServer, WebSocket } = require('ws');
const { createHash } = require('node:crypto');
const { isIP } = require('node:net');
const path = require('node:path');

const app = express();
const file = process.env.DATA_FILE || path.join(__dirname, 'data.json');
const store = openStore(file);
const publicDir = path.join(__dirname, 'public');
const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 });
const relay = createRelay({ findPreview: store.findPreview, viewChanged: broadcast });

function broadcast(session) {
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN && client.reviewId === session.owner) {
      if (client.bufferedAmount > 65536) client.terminate();
      else client.send('{"type":"changed"}', error => { if (error) client.terminate(); });
    }
  }
}

function view(session, role) {
  return {
    name: session.name,
    url: session.local ? (relay.online(session.previewId) ? '/preview/' + session.previewId + '/' : '') : session.url,
    local: session.local,
    notes: session.notes.map(publicNote),
    role,
    draftId: createHash('sha256').update(session[role]).digest('hex').slice(0, 32),
    ...(role === 'owner' ? { guest: session.guest, port: session.port, previewId: session.previewId } : {})
  };
}

function review(req, _res, next) {
  const session = store.find(req.params.key);
  if (!session) throw new ReviewError(404, 'This review link is invalid or is no longer available.');
  req.review = session;
  req.role = session.owner === req.params.key ? 'owner' : 'guest';
  next();
}

function publicUrl(value, host) {
  try {
    if (typeof value !== 'string' || value.length > 2048) throw Error();
    const parsed = new URL(value.trim());
    const hostname = parsed.hostname.replace(/\.$/, '');
    const ip = isIP(hostname.replace(/^\[|\]$/g, ''));
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.host === host ||
        (!ip && (!hostname.includes('.') || /\.(?:localhost|local|internal|test|invalid|example|home\.arpa)$/.test(hostname)))) throw Error();
    if (ip === 4) {
      const [a, b, c] = hostname.split('.').map(Number);
      if ([0, 10, 127].includes(a) || a >= 224 || (a === 169 && b === 254) ||
          (a === 192 && [0, 168].includes(b)) || (a === 198 && [18, 19].includes(b)) ||
          (a === 100 && b >= 64 && b <= 127) || (a === 172 && b >= 16 && b <= 31) ||
          (a === 198 && b === 51 && c === 100) || (a === 203 && b === 0 && c === 113)) throw Error();
    }
    if (ip === 6 && (!/^\[[23]/.test(hostname) || /^\[2001:db8(?::|\])/.test(hostname))) throw Error();
    return parsed.href;
  } catch {
    throw new ReviewError(400, 'Enter a public HTTPS preview URL without a username or password.');
  }
}

app.disable('x-powered-by');
app.use((_req, res, next) => {
  res.set('Referrer-Policy', 'no-referrer');
  res.set('X-Content-Type-Options', 'nosniff');
  next();
});
app.get('/preview/:id', (req, res, next) => {
  if (req.path.endsWith('/')) return next();
  res.set('Cache-Control', 'no-store');
  res.redirect(307, '/preview/' + encodeURIComponent(req.params.id) + '/' + (req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : ''));
});
app.get('/preview/:id/__scopeshield/preview-hook.js', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!relay.online(req.params.id)) return res.sendStatus(503);
  if (req.get('Origin') === 'null') res.set('Access-Control-Allow-Origin', 'null');
  res.sendFile(path.join(publicDir, 'preview-hook.js'));
});
app.all(['/preview/:id/*path', '/preview/:id/'], relay.admit,
  express.raw({ type: () => true, limit: '4mb', inflate: false }), relay.preview);

app.use((req, res, next) => {
  const prefix = '/__scopeshield_notebook';
  if (req.url.startsWith(prefix + '/')) req.url = req.url.slice(prefix.length);
  res.set('Content-Security-Policy', "default-src 'self'; style-src 'self'; img-src 'self' blob: data:; media-src 'self' blob:; frame-src 'self' https:; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; form-action 'self'");
  res.set('Cache-Control', 'no-store');
  if (req.method === 'POST') {
    const origin = req.get('Origin');
    if (origin && !sameHost(origin, req)) throw new ReviewError(403, 'Open the notebook directly to make changes.');
  }
  next();
});

function sameHost(origin, request) {
  try { return new URL(origin).host === request.headers.host; } catch { return false; }
}

const bridgeBundle = require('esbuild').buildSync({
  entryPoints: [path.join(publicDir, 'bridge.js')], bundle: true, platform: 'node', format: 'cjs', write: false
}).outputFiles[0].text;
app.get('/bridge.js', (_req, res) => res.type('js').send(bridgeBundle));

app.use('/api', express.json({ limit: '1200kb' }), (req, _res, next) => {
  if (req.method === 'POST' && (!req.body || Array.isArray(req.body) || typeof req.body !== 'object')) {
    throw new ReviewError(400, 'Send a valid JSON request.');
  }
  next();
});
app.post('/api/sessions', (req, res) => {
  const name = typeof req.body.name === 'string' ? req.body.name.trim() : '';
  if (!name || name.length > 80) throw new ReviewError(400, 'Enter a project name between 1 and 80 characters.');
  const source = req.body.source ?? (req.body.url ? 'url' : 'local');
  if (!['url', 'local'].includes(source)) throw new ReviewError(400, 'Choose a preview source.');
  const url = source === 'url' ? publicUrl(req.body.url, req.get('Host')) : '';
  const port = source === 'local' ? (req.body.port ?? 8000) : undefined;
  if (source === 'local' && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    throw new ReviewError(400, 'Enter a local port between 1 and 65535.');
  }
  res.json(store.create({ name, url, port, operationId: req.body.operationId }));
});
app.get('/api/session/:key', review, (req, res) => res.json(view(req.review, req.role)));
app.get('/api/session/:key/snapshots/:id', review, (req, res, next) => {
  const image = store.snapshotPath(req.review, req.params.id);
  if (!image) throw new ReviewError(404, 'This snapshot could not be found.');
  res.type('webp').set('Cache-Control', 'private, max-age=3600, immutable');
  res.sendFile(image, { cacheControl: false }, error => { if (error) next(error); });
});
function respond(res, result) {
  if (result.session) broadcast(result.session);
  res.json({ note: publicNote(result.note), replayed: !!result.replayed });
}
app.post('/api/session/:key/notes', review, (req, res) => respond(res, store.add(req.review, req.role, req.body)));
app.post('/api/session/:key/notes/:id', review, (req, res) => respond(res, store.transition(req.review, req.role, req.params.id, req.body)));
app.get(['/r/:key', '/owner/:key'], (_req, res) => res.sendFile(path.join(publicDir, 'index.html')));
app.use(express.static(publicDir));
app.use((_req, _res, next) => next(new ReviewError(404, 'This page could not be found.')));
app.use((error, req, res, next) => {
  if (res.headersSent) return next(error);
  const status = error.status || 500;
  const message = error instanceof ReviewError ? error.message
    : status === 413 ? (req.path.startsWith('/preview/') ? 'The preview request exceeds 4 MiB.' : 'The attachment or drawing is too large.')
    : status === 415 ? 'This request encoding is unsupported.'
    : status === 400 ? 'The request is invalid.'
    : status === 404 ? 'The requested file could not be found.'
    : 'ScopeShield could not complete this request. Try again.';
  res.set('Cache-Control', 'no-store').status(status).json({ error: message, note: error.note });
});

const port = process.env.PORT || 3000;
const server = app.listen(port, () => console.log('ScopeShield listening on ' + port));
server.requestTimeout = 30000;
server.on('upgrade', (req, socket, head) => {
  let url;
  try { url = new URL(req.url, 'http://localhost'); } catch { return socket.destroy(); }
  const match = /^\/relay\/([\w-]+)$/.exec(url.pathname);
  if (match) return relay.upgrade(req, socket, head, match[1]);
  if (['/live', '/__scopeshield_notebook/live'].includes(url.pathname)) {
    const key = url.searchParams.get('key');
    const session = store.find(key);
    if (!session || (req.headers.origin && !sameHost(req.headers.origin, req))) {
      return socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    }
    return wss.handleUpgrade(req, socket, head, client => {
      client.reviewId = session.owner;
      client.alive = true;
      client.on('error', () => client.terminate());
      client.on('message', () => client.close(1008));
      client.on('pong', () => { client.alive = true; });
      client.send('{"type":"ready"}');
    });
  }
  socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
});
setInterval(() => {
  for (const client of wss.clients) {
    if (!client.alive) client.terminate();
    else if (client.readyState === WebSocket.OPEN) {
      client.alive = false;
      client.ping();
    }
  }
}, 15000).unref();
