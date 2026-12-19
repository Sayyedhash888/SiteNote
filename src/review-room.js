import { serializeNotebook } from '../notebook-serializer.mjs';
import { DurableObject } from 'cloudflare:workers';
import { version as siteNoteVersion } from '../package.json';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { Readable } from 'node:stream';
import launcher from './bundles/mcp-launcher.bundle.txt';
import { activeAiClaim, createStore, packetVersion, publicNote, readLiveDraft, ReviewError, schema, snapshotSchema } from '../review-model.js';
import { mcpHttp } from './mcp-http.js';
import { developerReview } from '../review-developer.js';
import { createReviewMcp } from '../review-mcp.js';
import { inboxQuery, selectInbox } from '../review-inbox.js';
import { packetZip } from '../review-export.js';
import { creationInput } from '../review-input.js';
import { captureRequest, cloudConsentRequired, hasCloudConsent } from './cloud-capture.mjs';
import { PreviewRelay } from './preview-relay.js';
import { apiError, bearer, failure, json, livePath, privateHeaders, readJson, reply, requireSameHost, widgetHeaders } from './worker-http.js';
import { developerRegistry, notebookFields } from './developer-registry.js';
import { agentHeader, authConfig, canAccessNotebook, ownerRequired, requireUser, userHeader } from './auth.js';
import { DEFAULT_LINK_TTL_MS, devKeyPattern, normalizePreview, reviewSource } from '../public/notebook-normalize.mjs';
import { assetIdPattern, notebookAssets } from './notebook-assets.js';
import { createCanvasStore } from './canvas-store.mjs';
import { routePath, validRoute } from '../public/canvas-engine.mjs';

const changed = '{"type":"changed"}';
const invalidLink = () => new ReviewError(404, 'This review link is invalid or is no longer available.');
const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 32);
const widgetId = session => digest('widget:' + session.owner);
const draftKey = id => 'draft:' + id;
const temporaryLifecycleKey = 'temporaryLifecycle';
const defaultTemporarySeconds = 3600;
const temporaryLifetime = env => {
  const seconds = Number(env.TEMPORARY_ROOM_TTL_SECONDS);
  return (Number.isInteger(seconds) && seconds > 0 && seconds <= defaultTemporarySeconds ? seconds : defaultTemporarySeconds) * 1000;
};
const temporarySnapshotLimit = 8 * 1024 * 1024;
const safeHash = (a, b) => /^[a-f0-9]{64}$/.test(a || '') && /^[a-f0-9]{64}$/.test(b || '') &&
  timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'));

