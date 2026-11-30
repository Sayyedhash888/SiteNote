const { randomUUID } = require('node:crypto');
const { lookup } = require('node:dns/promises');
const https = require('node:https');
const { Readable, pipeline } = require('node:stream');
const { createBrotliDecompress, createUnzip } = require('node:zlib');
const { WebSocketServer, WebSocket } = require('ws');
const { resolveUpstream } = require('./upstream-url');
const { livePreview } = require('./live-preview');

async function fetchLiveUpstream(target, { method, headers, signal }) {
  let resolved;
  try { resolved = await resolveUpstream(target, lookup); }
  catch (error) {
    if (error.code) throw error;
    return { status: 400, headers: new Headers(), body: null };
  }
  const { url, addresses } = resolved;
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method, headers, signal, agent: false,
      lookup(_host, options, callback) {
        const { address, family } = addresses[0];
        if (options.all) callback(null, addresses);
        else callback(null, address, family);
      }
    }, response => {
      const encoding = response.headers['content-encoding'];
      const decoder = method === 'HEAD' ? null : encoding === 'br' ? createBrotliDecompress() :
        ['gzip', 'deflate'].includes(encoding) ? createUnzip() : null;
      if (decoder) pipeline(response, decoder, () => {});
      resolve({ status: response.statusCode, headers: new Headers(response.headers), body: Readable.toWeb(decoder ?? response) });
    });
    request.on('error', reject);
    request.end();
  });
}

const maxResponse = 16 * 1024 * 1024;
const requestHeaders = ['accept', 'accept-language', 'content-type', 'range', 'if-range', 'user-agent'];
const responseHeaders = ['content-type', 'content-language', 'content-range', 'accept-ranges',
  'content-disposition', 'content-security-policy', 'content-security-policy-report-only', 'location'];

