import { ReviewError } from '../review-model.js';
import { previewErrorPage } from '../preview-error.js';
import { readPreviewCookies, scopePreviewCookies } from '../preview-cookies.js';
import { scopedPreviewLocation, stripFrameAncestors } from '../preview-navigation.js';
import domSnapshot from './bundles/dom-snapshot.bundle.txt';
import previewHook from './bundles/preview-hook.bundle.txt';
import { previewRequestLimit, previewSizeError, privateHeaders, readBytes } from './worker-http.js';
import { hmrTarget, hmrMaxFrame, hmrMaxChannels } from '../bridge-hmr.js';

const maxResponse = 16 * 1024 * 1024;
const requestHeaders = ['accept', 'accept-language', 'content-type', 'range', 'if-range', 'user-agent'];
const responseHeaders = ['content-type', 'content-language', 'content-range', 'accept-ranges',
  'content-disposition', 'content-security-policy', 'content-security-policy-report-only', 'location'];

export class PreviewRelay {
  pending = new Map();
  hmr = new Map();
  active = 0;

  constructor(room) { this.room = room; }

  get bridge() {
    return this.room.sockets('bridge').find(ws => ws.readyState === WebSocket.OPEN);
  }

  hmrReady(bridge = this.bridge) {
    return !this.room.temporary && bridge?.deserializeAttachment()?.hmr === true;
  }

  ownerHmr(access, session) {
    return !!session?.notebook && access === (session.previewAccessId || session.previewId) &&
      (!session.guest || (!!session.guestPreviewId && access !== session.guestPreviewId));
  }

  stopHmr(id, notify = true) {
    const channel = this.hmr.get(id);
    if (!channel) return;
    this.hmr.delete(id);
    channel.settle(false);
    if (notify) this.room.send(channel.bridge, JSON.stringify({ type: 'hmr-close', id }));
    try { channel.socket.close(1000, 'Development channel closed'); } catch {}
  }