export class ReviewRoomDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.relay = new PreviewRelay(this);
    this.kv = ctx.storage.kv;
    ctx.blockConcurrencyWhile(async () => {
      const sql = ctx.storage.sql;
      sql.exec(schema + snapshotSchema);
      if (!sql.exec('PRAGMA table_info(sessions)').toArray().some(column => column.name === 'owner_id')) {
        sql.exec('ALTER TABLE sessions ADD COLUMN owner_id TEXT');
      }
      this.sql = sql;
      this.canvas = createCanvasStore(ctx.storage);
      sql.exec(`
        CREATE TABLE IF NOT EXISTS share_links (
          share_slug TEXT PRIMARY KEY, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
          revoked_at INTEGER, last_accessed_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS notebook_sessions (
          session_id TEXT PRIMARY KEY, actor_role TEXT NOT NULL, actor_label TEXT,
          started_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, ended_at INTEGER,
          route_path TEXT, viewport_json TEXT
        );
        CREATE TABLE IF NOT EXISTS annotations (
          annotation_id TEXT PRIMARY KEY, ordinal INTEGER NOT NULL, payload TEXT NOT NULL
        );
      `);
      const saveAnnotation = (note, ordinal) => sql.exec(`INSERT INTO annotations VALUES (?, ?, ?)
        ON CONFLICT(annotation_id) DO UPDATE SET ordinal = excluded.ordinal, payload = excluded.payload`,
      note.id, ordinal, JSON.stringify(note));
      this.assets = notebookAssets(ctx, () => this.store, note => this.noteChanged(note));
      this.store = createStore({
        sessions: () => sql.exec('SELECT owner, payload FROM sessions').toArray().map(row => {
          const payload = JSON.parse(row.payload);
          // Existing Worker rooms have their annotations embedded in the session payload.
          if (Array.isArray(payload.notes)) {
            ctx.storage.transactionSync(() => {
              payload.notes.forEach(saveAnnotation);
              const { notes, ...metadata } = payload;
              sql.exec('UPDATE sessions SET payload = ? WHERE owner = ?', JSON.stringify(metadata), row.owner);
            });
          } else {
            payload.notes = sql.exec('SELECT payload FROM annotations ORDER BY ordinal').toArray()
              .map(note => JSON.parse(note.payload));
          }
          return { ...row, payload: JSON.stringify(payload) };
        }),
        readImage: (id, noteId) => {
          if (this.temporary) {
            const image = this.temporary.images.get(id);
            return image?.noteId === noteId ? image.bytes : undefined;
          }
          return this.assets.read(id, noteId) ??
            sql.exec('SELECT data FROM snapshots WHERE id = ? AND note_id = ?', id, noteId).toArray()[0]?.data;
        },
        readAsset: (id, noteId) => {
          const image = this.assets.meta(id);
          return image?.annotation_id === noteId ? image : undefined;
        },
        write: (owner, payload, image, deletedNoteId) => {
          const { notes, ...next } = JSON.parse(payload);
          if (this.temporary && !next.notebook) return this.writeTemporaryImage(image, deletedNoteId);
          ctx.storage.transactionSync(() => {
            if (this.temporary) for (const snapshot of this.temporary.images.values()) this.saveImage(snapshot);
            if (image) this.saveImage(image);
            if (deletedNoteId) {
              this.assets.remove(deletedNoteId);
              sql.exec('DELETE FROM snapshots WHERE note_id = ?', deletedNoteId);
              sql.exec('DELETE FROM annotations WHERE annotation_id = ?', deletedNoteId);
            }
            const previous = this.temporary ? undefined : this.store.current();
            const old = new Map(previous?.notes.map((note, index) => [note.id, { note, index }]));
            notes.forEach((note, index) => {
              const saved = old.get(note.id);
              if (!saved || saved.index !== index || JSON.stringify(saved.note) !== JSON.stringify(note)) saveAnnotation(note, index);
            });
            if (next.notebook) {
              const now = Date.now();
              if (previous?.guest && previous.guest !== next.guest) {
                sql.exec('UPDATE share_links SET revoked_at = ? WHERE share_slug = ?', now, previous.guest);
              }
              if (next.guest) {
                sql.exec(`INSERT INTO share_links (share_slug, created_at, expires_at) VALUES (?, ?, ?)
                  ON CONFLICT(share_slug) DO UPDATE SET expires_at = excluded.expires_at`, next.guest, now, next.guestExpiresAt);
              }
              this.kv.put('notebookRevision', (this.kv.get('notebookRevision') || 0) + 1);
              this.kv.put('notebookUpdatedAt', now);
            }
            sql.exec('INSERT INTO sessions (owner, payload) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET payload = excluded.payload',
              owner, JSON.stringify(next));
          });
        }
      }, () => this.roomId + randomBytes(18).toString('base64url'));
      this.roomId = this.store.current()?.owner.slice(0, 32);
      this.temporaryLifecycle = this.kv.get(temporaryLifecycleKey);
    });
  }

  saveImage(image) {
    this.assets.write({ ...image, kind: image.kind === 'before' ? 'context' : 'session_snapshot' });
  }

  writeTemporaryImage(image, deletedNoteId) {
    const { images } = this.temporary;
    if (image) {
      const previous = images.get(image.id);
      if (previous && (previous.noteId !== image.noteId || previous.kind !== image.kind ||
          !previous.bytes.equals(image.bytes))) throw new ReviewError(409, 'This screenshot ID is already in use.');
      const used = [...images.values()].reduce((sum, snapshot) => sum + snapshot.bytes.length, 0);
      if (!previous && used + image.bytes.length > temporarySnapshotLimit) {
        throw new ReviewError(507, 'This temporary notebook has reached its snapshot limit. Sign in to keep working.');
      }
      images.set(image.id, image);
    }
    if (deletedNoteId) {
      for (const [id, snapshot] of images) if (snapshot.noteId === deletedNoteId) images.delete(id);
    }
  }

  stopTemporary(expired = false) {
    const temporary = this.temporary;
    if (!temporary) return;
    this.temporary = undefined;
    if (expired) {
      this.store = createStore({ sessions: () => [] });
    }
    for (const [socket, role] of temporary.sockets) {
      if (role === 'bridge') this.relay.disconnect(socket);
      socket.close(expired ? 4012 : 1001, expired ? 'Temporary notebook expired' : 'Notebook saved');
    }
  }

  temporaryEnded() {
    const lifecycle = this.temporaryLifecycle;
    if (!lifecycle || (!this.temporary && this.store.current())) return false;
    if (this.temporary && Date.now() < lifecycle.expiresAt) return false;
    this.stopTemporary(true);
    return true;
  }

  requireTemporaryAccess() {
    if (this.temporaryEnded()) throw Object.assign(new ReviewError(410, 'This temporary notebook has expired.'), {
      code: 'TEMPORARY_EXPIRED', hint: 'Start a new review, or sign in to keep your next notebook.'
    });
  }

  sockets(role) {
    if (!this.temporary) return this.ctx.getWebSockets(role);
    return [...this.temporary.sockets].filter(([, tag]) => !role || tag === role).map(([socket]) => socket);
  }

  send(socket, message) {
    if (socket.readyState !== WebSocket.OPEN) return false;
    try { socket.send(message); return true; }
    catch { socket.close(1011); return false; }
  }

  broadcast(message = changed, role) {
    if (this.temporary) {
      if (role !== 'guest') for (const socket of this.sockets('owner')) this.send(socket, message);
      return;
    }
    if (message === changed && this.store.current()?.notebook) this.syncNotebook();
    for (const socket of this.ctx.getWebSockets()) {
      const data = socket.deserializeAttachment();
      if (data.role === 'bridge') continue;
      if (data.role === 'guest' && !this.store.find(data.key)) {
        this.closeGuest(socket, data.key);
        continue;
      }
      if (!role || data.role === role) this.send(socket, message);
    }
  }

  noteChanged(note) {
    if (!this.store.current()?.notebook) return this.broadcast();
    this.syncNotebook();
    this.broadcast(JSON.stringify({ type: 'changed', annotation_id: note.id, version: note.version, deleted: note.deleted }));
  }

  upgrade(request, path) {
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') return reply(null, 426);
    const session = this.store.current();
    let role, key;
    const protocol = request.headers.get('Sec-WebSocket-Protocol');
    if (path.startsWith('/relay/')) {
      if (!session?.local || path !== '/relay/' + session.previewId || bearer(request) !== session.owner) return failure(ownerRequired());
      role = 'bridge';
      const previous = this.relay.bridge;
      if (previous) {
        this.relay.disconnect(previous);
        previous.close(1000, 'Bridge replaced');
      }
    } else {
      try { requireSameHost(request); } catch { return failure(ownerRequired()); }
      key = new URL(request.url).searchParams.get('key');
      if (!this.store.find(key)) {
        const error = this.guestError(key);
        return failure(error || ownerRequired());
      }
      role = key === session.owner ? 'owner' : 'guest';
      if (role === 'owner') {
        try { this.requireOwner(request); } catch (error) { return failure(error); }
      }
      if (this.sockets(role).length >= 32) return reply(null, 429);
    }

    const [client, socket] = Object.values(new WebSocketPair());
    const temporary = this.temporary;
    if (temporary) {
      // Keep transient review state live with ordinary sockets. Hibernation discards JS state.
      socket.accept();
      temporary.sockets.set(socket, role);
      if (role === 'bridge') socket.addEventListener('message', event => {
        if (this.temporary === temporary && !this.temporaryEnded()) this.relay.receive(socket, event.data);
      });
      socket.addEventListener('close', () => {
        temporary.sockets.delete(socket);
        if (role === 'bridge') {
          this.relay.disconnect(socket);
          if (this.temporary === temporary) this.broadcast();
        }
      });
      socket.addEventListener('error', () => socket.close(1011));
      this.send(socket, '{"type":"ready"}');
      if (role === 'bridge') this.broadcast();
      return new Response(null, { status: 101, webSocket: client,
        ...(protocol === 'sitenote' ? { headers: { 'Sec-WebSocket-Protocol': protocol } } : {}) });
    }
    const id = crypto.randomUUID();
    this.ctx.acceptWebSocket(socket, [role]);
    const sessionId = role !== 'bridge' && this.trackSession(request, role);
    socket.serializeAttachment({ role, id, sessionId: sessionId || undefined, ...(role === 'guest' ? { key } : {}) });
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
    return new Response(null, { status: 101, webSocket: client,
      ...(protocol === 'sitenote' ? { headers: { 'Sec-WebSocket-Protocol': protocol } } : {}) });
  }

  webSocketMessage(socket, message) {
    const data = socket.deserializeAttachment();
    if (data.role === 'bridge') return this.relay.receive(socket, message);
    if (typeof message !== 'string' || Buffer.byteLength(message) > 128 * 1024) {
      return socket.close(1008);
    }
    if (data.role === 'guest' && !this.store.find(data.key)) return this.closeGuest(socket, data.key);
    const now = Date.now();
    if (!data.windowStart || now - data.windowStart >= 1000) Object.assign(data, { windowStart: now, updates: 0 });
    if (++data.updates > 35) return;
    socket.serializeAttachment(data);
    try {
      const input = JSON.parse(message);
      if (this.store.current()?.notebook && input?.type === 'laser:point') {
        const { point, route_path: route } = input;
        if (!validRoute(route) || !Array.isArray(point) || point.length !== 2 ||
            !point.every(value => Number.isFinite(value) && value >= 0 && value <= 100)) return;
        const packet = JSON.stringify({ type: 'laser:point', actorId: data.id, route_path: routePath(route), point });
        for (const peer of this.ctx.getWebSockets()) {
          const info = peer.deserializeAttachment();
          if (peer === socket || info.role === 'bridge') continue;
          if (info.role === 'guest' && !this.store.find(info.key)) this.closeGuest(peer, info.key);
          else this.send(peer, packet);
        }
        return;
      }
      // Legacy rooms still accept the original draft protocol.
      if (this.store.current()?.notebook || data.role !== 'guest') return;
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
    const { role, id, sessionId } = socket.deserializeAttachment();
    if (this.purged) return;
    if (sessionId && !this.ctx.getWebSockets(role).some(other => other !== socket &&
        other.readyState === WebSocket.OPEN && other.deserializeAttachment().sessionId === sessionId)) {
      this.sql.exec('UPDATE notebook_sessions SET ended_at = ? WHERE session_id = ?', Date.now(), sessionId);
    }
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
    if (this.purged) return;
    const lifecycle = this.temporaryLifecycle;
    if (lifecycle && (this.temporary || !this.store.current())) {
      const now = Date.now();
      if (now < lifecycle.expiresAt) return this.ctx.storage.setAlarm(lifecycle.expiresAt);
      this.stopTemporary(true);
      if (now < lifecycle.purgeAt) return this.ctx.storage.setAlarm(lifecycle.purgeAt);
      // The durable marker is only set for anonymous temporary rooms. Check
      // the database independently before deleting any data, even on restart.
      if (this.sql.exec('SELECT 1 FROM sessions LIMIT 1').toArray().length) return;
      this.purged = true;
      try {
        await this.ctx.storage.deleteAll();
        this.temporaryLifecycle = undefined;
      } catch (error) { this.purged = false; throw error; }
      return;
    }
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
      ...(role === 'guest' && !session.local && this.env.BROWSER_WORKER_URL && this.env.BROWSER_WORKER_TOKEN
        ? { guestCloudCapture: true } : {}),
      name: session.name,
      url: session.local ? (this.relay.bridge ? '/preview/' +
        ((role === 'guest' && session.guestPreviewId) || session.previewAccessId || session.previewId) + '/' : '') : session.url,
      local: session.local,
      mode: session.mode,
      notes: session.notes.map(note => this.canvas.reviewNote(note)),
      role,
      ...(this.temporary ? { temporary: true, temporaryExpiresAt: this.temporary.expiresAt } : {}),
      draftId: digest(session[role]),
      ...(session.notebook ? { notebookId: this.roomId, sessions: this.sessionHistory(), canvasEnabled: true,
        ...(role === 'owner' ? { storageBytes: this.assets.used(), rawSource: session.notebook.raw_source } : {}) } : {}),
      ...(role === 'owner' ? { siteNoteVersion, guestOnline: this.activeGuests().length > 0, guest: session.guest ?? null, guestExpiresAt: session.guestExpiresAt,
        source: session.source, port: session.port, previewId: session.previewId, widgetId: session.local ? undefined : widgetId(session) } : {})
    };
  }

  guestError(key) {
    if (!key || !this.store.current()?.notebook) return;
    const row = this.sql.exec('SELECT expires_at, revoked_at FROM share_links WHERE share_slug = ?', key).toArray()[0];
    if (!row) return;
    const code = row.revoked_at !== null ? 'LINK_REVOKED' : row.expires_at <= Date.now() ? 'LINK_EXPIRED' : undefined;
    if (!code) return;
    return Object.assign(new ReviewError(410, code === 'LINK_REVOKED' ? 'The developer replaced or revoked this client link.' :
      'This seven-day client link has expired.'), { code, project_name: this.store.current().name });
  }

  closeGuest(socket, key) {
    const error = this.guestError(key);
    if (!error) return socket.close(4003, 'Client access ended');
    this.send(socket, JSON.stringify({ type: error.code }));
    socket.close(error.code === 'LINK_REVOKED' ? 4010 : 4011, error.code);
  }

  ownerId() { return this.sql.exec('SELECT owner_id FROM sessions LIMIT 1').toArray()[0]?.owner_id ?? null; }

  requireOwner(request) {
    const ownerId = this.ownerId();
    if (!ownerId || this.canAccess(request, this.store.current())) return;
    const userId = request.headers.get(userHeader);
    if (!userId) throw Object.assign(new ReviewError(401, 'Sign in to open this notebook.'), { code: 'SIGN_IN_REQUIRED' });
    if (ownerId !== userId) throw invalidLink();
  }

  requireClientAccount(request, action) {
    const config = authConfig(this.env, new URL(request.url));
    if (action !== 'end' && config.mode !== 'local') requireUser(request.headers.get(userHeader), config);
  }

  authenticate(request, developerOnly = false) {
    if (this.purged) throw invalidLink();
    const current = this.store.current();
    if (!current?.notebook) throw invalidLink();
    const key = bearer(request);
    const owner = this.canAccess(request, current);
    if (owner) return { session: current, role: 'owner' };
    if (!developerOnly && this.store.find(key) === current) return { session: current, role: 'guest' };
    if (!developerOnly) {
      const error = this.guestError(key);
      if (error) throw error;
    }
    throw invalidLink();
  }

  canAccess(request, session) {
    const key = bearer(request);
    return canAccessNotebook({
      accountId: request.headers.get(userHeader),
      registryHash: request.headers.get(agentHeader),
      key
    }, { accountId: this.ownerId(), registryHash: session.notebook?.dev_key_hash, owner: session.owner });
  }

  notebookData(session) {
    return { owner: session.owner, guest: session.guest && session.guestExpiresAt > Date.now() ? session.guest : null,
      port: session.port, bridgeOnline: !!this.relay.bridge, metadata: this.notebookMetadata(session) };
  }

  notebookMetadata(session) {
    const { dev_key_hash, ...metadata } = session.notebook;
    return { ...metadata, revision: this.kv.get('notebookRevision') || 0,
      updated_at: this.kv.get('notebookUpdatedAt') ?? metadata.created_at,
      share_link_status: !session.guest ? 'none' : session.guestExpiresAt <= Date.now() ? 'expired' : 'active',
      active_share_slug: session.guest, share_expires_at: session.guestExpiresAt ?? null,
      annotation_count: session.notes.length, total_count: session.notes.length,
      unresolved_count: session.notes.filter(note => note.status === 'open').length,
      open_count: session.notes.filter(note => note.status === 'open').length, storage_bytes: this.assets.used() };
  }

  syncNotebook() {
    const session = this.store.current();
    const revision = this.kv.get('notebookRevision');
    if (revision === this.syncedRevision) return this.syncing;
    this.syncedRevision = revision;
    const registry = developerRegistry(this.env, session.notebook.dev_key_hash);
    this.syncing = registry.fetch('https://notebook.internal/_sync', { method: 'POST',
      body: JSON.stringify({ id: this.roomId, metadata: this.notebookMetadata(session), ownerId: this.ownerId() })
    }).then(response => {
      if (!response.ok) throw Error('Registry sync failed');
    }).catch(() => { if (this.syncedRevision === revision) this.syncedRevision = undefined; });
    this.ctx.waitUntil(this.syncing);
    return this.syncing;
  }

  trackSession(request, role, label, pin) {
    if (!this.store.current()?.notebook) return;
    const url = new URL(request.url);
    const supplied = request.headers.get('X-Review-Session') || url.searchParams.get('sid');
    if (!assetIdPattern.test(supplied || '')) return;
    const id = digest(role + ':' + supplied);
    const now = Date.now();
    this.sql.exec(`INSERT INTO notebook_sessions VALUES (?, ?, ?, ?, ?, NULL, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET last_seen_at = excluded.last_seen_at, ended_at = NULL,
      actor_label = COALESCE(excluded.actor_label, actor_label), route_path = COALESCE(excluded.route_path, route_path),
      viewport_json = COALESCE(excluded.viewport_json, viewport_json)`,
    id, role === 'owner' ? 'dev' : role === 'guest' ? 'client' : role,
    typeof label === 'string' ? label.slice(0, 60) : null, now, now,
    typeof pin?.route === 'string' ? pin.route.slice(0, 1024) : null,
    pin?.viewport && [pin.viewport.width, pin.viewport.height, pin.viewport.dpr].every(Number.isFinite)
      ? JSON.stringify({ width: pin.viewport.width, height: pin.viewport.height, dpr: pin.viewport.dpr }) : null);
    return id;
  }

  sessionHistory() {
    return this.sql.exec('SELECT * FROM notebook_sessions ORDER BY started_at DESC LIMIT 200').toArray();
  }

  async manage(id, action, { hash, owner, ownerId = null, input, raw, fields, manifest, clientReview, changes, host }) {
    if (this.purged) {
      if (action === 'purge') {
        await this.purging;
        return json({ deleted: true });
      }
      throw invalidLink();
    }
    let session = this.store.current();
    if (!safeHash(hash, hash) || (session && this.roomId !== id)) throw invalidLink();
    if (session?.notebook && (this.ownerId() !== ownerId || !safeHash(hash, session.notebook.dev_key_hash))) throw invalidLink();
    if (action === 'purge') {
      if (!session) return json({ deleted: true });
      if (!session.notebook) throw invalidLink();
      this.purged = true;
      this.purging = this.ctx.storage.deleteAll();
      try { await this.purging; } catch (error) { this.purged = false; throw error; }
      for (const socket of this.ctx.getWebSockets()) socket.close(4010, 'Notebook deleted');
      return json({ deleted: true });
    }
    if (action === 'create') {
      if (!session) {
        this.roomId = id;
        this.ctx.storage.transactionSync(() => {
          this.store.create({ ...input, notebook: { ...fields, dev_key_hash: hash }, linkTtl: DEFAULT_LINK_TTL_MS });
          this.sql.exec('UPDATE sessions SET owner_id = ?', ownerId);
        });
        session = this.store.current();
        this.ctx.waitUntil(this.scheduleAlarm());
      } else if (!session.notebook) throw invalidLink();
    } else if (action === 'import' && session?.owner === owner) {
      if (!session.notebook) {
        const temporary = !!this.temporary;
        if (temporary && !ownerId) throw invalidLink();
        const promoteClientReview = temporary && clientReview === true;
        const fields = notebookFields({ ...session, ...(promoteClientReview ? { mode: 'client' } : {}),
          source: session.source || (session.local ? 'local' : 'url') });
        this.ctx.storage.transactionSync(() => {
          session = this.store.updateNotebook(session, { ...fields, dev_key_hash: hash }, undefined, DEFAULT_LINK_TTL_MS, promoteClientReview);
          this.sql.exec('UPDATE sessions SET owner_id = ?', ownerId);
          if (temporary) this.kv.delete(temporaryLifecycleKey);
        });
        if (temporary) {
          this.temporaryLifecycle = undefined;
          this.stopTemporary();
        }
        if (ownerId) for (const socket of this.ctx.getWebSockets('owner')) socket.close(4003, 'Notebook ownership updated');
        this.ctx.waitUntil(this.scheduleAlarm());
        this.broadcast();
      }
    } else if (['open', 'update'].includes(action) && session?.notebook) {
      if (action === 'update') {
        const source = Object.hasOwn(changes, 'preview_source') ? changes.preview_source : session.notebook.preview_source;
        const changedSource = normalizePreview(source) !== normalizePreview(session.notebook.preview_source);
        if (changes.port !== undefined) {
          if (reviewSource(source) !== 'local') throw new ReviewError(400, 'A port applies only to a localhost preview.');
          if (!Number.isInteger(changes.port) || changes.port < 1 || changes.port > 65535) {
            throw new ReviewError(400, 'Enter a local port between 1 and 65535.');
          }
        }
        raw = Object.hasOwn(changes, 'raw_source') ? changes.raw_source : changes.port !== undefined ?
          String(changes.port) : changedSource ? '' : session.notebook.raw_source;
        manifest = !changedSource && changes.raw_source === undefined ? session.notebook.folder_manifest : undefined;
        input = creationInput({ name: Object.hasOwn(changes, 'project_name') ? changes.project_name : session.name,
          mode: Object.hasOwn(changes, 'mode') ? changes.mode : session.mode,
          preview_source: source, raw_source: raw, port: changes.port }, host);
      }
      if (input) {
        const previousPreview = session.previewId;
        const fields = notebookFields(input, raw, manifest);
        if (Object.keys(fields).every(key => fields[key] === session.notebook[key]) &&
            fields.folder_manifest === session.notebook.folder_manifest) return json(this.notebookData(session));
        session = this.store.updateNotebook(session, { ...fields, dev_key_hash: hash }, input, DEFAULT_LINK_TTL_MS);
        if (this.relay.bridge && (!session.local || previousPreview !== session.previewId)) {
          const bridge = this.relay.bridge;
          this.relay.disconnect(bridge);
          bridge.close(1000, 'Preview source changed');
        }
        this.ctx.waitUntil(this.scheduleAlarm());
        this.broadcast();
      }
    } else throw invalidLink();
    return json(this.notebookData(session));
  }

  async notebookApi(request, [resource, noteId, action, extra]) {
    if (extra) throw invalidLink();
    const method = request.method;
    if (method !== 'GET') requireSameHost(request);
    const body = method === 'POST' ? await readJson(request) : {};
    const credential = bearer(request);
    const { session } = this.authenticate(request, resource !== 'canvas');
    if (resource === 'canvas' && !noteId && method === 'GET') {
      const route = new URL(request.url).searchParams.get('route');
      if (route !== null && !validRoute(route)) throw new ReviewError(400, 'Invalid preview route.');
      return json({ shapes: this.canvas.list(route === null ? undefined : routePath(route)) });
    }
    const agentCredential = credential?.startsWith('sn_agent_');
    const developerCredential = devKeyPattern.test(credential || '');
    const account = request.headers.get(userHeader);
    const claimPrincipal = agentCredential || developerCredential
      ? digest('claim-key:' + credential)
      : account ? digest('claim-account:' + account) : credential ? digest('claim-key:' + credential) : undefined;
    if (agentCredential || developerCredential) this.trackSession(request, 'mcp', 'Agent');
    if (resource === 'launcher' && !noteId && method === 'GET') {
      return reply(launcher, 200, { 'Content-Type': 'application/octet-stream',
        'Content-Disposition': 'attachment; filename="sitenote-mcp.cjs"' });
    }
    if (resource === 'share-link' && !noteId && ['GET', 'POST'].includes(method)) {
      const type = method === 'GET' ? 'get' : body.action === 'regenerate' && body.confirm !== true ? '' : body.action;
      if (method === 'POST') this.requireClientAccount(request, type);
      const next = this.store.notebookAccess(session, type, DEFAULT_LINK_TTL_MS, body.share_slug);
      if (next !== session) {
        this.broadcast();
        this.ctx.waitUntil(this.scheduleAlarm());
        await this.syncing;
      }
      const { active_share_slug, share_expires_at, share_link_status } = this.notebookMetadata(next);
      return json({ share_slug: active_share_slug, expires_at: share_expires_at, status: share_link_status,
        url: share_link_status === 'active' ? new URL('/r/' + active_share_slug, request.url).href : null });
    }
    if (resource === 'feedback' && !noteId && method === 'GET' && new URL(request.url).searchParams.has('inbox')) {
      const options = inboxQuery(new URL(request.url).searchParams);
      return json(selectInbox(session.notes.map(note => ({ ...publicNote(note), ...activeAiClaim(note) })), options));
    }
    if (resource === 'feedback' && noteId && method === 'GET') {
      const developer = this.developerApi(session.owner);
      if (!action) return json(developer.note(noteId));
      if (['before', 'after', 'crop'].includes(action)) return json(developer.snapshot(noteId, action));
    }
    if (resource === 'feedback' && !noteId && method === 'GET') return json({ notes: session.notes.map(publicNote),
      sessions: this.sessionHistory(), markups: this.canvas.list().map(shape => ({
        shape_id: shape.id, route_path: shape.route_path, type: shape.type, geo_kind: shape.geo_kind,
        bounds: { x: shape.x, y: shape.y, w: shape.w, h: shape.h }, color: shape.props.style.color,
        label_text: shape.props.text, connected_to: [shape.props.startBinding, shape.props.endBinding].filter(Boolean),
        author_role: shape.author_role
      })) });
    if (resource === 'feedback' && !noteId && method === 'POST') {
      return this.respond(this.store.add(session, 'owner', { text: body.text, operationId: body.operationId,
        author: 'Agent', viewport: { width: 1, height: 1 }, strokes: [], priority: body.priority, sendToAi: body.sendToAi }));
    }
    if (resource === 'feedback' && noteId && method === 'POST') {
      if (action === 'claim' || action === 'release') {
        if (agentCredential && body.force) throw new ReviewError(403, 'Use the developer review to force a release.');
        return json(this.store.updateAiClaim(session, noteId, action, body, { allowUnqueued: true, claimPrincipal }));
      }
      if (agentCredential && !['reply', 'resolve'].includes(action)) throw invalidLink();
      const note = session.notes.find(item => item.id === noteId);
      if (!note) throw new ReviewError(404, 'This review item could not be found.');
      if (action === 'repin') {
        const updated = this.store.repin(session, noteId, body);
        this.noteChanged(updated);
        return json({ note: publicNote(updated) });
      }
      if (action === 'reply') return this.respond(this.store.addReply(session, 'owner', noteId, body));
      if (action === 'resolve') {
        // The older resolve_annotation tool calls a fixed note "resolved".
        if (body.status !== undefined && !['fixed', 'resolved', 'open'].includes(body.status)) {
          throw new ReviewError(400, 'Choose fixed, or open when reopening a Slate note.');
        }
        if (body.status === 'open' && session.mode !== 'solo') {
          throw new ReviewError(403, 'Only the client can reopen this shared review note.');
        }
        const result = body.status === 'open'
          ? this.store.transition(session, 'owner', noteId, { ...body, feedback: body.fixSummary || 'Reopened by coding agent.' })
          : this.store.transition(session, 'owner', noteId, { ...body, status: 'fixed' }, {
              agent: true, claimPrincipal, autoClaim: developerCredential ? 'developer-key' : agentCredential ? 'personal-api-token' : undefined
            });
        return this.respond(result);
      }
    }
    throw invalidLink();
  }

  clearGuestDrafts() {
    for (const socket of this.ctx.getWebSockets('guest')) {
      const { id } = socket.deserializeAttachment();
      if (this.kv.delete(draftKey(id))) this.broadcast(JSON.stringify({ type: 'draft', id, draft: null }), 'owner');
    }
  }

  respond(result, delivery) {
    if (result.session) this.noteChanged(result.note);
    return json({ note: publicNote(result.note), replayed: !!result.replayed, delivery });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const { pathname: path } = url;
    const parts = path.split('/').slice(1);
    const method = request.method;
    const cors = parts[1] === 'widget' ? widgetHeaders(request) : undefined;
    try {
      this.requireTemporaryAccess();
      if (parts[0] === '_notebook' && method === 'POST') {
        const body = await readJson(request);
        this.requireTemporaryAccess();
        return await this.manage(parts[1], parts[2], body);
      }
      if (this.purged) throw invalidLink();
      if (path === '/_owner' && method === 'GET') {
        const current = this.store.current();
        if (!current?.notebook || current.owner !== bearer(request)) throw ownerRequired();
        return json({ registryHash: current.notebook.dev_key_hash, accountId: this.ownerId() });
      }
      if (['_create', '_temporary'].includes(parts[0]) && method === 'POST') {
        const input = creationInput(await readJson(request), url.host);
        this.requireTemporaryAccess();
        if (this.purged) throw invalidLink();
        const existing = this.store.current();
        const temporary = parts[0] === '_temporary';
        if (existing && (!input.operationId || existing.creationId !== input.operationId)) {
          throw new ReviewError(409, 'This review ID is already in use.');
        }
        if (existing && temporary !== !!this.temporary) throw new ReviewError(409, 'This review was already saved.');
        this.roomId ??= parts[1];
        if (temporary) {
          input.mode = 'solo';
          if (existing) return json(this.store.create(input));
          const duration = temporaryLifetime(this.env);
          const expiresAt = Date.now() + duration;
          this.temporary = { expiresAt, images: new Map(), sockets: new Map() };
          let created;
          try { created = this.store.create(input); }
          catch (error) { this.stopTemporary(); throw error; }
          // Keep only lifecycle metadata across a restart, never the temporary
          // notebook itself. Retain a bounded tombstone for idempotent retries.
          this.temporaryLifecycle = { expiresAt, purgeAt: expiresAt + duration };
          this.kv.put(temporaryLifecycleKey, this.temporaryLifecycle);
          await this.ctx.storage.setAlarm(expiresAt);
          return json(created);
        }
        return json(this.store.create(input));
      }
      if (path === '/mcp') return await this.mcp(request);
      if (path === livePath || parts[0] === 'relay') return this.upgrade(request, path);
      if (parts[0] === 'preview') return this.relay.fetch(request, parts[1]);
      if (parts[0] !== 'api') throw invalidLink();
      if (parts[1] === 'notebooks' && parts[2] === this.roomId) {
        if (parts[3] === 'assets') {
          const origin = request.headers.get('Origin');
          const crossOrigin = origin && origin !== url.origin;
          const current = this.store.current();
          const stage = crossOrigin && !current?.local && current?.url && new URL(current.url).origin === origin && widgetHeaders(request);
          if (method === 'OPTIONS' && stage) return reply(null, 204, { ...stage,
            'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-Content-SHA256', 'Access-Control-Allow-Methods': 'PUT' });
          if (method === 'PUT' && !stage) requireSameHost(request);
          const result = await this.assets.fetchAsset(request, parts.slice(4), () => {
            const actor = this.authenticate(request);
            if (crossOrigin && (!stage || actor.role !== 'guest' || method !== 'PUT')) throw invalidLink();
            return actor;
          });
          if (!stage) return result;
          const headers = new Headers(result.headers);
          for (const [name, value] of Object.entries(stage)) headers.set(name, value);
          return new Response(result.body, { status: result.status, headers });
        }
        return await this.notebookApi(request, parts.slice(3));
      }

      if (parts[1] === 'rooms' && parts[2] === this.roomId && parts[3] === 'capture' && parts.length === 4 && method === 'POST') {
        const key = bearer(request);
        const allowed = () => {
          const session = this.store.find(key);
          if (!key || !session || session.guest !== key || session.local || !session.url || this.purged) {
            throw this.guestError(key) || invalidLink();
          }
          return session.url;
        };
        const target = allowed();
        const body = await readJson(request);
        if (allowed() !== target || body.url !== target || Object.keys(body).some(k => !['url', 'width', 'height'].includes(k))) {
          return apiError(403, 'Cloud Render is restricted to this room’s Live URL.');
        }
        if (!hasCloudConsent(request)) return cloudConsentRequired();
        // Synchronous durable storage serializes admission across all guests
        // and tabs, including after hibernation and invitation rotation.
        const now = Date.now();
        const recent = (this.kv.get('guestCaptures') || []).filter(time => time > now - 60000);
        if (recent.length >= 6 || this.guestRendering) {
          return apiError(429, 'Room capture limit reached. Retry in a minute.', undefined, { 'Retry-After': '60' });
        }
        this.kv.put('guestCaptures', [...recent, now]);
        this.guestRendering = true;
        try {
          const result = await captureRequest(request, this.env, null, false, { ...body, url: target });
          if (allowed() !== target) throw invalidLink();
          return result;
        } finally { this.guestRendering = false; }
      }

      if (parts[1] === 'rooms' && parts[3] === 'snapshots' && parts.length === 5 && ['GET', 'HEAD'].includes(method)) {
        const key = bearer(request);
        const current = this.store.current();
        const session = current && this.canAccess(request, current) ? current : this.store.find(key);
        if (!session && this.guestError(key)) throw this.guestError(key);
        const image = session && parts[2] === this.roomId && this.store.snapshotBytes(session, parts[4]);
        if (!image) throw new ReviewError(404, 'This snapshot could not be found.');
        return reply(method === 'HEAD' ? null : image, 200, { 'Content-Type': 'image/webp' });
      }

      if (parts[1] === 'widget' && ['GET', 'POST'].includes(method)) {
        const key = bearer(request);
        const body = method === 'POST' ? await readJson(request) : undefined;
        const session = this.store.find(key);
        if (!session && this.guestError(key)) throw this.guestError(key);
        if (!session || session.local || key !== session.guest || widgetId(session) !== parts[2] ||
            new URL(session.url).origin !== cors?.['Access-Control-Allow-Origin']) {
          throw new ReviewError(403, 'Use the current widget invitation on the configured staging site.');
        }
        if (method === 'GET') return json({ notebook_id: session.notebook ? this.roomId : null }, 200, cors);
        const reviewSessionId = this.trackSession(request, 'guest', body.author, body.pin);
        const result = this.store.add(session, 'guest', body, { widget: true, reviewSessionId });
        if (result.session) { this.clearGuestDrafts(); this.noteChanged(result.note); }
        return json({ note: publicNote(result.note), replayed: !!result.replayed }, 200, cors);
      }

      const writes = ['POST', 'DELETE'].includes(method);
      if (writes) requireSameHost(request);
      const body = writes ? await readJson(request) : undefined;
      this.requireTemporaryAccess();
      if (this.purged) throw invalidLink();
      const key = parts[1] === 'dev' ? bearer(request) : parts[2];
      const session = this.store.find(key);
      if (parts[1] === 'dev') {
        const current = this.store.current();
        if (!current || !this.canAccess(request, current)) throw ownerRequired();
        return await this.developer(current, parts.slice(2), method, body, url.origin);
      }
      if (parts[1] !== 'session' || !session) throw this.guestError(key) || invalidLink();
      const role = session.owner === key ? 'owner' : 'guest';
      if (role === 'owner') this.requireOwner(request);
      const [resource, noteId, action, extra] = parts.slice(3);
      if (extra) throw invalidLink();
      if (method === 'GET' && !resource) {
        this.trackSession(request, role);
        return json(this.view(session, role));
      }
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
        this.requireClientAccount(request, body.action);
        const next = session.notebook
          ? this.store.notebookAccess(session, body.action === 'invite' ? 'renew' : body.action, DEFAULT_LINK_TTL_MS, body.guest)
          : this.store.setClientAccess(session, body.action, body.guest, body.expiresInDays);
        if (next !== session) {
          this.broadcast(changed, 'owner');
          this.ctx.waitUntil(this.scheduleAlarm());
          if (next.notebook) await this.syncing;
        }
        return json({ guest: next.guest, guestExpiresAt: next.guestExpiresAt });
      }
      if (resource !== 'notes') throw invalidLink();
      if (method === 'POST' && !noteId) {
        const reviewSessionId = this.trackSession(request, role, body.author, body.pin);
        const save = (hasCanvasSketch, canvasMarks) => this.store.add(session, role, body, { reviewSessionId, hasCanvasSketch, canvasMarks });
        if (body.canvas_ops !== undefined && !session.notebook) throw new ReviewError(400, 'This review does not support canvas shapes.');
        const result = body.canvas_ops === undefined ? save() : this.canvas.commit(body, session, role, reviewSessionId, save);
        if (role === 'guest' && result.session) this.clearGuestDrafts();
        return this.respond(result, role === 'owner' && body.sendToAi === true ? 'queued' : undefined);
      }
      if (method === 'GET' && noteId && action === 'sketch') {
        const note = session.notes.find(item => item.id === noteId);
        const shapes = this.canvas.noteSketch(note);
        if (!shapes) throw new ReviewError(404, 'This note has no saved drawing.');
        return json({ shapes }, 200, privateHeaders);
      }
      if (method === 'POST' && noteId && action === 'replies') return this.respond(this.store.addReply(session, role, noteId, body));
      if (method === 'POST' && noteId && action === 'before') return this.respond(this.store.attachBefore(session, role, noteId, body));
      if (method === 'POST' && action === 'ai') {
        if (role !== 'owner') throw new ReviewError(403, 'Only the developer can queue a note for AI.');
        return this.respond(this.store.requestAi(session, noteId, body), 'queued');
      }
      if (method === 'POST' && noteId && !action) return this.respond(this.store.transition(session, role, noteId, body));
      if (method === 'DELETE' && noteId && !action) {
        const file = session.notes.find(item => item.id === noteId);
        const next = this.ctx.storage.transactionSync(() => {
          if (session.notebook && file?.version === body.version && (role === 'owner' || file.role === 'guest')) {
            this.canvas.removeNote(file, session.notes);
          }
          return this.store.deleteNote(session, noteId, body.version, role);
        });
        if (next) this.noteChanged({ id: noteId, deleted: true });
        return json({ deleted: true });
      }
      throw invalidLink();
    } catch (error) { return failure(error, cors); }
  }

  developerApi(owner) {
    return developerReview(this.store, owner, () => !!this.relay.bridge, () => this.broadcast(),
      note => this.canvas.withMarkBounds(note));
  }

  async developer(session, [resource, id, action, extra], method, body, origin) {
    if (resource === 'bridge' && id === 'health' && !action && method === 'GET') {
      if (!session.local) throw new ReviewError(400, 'Choose a localhost or file preview to check a bridge.');
      const bridge = this.relay.bridge;
      const capability = session.previewAccessId || session.previewId;
      const start = Date.now();
      const response = bridge && await this.relay.fetch(new Request(new URL('/preview/' + capability + '/', origin),
        { method: 'HEAD', signal: AbortSignal.timeout(4000) }), capability);
      const csp = response?.headers.get('Content-Security-Policy');
      const observation = {
        tunnel: { reachable: !!response && ![429, 499, 502, 503, 504].includes(response.status),
          roundTripMs: response ? Date.now() - start : null, targetStatus: response?.status ?? null },
        websocket: { upgraded: !!bridge, developmentOptIn: this.relay.hmrReady(bridge),
          openDevelopmentChannels: this.relay.hmr.size },
        framing: { verified: !!csp && /frame-ancestors 'self'/.test(csp) &&
          !response.headers.has('X-Frame-Options') }
      };
      await response?.body?.cancel();
      return json(observation);
    }
    if (resource === 'bridge' && method === 'GET' && !id) {
      if (!session.local) throw new ReviewError(400, 'Choose a localhost or file preview to start a bridge.');
      return json({ role: 'owner', previewId: session.previewId, owner_key: session.owner });
    }
    const api = this.developerApi(session.owner);
    if (method === 'GET' && resource === 'notes' && action === 'snapshot' && extra) return json(api.snapshot(id, extra));
    if (method === 'GET' && resource === 'review' && !id) return json(await this.reviewNotebook(api, session, origin));
    if (resource === 'notes' && !extra) {
      if (method === 'POST' && ['fix', 'claim', 'release', 'reply'].includes(action)) return json(api[action](id, body));
      if (method === 'GET' && !action) return json(api.note(id));
    }
    throw new ReviewError(404, 'This review item could not be found.');
  }

  async reviewNotebook(api, session, origin) {
    if (!session.notebook) return api.review();
    const ownerId = this.ownerId();
    const registry = developerRegistry(this.env, session.notebook.dev_key_hash);
    const state = await registry.fetch('https://notebook.internal/_state?id=' + this.roomId, {
      headers: ownerId ? { [userHeader]: ownerId } : {}
    });
    const { is_archived, archive_updated_at } = await state.json();
    const data = this.notebookData(this.store.current());
    const notebook = serializeNotebook({ ...data.metadata, ...data, notebook_id: this.roomId, is_archived,
      updated_at: Math.max(data.metadata.updated_at, archive_updated_at ?? 0) }, { includeSecrets: true, origin });
    return { ...api.review(), ...notebook };
  }

  async mcp(request) {
    const key = bearer(request);
    const session = this.store.find(key);
    if (!session || session.owner !== key) {
      return apiError(401, 'Use the developer review credential.', ownerRequired(), { 'WWW-Authenticate': 'Bearer' });
    }
    return mcpHttp(request, () => {
      this.requireTemporaryAccess();
      const api = this.developerApi(key);
      return createReviewMcp({ ...api, review: () => this.reviewNotebook(api, session, new URL(request.url).origin) });
    });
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