function createRelay({ findPreview, findPreviewAccess, viewChanged }) {
  let liveActive = 0;
  const sockets = new WebSocketServer({ noServer: true, maxPayload: Math.ceil(maxResponse * 4 / 3) + 65536 });
  const bridges = new Map();

  sockets.on('connection', (socket, session) => {
    const previous = bridges.get(session.previewId);
    const bridge = { socket, pending: new Map(), active: 0, alive: true };
    bridges.set(session.previewId, bridge);
    previous?.socket.close(1000, 'Bridge replaced');
    socket.on('error', () => socket.terminate());
    socket.on('pong', () => { bridge.alive = true; });
    socket.on('message', message => {
      try {
        const reply = JSON.parse(message);
        bridge.pending.get(reply.id)?.(reply);
      } catch {
        socket.close(1003, 'Invalid relay response');
      }
    });
    socket.on('close', () => {
      for (const complete of bridge.pending.values()) complete();
      if (bridges.get(session.previewId) !== bridge) return;
      bridges.delete(session.previewId);
      viewChanged(session);
    });
    socket.send(JSON.stringify({ type: 'ready' }));
    viewChanged(session);
  });

  const heartbeat = setInterval(() => {
    for (const bridge of bridges.values()) {
      if (!bridge.alive) bridge.socket.terminate();
      else {
        bridge.alive = false;
        bridge.socket.ping();
      }
    }
  }, 15000);
  heartbeat.unref();

  function upgrade(request, socket, head, id) {
    const session = findPreview(id);
    if (!session ||
        request.headers.authorization !== 'Bearer ' + session.owner) {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      return;
    }
    sockets.handleUpgrade(request, socket, head, ws => sockets.emit('connection', ws, session));
  }

  function admit(req, res, next) {
    const session = findPreviewAccess(req.params.id);
    const bridge = bridges.get(session?.previewId);
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    res.set('X-Content-Type-Options', 'nosniff');
    if (req.get('Origin') === 'null') {
      res.set('Access-Control-Allow-Origin', 'null');
      res.set('Access-Control-Allow-Methods', 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS');
      res.set('Access-Control-Allow-Headers', 'Content-Type, Range');
    }
    if (!session) return res.sendStatus(404);
    if (session.local && (!bridge || bridge.socket.readyState !== WebSocket.OPEN)) return res.status(503).send('Preview bridge is offline.');
    if (req.get('Origin') === 'null' && req.method === 'OPTIONS' && req.get('Access-Control-Request-Method')) {
      return res.sendStatus(204);
    }
    const path = req.url.slice(('/preview/' + req.params.id).length);
    if (!/^\/(?![\/\\])/.test(path)) return res.sendStatus(400);
    req.previewPath = path;
    if (!session.local && session.url) return next();
    if (bridge.active >= 32 || bridge.socket.bufferedAmount > 8 * 1024 * 1024) {
      return res.status(429).send('Preview bridge is busy.');
    }
    bridge.active++;
    res.once('close', () => { bridge.active--; });
    req.previewBridge = bridge;
    next();
  }

  async function preview(req, res) {
    const session = findPreviewAccess(req.params.id);
    if (!session) return res.sendStatus(404);
    if (!session.local && session.url) {
      if (liveActive >= 32) return res.status(429).send('Preview is busy.');
      liveActive++;
      const abort = new AbortController();
      const disconnect = () => abort.abort();
      res.once('close', disconnect);
      try {
        const protocol = req.get('X-Forwarded-Proto')?.split(',')[0].trim() === 'https' ? 'https' : req.protocol;
        const origin = new URL(protocol + '://' + req.get('Host')).origin;
        const query = req.previewPath.indexOf('?');
        const { body, status, headers } = await livePreview({
          session, origin, prefix: '/preview/' + req.params.id,
          path: query < 0 ? req.previewPath : req.previewPath.slice(0, query),
          query: query < 0 ? '' : req.previewPath.slice(query),
          method: req.method, header: name => req.get(name),
          signal: AbortSignal.any([abort.signal, AbortSignal.timeout(20000)]), fetchUpstream: fetchLiveUpstream
        });
        if (res.destroyed) return;
        if (!findPreviewAccess(req.params.id)) return res.sendStatus(404);
        res.set(headers).status(status).end(body ?? undefined);
      } finally {
        res.off('close', disconnect);
        liveActive--;
      }
      return;
    }
    const bridge = req.previewBridge;
    if (bridge.socket.readyState !== WebSocket.OPEN) return res.status(503).send('Preview bridge is offline.');
    const id = randomUUID();
    const prefix = '/preview/' + req.params.id;
    function cleanup() {
      clearTimeout(timer);
      bridge.pending.delete(id);
      res.off('close', cancel);
    }
    function cancel() {
      cleanup();
      if (bridge.socket.readyState === WebSocket.OPEN) bridge.socket.send(JSON.stringify({ type: 'cancel', id }), () => {});
    }
    const timer = setTimeout(() => {
      cancel();
      res.status(504).send('Preview request timed out.');
    }, 20000);
    res.once('close', cancel);
    bridge.pending.set(id, reply => {
      cleanup();
      if (!findPreviewAccess(req.params.id)) return res.sendStatus(404);
      if (!reply) return res.status(502).send('Preview bridge disconnected.');
      try {
        if (!Number.isInteger(reply.status) || reply.status < 200 || reply.status > 599 ||
            typeof reply.body !== 'string' || reply.body.length > Math.ceil(maxResponse * 4 / 3) + 4) {
          throw new Error('Invalid relay response');
        }
        for (const name of responseHeaders) {
          const value = reply.headers?.[name];
          if (typeof value === 'string') res.set(name, value);
        }
        // The preview runs with an opaque origin, including when opened in its own tab.
        res.append('Content-Security-Policy', "sandbox allow-scripts allow-forms; frame-ancestors 'self'");
        let body = Buffer.from(reply.body, 'base64');
        if (body.length > maxResponse) throw new Error('Preview response is too large');
        if (reply.status === 502 && reply.upstreamError === true &&
            ['iframe', 'document'].includes(req.get('Sec-Fetch-Dest'))) {
          const reason = body.toString('utf8').slice(0, 500).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
          body = Buffer.from('<!doctype html><html lang="en" data-preview-error><meta charset="utf-8">' +
            '<meta name="viewport" content="width=device-width,initial-scale=1">' +
            '<title>Local site unavailable</title><h1>Local site unavailable</h1><p>' + reason + '</p>' +
            '<p>Check that the local app is running, then reload the preview.</p><script src="' + prefix +
            '/__sitenote/preview-hook.js"></script></html>');
          res.type('html');
        }
        res.status(reply.status);
        if (req.method === 'HEAD' || reply.status === 204 || reply.status === 304) return res.end();
        res.set('Content-Length', String(body.length));
        res.end(body);
      } catch {
        if (!res.headersSent) {
          for (const name of responseHeaders) res.removeHeader(name);
          res.status(502).send('Invalid response from preview bridge.');
        }
      }
    });
    const headers = Object.fromEntries(requestHeaders.filter(name => req.headers[name]).map(name => [name, req.headers[name]]));
    bridge.socket.send(JSON.stringify({
      type: 'request', id, previewAccessId: req.params.id, method: req.method, path: req.previewPath, headers, body: req.body?.toString('base64') || ''
    }), error => { if (error) bridge.pending.get(id)?.(); });
  }

  return { upgrade, admit, preview, online: id => bridges.get(id)?.socket.readyState === WebSocket.OPEN };
}

module.exports = { createRelay };