  async upgradeHmr(request, access) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const protocol = request.headers.get('Sec-WebSocket-Protocol') || undefined;
    const paths = url.searchParams.getAll('path');
    const path = paths.length === 1 && hmrTarget(paths[0], protocol);
    const session = this.room.store.findPreviewAccess(access);
    const bridge = this.bridge;
    if (request.method !== 'GET' || request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
      return new Response(null, { status: 426, headers: privateHeaders });
    }
    if (!path || (origin !== null && origin !== 'null' && origin !== url.origin) || !this.ownerHmr(access, session)) {
      return new Response(null, { status: 404, headers: privateHeaders });
    }
    if (!bridge || !this.hmrReady(bridge)) return new Response(null, { status: 503, headers: privateHeaders });
    if (this.hmr.size >= hmrMaxChannels) {
      return new Response(null, { status: 429, headers: { ...privateHeaders, 'Retry-After': '1' } });
    }
    const [client, socket] = Object.values(new WebSocketPair());
    socket.accept();
    const id = crypto.randomUUID();
    const ready = new Promise(resolve => {
      const timer = setTimeout(() => this.stopHmr(id), 5000);
      this.hmr.set(id, { socket, bridge, access, protocol, opened: false, window: 0, bytes: 0, frames: 0,
        settle(ok) { clearTimeout(timer); resolve(ok); } });
    });
    socket.addEventListener('close', () => this.stopHmr(id));
    socket.addEventListener('error', () => this.stopHmr(id));
    socket.addEventListener('message', event => {
      const channel = this.hmr.get(id);
      if (!channel?.opened || !this.ownerHmr(access, this.room.store.findPreviewAccess(access)) ||
          !this.hmrBudget(channel, event.data) || !this.room.send(bridge, JSON.stringify({ type: 'hmr-data', id, data: event.data }))) {
        this.stopHmr(id);
      }
    });
    if (!this.room.send(bridge, JSON.stringify({ type: 'hmr-open', id, path, protocol }))) this.stopHmr(id);
    if (!(await ready) || !this.ownerHmr(access, this.room.store.findPreviewAccess(access))) {
      this.stopHmr(id);
      return new Response(null, { status: 502, headers: privateHeaders });
    }
    return new Response(null, { status: 101, webSocket: client,
      headers: { ...privateHeaders, ...(protocol ? { 'Sec-WebSocket-Protocol': protocol } : {}) } });
  }

  hmrBudget(channel, data) {
    if (typeof data !== 'string') return false;
    const bytes = Buffer.byteLength(data);
    if (bytes > hmrMaxFrame) return false;
    const now = Date.now();
    if (now - channel.window >= 10_000) Object.assign(channel, { window: now, bytes: 0, frames: 0 });
    channel.bytes += bytes;
    return ++channel.frames <= 256 && channel.bytes <= 2 * 1024 * 1024;
  }

  receive(socket, message) {
    // The CLI sends only JSON replies for requests dispatched over this socket.
    if (typeof message !== 'string' || message.length > Math.ceil(maxResponse * 4 / 3) + 65536) {
      socket.close(1009, 'Relay reply is too large');
      return;
    }
    let payload;
    try { payload = JSON.parse(message); }
    catch { socket.close(1003, 'Invalid relay response'); return; }
    if (payload?.type === 'bridge-capabilities') {
      if (this.room.temporary) return;
      const attachment = socket.deserializeAttachment();
      if (attachment?.role === 'bridge') socket.serializeAttachment({ ...attachment, hmr: payload.hmr === true });
      return;
    }
    if (typeof payload?.type === 'string' && payload.type.startsWith('hmr-')) {
      const channel = this.hmr.get(payload.id);
      if (channel?.bridge !== socket) return;
      if (!this.ownerHmr(channel.access, this.room.store.findPreviewAccess(channel.access))) {
        return this.stopHmr(payload.id);
      }
      if (payload.type === 'hmr-opened' && !channel.opened && payload.protocol === channel.protocol) {
        channel.opened = true;
        channel.settle(true);
      } else if (payload.type === 'hmr-data' && channel.opened && this.hmrBudget(channel, payload.data) &&
          this.room.send(channel.socket, payload.data)) {
        return;
      } else {
        this.stopHmr(payload.id, payload.type !== 'hmr-close');
      }
      return;
    }
    const request = this.pending.get(payload?.id);
    if (request?.socket === socket) request.finish(payload);
  }

  disconnect(socket) {
    for (const [id, channel] of this.hmr) {
      if (channel.bridge === socket) this.stopHmr(id, false);
    }
    for (const request of this.pending.values()) {
      if (request.socket === socket) request.finish();
    }
  }

  async fetch(request, access) {
    const url = new URL(request.url);
    const prefix = '/preview/' + access;
    const subpath = url.pathname.slice(prefix.length);
    const path = subpath || '/';
    if (path === '/__sitenote/hmr') return this.upgradeHmr(request, access);
    const opaque = request.headers.get('Origin') === 'null';
    const cors = opaque ? {
      'Access-Control-Allow-Origin': 'null',
      'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Range'
    } : {};
    const send = (body, status, headers = {}) => {
      const responseHeaders = new Headers(headers);
      for (const [name, value] of Object.entries({ ...privateHeaders, ...cors })) responseHeaders.set(name, value);
      return new Response(request.method === 'HEAD' ? null : body, { status, headers: responseHeaders });
    };
    const valid = () => this.room.store.findPreviewAccess(access);
    const session = valid();
    if (!session) return send('This preview link is invalid or no longer available.', 404);

    if (!subpath && ['GET', 'HEAD'].includes(request.method)) return send(null, 307, { Location: prefix + '/' + url.search });
    const bridge = this.bridge;
    if (!bridge) return send('Preview bridge is offline.', 503);
    if (!/^\/(?![\/\\])/.test(path)) return send(null, 400);
    if (opaque) cors['Access-Control-Allow-Credentials'] = 'true';
    if (opaque && request.method === 'OPTIONS' && request.headers.has('Access-Control-Request-Method')) return send(null, 204);

    if (['GET', 'HEAD'].includes(request.method)) {
      const javascript = { 'Content-Type': 'text/javascript; charset=utf-8' };
      if (path === '/__sitenote/dom-snapshot.js') return opaque ? send(domSnapshot, 200, javascript) : send(null, 404);
      if (/^\/__(sitenote|scopeshield)\/preview-hook\.js$/.test(path)) {
        const authorizedHmr = this.ownerHmr(access, session) && this.hmrReady(bridge);
        return send(authorizedHmr ? 'globalThis.__siteNoteHmrEnabled = true;\n' + previewHook : previewHook, 200, javascript);
      }
    }

    if (this.active >= 32) return send('Preview bridge is busy.', 429, { 'Retry-After': '1' });
    this.active++;
    try {
      const bytes = await readBytes(request, previewRequestLimit, previewSizeError);
      if (!valid()) return send(null, 404);
      if (bridge.readyState !== WebSocket.OPEN) return send('Preview bridge is offline.', 503);
      if (request.signal.aborted) return send(null, 499);
      const headers = Object.fromEntries(requestHeaders.filter(name => request.headers.has(name))
        .map(name => [name, request.headers.get(name)]));
      const cookie = readPreviewCookies(request.headers.get('Cookie'), access);
      if (cookie) headers.cookie = cookie;
      const id = crypto.randomUUID();
      const result = await new Promise(resolve => {
        const finish = response => {
          clearTimeout(timer);
          request.signal.removeEventListener('abort', cancel);
          this.pending.delete(id);
          resolve(response);
        };
        const abort = status => {
          this.room.send(bridge, JSON.stringify({ type: 'cancel', id }));
          finish({ relayError: status });
        };
        const cancel = () => abort(499);
        const timer = setTimeout(() => abort(504), 20000);
        request.signal.addEventListener('abort', cancel, { once: true });
        this.pending.set(id, { socket: bridge, finish });
        if (!this.room.send(bridge, JSON.stringify({
          type: 'request', id, previewAccessId: access, method: request.method, path: path + url.search,
          headers, body: bytes.toString('base64')
        }))) finish();
      });
      if (!valid()) return send(null, 404);
      if (!result) return send('Preview bridge disconnected.', 502);
      if (result.relayError === 499) return send(null, 499);
      if (result.relayError === 504) return send('Preview request timed out.', 504);

      try {
        const { status, body } = result;
        if (!Number.isInteger(status) || status < 200 || status > 599 ||
            typeof body !== 'string' || body.length > Math.ceil(maxResponse * 4 / 3) + 4) throw Error();
        let data = Buffer.from(body, 'base64');
        if (data.length > maxResponse) throw Error();
        const headers = new Headers();
        for (const name of responseHeaders) {
          let value = result.headers?.[name];
          if (typeof value !== 'string') continue;
          if (name === 'content-security-policy' || name === 'content-security-policy-report-only') {
            value = stripFrameAncestors(value);
            if (!value) continue;
          } else if (name === 'location') {
            if (status < 300 || status >= 400) continue;
            value = scopedPreviewLocation(value, url, prefix);
            if (!value) return send('This preview redirected outside its configured local site.', 502);
          }
          headers.set(name, value);
        }
        headers.delete('x-frame-options');
        headers.append('Content-Security-Policy', "sandbox allow-scripts allow-forms; frame-ancestors 'self'");
        for (const cookie of scopePreviewCookies(result, access, path)) headers.append('Set-Cookie', cookie);
        if (status === 502 && result.upstreamError === true && ['iframe', 'document'].includes(request.headers.get('Sec-Fetch-Dest'))) {
          data = previewErrorPage(prefix, data.toString('utf8'));
          headers.set('Content-Type', 'text/html; charset=utf-8');
        }
        return send([204, 205, 304].includes(status) ? null : data, status, headers);
      } catch { return send('Invalid response from preview bridge.', 502); }
    } catch (error) {
      if (error instanceof ReviewError) return send(error.message, error.status);
      throw error;
    } finally { this.active--; }
  }
}
