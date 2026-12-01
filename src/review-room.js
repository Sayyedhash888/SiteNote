import { DurableObject } from 'cloudflare:workers';
import { version as siteNoteVersion } from '../package.json';
import { createHash, randomBytes } from 'node:crypto';
import { Readable } from 'node:stream';
import launcher from './bundles/mcp-launcher.bundle.txt';
import { createStore, packetVersion, publicNote, readLiveDraft, ReviewError, schema, snapshotSchema, snapshotInsert, livePreviewPath } from '../review-model.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { developerReview } from '../review-developer.js';
import { createReviewMcp } from '../review-mcp.js';
import { packetZip } from '../review-export.js';
import { creationInput } from '../review-input.js';
import { PreviewRelay } from './preview-relay.js';
import { bearer, failure, json, livePath, privateHeaders, readBytes, readJson, reply, requireSameHost, widgetHeaders } from './worker-http.js';

const changed = '{"type":"changed"}';
const invalidLink = () => new ReviewError(404, 'This review link is invalid or is no longer available.');
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const widgetId = session => digest('widget:' + session.owner);
const draftKey = id => 'draft:' + id;

export class ReviewRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.relay = new PreviewRelay(this);
    this.kv = ctx.storage.kv;
    ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec(schema + snapshotSchema);
      this.store = createStore({
        sessions: () => sql.exec('SELECT owner, payload FROM sessions').toArray(),
        readImage: (id, noteId) => sql.exec('SELECT data FROM snapshots WHERE id = ? AND note_id = ?', id, noteId).toArray()[0]?.data,
        write: (owner, payload, image, deletedNoteId) => ctx.storage.transactionSync(() => {
          if (image) sql.exec(snapshotInsert, image.id, image.noteId, image.kind, 'image/webp',
            image.width, image.height, new Uint8Array(image.bytes).buffer);
          if (deletedNoteId) sql.exec('DELETE FROM snapshots WHERE note_id = ?', deletedNoteId);
          sql.exec('INSERT INTO sessions (owner, payload) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET payload = excluded.payload',
            owner, payload);
        })
      }, () => this.roomId + randomBytes(18).toString('base64url'));
      this.roomId = this.store.current()?.owner.slice(0, 32);
    });
  }

  send(socket, message) {
    if (socket.readyState !== WebSocket.OPEN) return false;
    try { socket.send(message); return true; }
    catch { socket.close(1011); return false; }
  }

  broadcast(message = changed, role) {
    for (const socket of this.ctx.getWebSockets()) {
      const data = socket.deserializeAttachment();
      if (data.role === 'bridge') continue;
      if (data.role === 'guest' && !this.store.find(data.key)) {
        socket.close(4003, 'Client access ended');
        continue;
      }
      if (!role || data.role === role) this.send(socket, message);
    }
  }

  upgrade(request, path) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return reply(null, 426);
    const session = this.store.current();
    let role, key;
    if (path.startsWith('/relay/')) {
      if (!session?.local || path !== '/relay/' + session.previewId || bearer(request) !== session.owner) return reply(null, 401);
      role = 'bridge';
      const previous = this.relay.bridge;
      if (previous) {
        this.relay.disconnect(previous);
        previous.close(1000, 'Bridge replaced');
      }
    } else {
      try { requireSameHost(request); } catch { return reply(null, 401); }
      key = new URL(request.url).searchParams.get('key');
      if (!this.store.find(key)) return reply(null, 401);
      role = key === session.owner ? 'owner' : 'guest';
      if (this.ctx.getWebSockets(role).length >= 32) return reply(null, 429);
    }

    const [client, socket] = Object.values(new WebSocketPair());
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(socket, [role]);
    socket.serializeAttachment({ role, id, ...(role === 'guest' ? { key } : {}) });
    this.send(socket, '{"type":"ready"}');
    if (role === 'bridge') this.broadcast();
    if (role === 'owner') {
      for (const guest of this.ctx.getWebSockets('guest')) {
        const data = guest.deserializeAttachment();
        const draft = this.store.find(data.key) && this.kv.get(draftKey(data.id));
        if (draft) this.send(socket, JSON.stringify({ type: 'draft', id: data.id, draft }));
      }
      this.offerPacket();
    }
    if (role === 'guest') {
      this.broadcast(changed, 'owner');
      this.kv.delete('packetDue');
      this.kv.delete('packetPending');
      this.ctx.waitUntil(this.scheduleAlarm());
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(socket, message) {
    const data = socket.deserializeAttachment();
    if (data.role === 'bridge') return this.relay.receive(socket, message);
    if (data.role !== 'guest' || typeof message !== 'string' || Buffer.byteLength(message) > 128 * 1024) {
      return socket.close(1008);
    }
    if (!this.store.find(data.key)) return socket.close(4003, 'Client access ended');
    const now = Date.now();
    if (!data.windowStart || now - data.windowStart >= 1000) Object.assign(data, { windowStart: now, updates: 0 });
    if (++data.updates > 30) return socket.close(1008);
    socket.serializeAttachment(data);
    try {
      const input = JSON.parse(message);
      if (input?.type !== 'draft') throw Error();
      const draft = readLiveDraft(input.draft);
      const key = draftKey(data.id);
      if (JSON.stringify(draft) === JSON.stringify(this.kv.get(key) ?? null)) return;
      if (draft) this.kv.put(key, draft);
      else this.kv.delete(key);
      this.broadcast(JSON.stringify({ type: 'draft', id: data.id, draft }), 'owner');
    } catch { socket.close(1008); }
  }

  async webSocketClose(socket) {
    const { role, id } = socket.deserializeAttachment();
    if (role === 'bridge') {
      this.relay.disconnect(socket);
      this.broadcast();
    }
    if (role !== 'guest') return;
    this.broadcast(changed, 'owner');
    if (this.kv.delete(draftKey(id))) this.broadcast(JSON.stringify({ type: 'draft', id, draft: null }), 'owner');
    if (this.activeGuests(socket).length) return;
    this.kv.put('packetDue', Date.now() + 10000);
    await this.scheduleAlarm();
  }

  webSocketError(socket) { socket.close(1011); }

  activeGuests(exclude) {
    return this.ctx.getWebSockets('guest').filter(socket =>
      socket !== exclude && socket.readyState === WebSocket.OPEN && this.store.find(socket.deserializeAttachment().key));
  }

  async scheduleAlarm() {
    const expiry = this.store.current()?.guestExpiresAt;
    const times = [this.kv.get('packetDue'), expiry > Date.now() ? expiry : undefined].filter(Boolean);
    if (times.length) await this.ctx.storage.setAlarm(Math.min(...times));
  }

  async alarm() {
    this.broadcast();
    const due = this.kv.get('packetDue');
    if (due && due <= Date.now()) {
      this.kv.delete('packetDue');
      this.kv.put('packetPending', true);
      this.offerPacket();
    }
    await this.scheduleAlarm();
  }

  offerPacket() {
    const session = this.store.current();
    if (!session || this.activeGuests().length || !this.kv.get('packetPending')) return;
    const version = packetVersion(session);
    if (!version || session.downloadedPacket === version || this.kv.get('packetOffered') === version) return;
    const message = JSON.stringify({ type: 'client_disconnected_packet_ready', version });
    const owners = this.ctx.getWebSockets('owner').filter(socket => socket.readyState === WebSocket.OPEN);
    if (!owners.length) return;
    this.kv.put('packetOffered', version);
    for (const socket of owners) this.send(socket, message);
  }

  view(session, role) {
    return {
      roomId: this.roomId,
      name: session.name,
      url: session.local ? (this.relay.bridge ? '/preview/' +
        ((role === 'guest' && session.guestPreviewId) || session.previewAccessId || session.previewId) + '/' : '') : session.url,
      local: session.local,
      previewUrl: session.local ? undefined : livePreviewPath(session, role),
      mode: session.mode,
      notes: session.notes.map(publicNote),
      role,
      draftId: digest(session[role]),
      ...(role === 'owner' ? { siteNoteVersion, guestOnline: this.activeGuests().length > 0, guest: session.guest ?? null, guestExpiresAt: session.guestExpiresAt,
        port: session.port, previewId: session.previewId, widgetId: session.local ? undefined : widgetId(session) } : {})
    };
  }

  clearGuestDrafts() {
    for (const socket of this.ctx.getWebSockets('guest')) {
      const { id } = socket.deserializeAttachment();
      if (this.kv.delete(draftKey(id))) this.broadcast(JSON.stringify({ type: 'draft', id, draft: null }), 'owner');
    }
  }

  respond(result, delivery) {
    if (result.session) this.broadcast();
    return json({ note: publicNote(result.note), replayed: !!result.replayed, delivery });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const { pathname: path } = url;
    const parts = path.split('/').slice(1);
    const method = request.method;
    const cors = parts[1] === 'widget' ? widgetHeaders(request) : undefined;
    try {
      if (parts[0] === '_create' && method === 'POST') {
        const input = creationInput(await readJson(request), url.host);
        const existing = this.store.current();
        if (existing && (!input.operationId || existing.creationId !== input.operationId)) {
          throw new ReviewError(409, 'This review ID is already in use.');
        }
        this.roomId ??= parts[1];
        return json(this.store.create(input));
      }
      if (path === '/mcp') return await this.mcp(request);
      if (path === livePath || parts[0] === 'relay') return this.upgrade(request, path);
      if (parts[0] === 'preview') return this.relay.fetch(request, parts[1]);
      if (parts[0] !== 'api') throw invalidLink();

      if (parts[1] === 'rooms' && parts[3] === 'snapshots' && parts.length === 5 && ['GET', 'HEAD'].includes(method)) {
        const session = this.store.find(bearer(request));
        const image = session && parts[2] === this.roomId && this.store.snapshotBytes(session, parts[4]);
        if (!image) throw new ReviewError(404, 'This snapshot could not be found.');
        return reply(method === 'HEAD' ? null : image, 200, { 'Content-Type': 'image/webp' });
      }

      if (parts[1] === 'widget' && method === 'POST') {
        const key = bearer(request);
        const body = await readJson(request);
        const session = this.store.find(key);
        if (!session || session.local || key !== session.guest || widgetId(session) !== parts[2] ||
            new URL(session.url).origin !== cors?.['Access-Control-Allow-Origin']) {
          throw new ReviewError(403, 'Use the current widget invitation on the configured staging site.');
        }
        const result = this.store.add(session, 'guest', body, { widget: true });
        if (result.session) { this.clearGuestDrafts(); this.broadcast(); }
        return json({ note: publicNote(result.note), replayed: !!result.replayed }, 200, cors);
      }

      const writes = ['POST', 'DELETE'].includes(method);
      if (writes) requireSameHost(request);
      const body = writes ? await readJson(request) : undefined;
      const key = parts[1] === 'dev' ? bearer(request) : parts[2];
      const session = this.store.find(key);
      if (parts[1] === 'dev') {
        if (!session || session.owner !== key) throw new ReviewError(403, 'Use the developer review credential.');
        return this.developer(session, parts.slice(2), method, body);
      }
      if (parts[1] !== 'session' || !session) throw invalidLink();
      const role = session.owner === key ? 'owner' : 'guest';
      const [resource, noteId, action, extra] = parts.slice(3);
      if (extra) throw invalidLink();
      if (method === 'GET' && !resource) return json(this.view(session, role));
      if (method === 'GET' && resource === 'mcp-launcher' && !noteId) {
        if (role !== 'owner') throw new ReviewError(403, 'Use the developer review link to get the MCP launcher.');
        return reply(launcher, 200, { 'Content-Type': 'application/octet-stream',
          'Content-Disposition': 'attachment; filename="sitenote-mcp.cjs"' });
      }
      if (['GET', 'HEAD'].includes(method) && resource === 'packet' && !noteId) {
        if (role !== 'owner') throw new ReviewError(403, 'Use the developer review link to download a packet.');
        return this.packet(session, request, url);
      }
      if (method === 'POST' && resource === 'client-access' && !noteId) {
        if (role !== 'owner') throw new ReviewError(403, 'Only the developer can change access.');
        const next = this.store.setClientAccess(session, body.action, body.guest, body.expiresInDays);
        if (next !== session) {
          this.broadcast(changed, 'owner');
          this.ctx.waitUntil(this.scheduleAlarm());
        }
        return json({ guest: next.guest, guestExpiresAt: next.guestExpiresAt });
      }
      if (resource !== 'notes') throw invalidLink();
      if (method === 'POST' && !noteId) {
        const result = this.store.add(session, role, body);
        if (role === 'guest' && result.session) this.clearGuestDrafts();
        return this.respond(result, role === 'owner' && body.sendToAi === true ? 'queued' : undefined);
      }
      if (method === 'POST' && noteId && action === 'replies') return this.respond(this.store.addReply(session, role, noteId, body));
      if (method === 'POST' && action === 'ai') {
        if (role !== 'owner') throw new ReviewError(403, 'Only the developer can queue a note for AI.');
        return this.respond(this.store.requestAi(session, noteId, body), 'queued');
      }
      if (method === 'POST' && noteId && !action) return this.respond(this.store.transition(session, role, noteId, body));
      if (method === 'DELETE' && noteId && !action) {
        if (this.store.deleteNote(session, noteId, body.version, role)) this.broadcast();
        return json({ deleted: true });
      }
      throw invalidLink();
    } catch (error) { return failure(error, cors); }
  }

  developerApi(owner) {
    return developerReview(this.store, owner, () => !!this.relay.bridge, () => this.broadcast());
  }

  developer(session, [resource, id, action, extra], method, body) {
    const api = this.developerApi(session.owner);
    if (method === 'GET' && resource === 'notes' && action === 'snapshot' && extra) return json(api.snapshot(id, extra));
    if (method === 'GET' && resource === 'review' && !id) return json(api.review());
    if (resource === 'notes' && !extra) {
      if (method === 'POST' && ['fix', 'claim', 'release'].includes(action)) return json(api[action](id, body));
      if (method === 'GET' && !action) return json(api.note(id));
    }
    throw new ReviewError(404, 'This review item could not be found.');
  }

  async mcp(request) {
    const key = bearer(request);
    const session = this.store.find(key);
    if (!session || session.owner !== key) {
      return json({ error: 'Use the developer review credential.' }, 401, { 'WWW-Authenticate': 'Bearer' });
    }
    if (request.method !== 'POST') return reply(null, 405, { Allow: 'POST' });

    const body = await readBytes(request, 16 * 1024, 'The MCP request is too large.');
    const server = createReviewMcp(this.developerApi(key));
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    try {
      await server.connect(transport);
      const response = await transport.handleRequest(new Request(request, { body }));
      const headers = new Headers(response.headers);
      for (const [name, value] of Object.entries(privateHeaders)) headers.set(name, value);
      return new Response(response.body, { status: response.status, headers });
    } finally { await server.close(); }
  }

  packet(session, request, url) {
    const version = packetVersion(session);
    if (url.searchParams.has('version') && (!version || url.searchParams.get('version') !== version ||
        session.downloadedPacket === version || this.activeGuests().length || this.packetActive)) return reply(null, 204);
    if (request.method === 'HEAD') return reply(null, 200, { 'Content-Type': 'application/zip' });
    if (this.packetActive) throw new ReviewError(429, 'Feedback packet export is busy. Try again.');
    const archive = packetZip(session, version);
    const stream = new TransformStream();
    this.packetActive = true;
    this.ctx.waitUntil(Readable.toWeb(archive).pipeTo(stream.writable, { signal: request.signal })
      .then(() => { if (version) this.store.recordPacket(session.owner, version); })
      .catch(() => {}).finally(() => { this.packetActive = false; }));
    return reply(stream.readable, 200, { 'Content-Type': 'application/zip',
      'Content-Disposition': 'attachment; filename="sitenote-feedback' + (version ? '-' + version.slice(0, 10) : '') + '.zip"' });
  }
}
