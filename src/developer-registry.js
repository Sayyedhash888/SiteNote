import { DurableObject } from 'cloudflare:workers';
import { createHash, randomBytes } from 'node:crypto';
import { devKeyPattern, matchNotebook, normalizeProjectSlug, normalizeSource, notebookIdPattern } from '../public/notebook-normalize.mjs';
import { creationInput } from '../review-input.js';
import { ReviewError } from '../review-model.js';
import { bearer, failure, json, operationId, readJson, requireSameHost, roomToken } from './worker-http.js';
import { legacyCreateHeader, userHeader } from './auth.js';

export const devHash = key => createHash('sha256').update(key).digest('hex');
export const accountHash = userId => devHash('clerk:' + userId);
export const agentKeyPattern = /^sn_agent_([A-Za-z0-9_-]{43})_[A-Za-z0-9_-]{24}$/;
export const developerRegistry = (env, hash) => env.DEVELOPER_REGISTRY.get(env.DEVELOPER_REGISTRY.idFromName(hash));
export function notebookFields(input, rawSource, manifest) {
  const preview_source = { url: 'live_url', local: 'localhost', file: 'file_folder' }[input.source];
  const raw_source = rawSource || input.url || String(input.port ?? '');
  return {
    project_name: input.name, project_slug: normalizeProjectSlug(input.name),
    mode: input.mode === 'solo' ? 'flight_deck' : 'client_review', preview_source, raw_source,
    ...normalizeSource(preview_source, raw_source, manifest),
    ...(preview_source === 'file_folder' && /^[a-f0-9]{64}$/.test(manifest || '') ? { folder_manifest: manifest } : {})
  };
}

function notFound() { return new ReviewError(404, 'This notebook could not be found.'); }

export class DeveloperRegistryDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS notebooks_index (
        notebook_id TEXT PRIMARY KEY, payload TEXT NOT NULL, is_archived INTEGER NOT NULL DEFAULT 0,
        last_opened_at INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0, pending INTEGER NOT NULL DEFAULT 1,
        project_slug TEXT GENERATED ALWAYS AS (json_extract(payload, '$.project_slug')) VIRTUAL,
        normalized_source TEXT GENERATED ALWAYS AS (json_extract(payload, '$.normalized_source')) VIRTUAL
      );
      CREATE INDEX IF NOT EXISTS idx_notebooks_slug ON notebooks_index(project_slug);
      CREATE INDEX IF NOT EXISTS idx_notebooks_norm_source ON notebooks_index(normalized_source);
      CREATE INDEX IF NOT EXISTS idx_notebooks_last_opened ON notebooks_index(last_opened_at DESC);
      CREATE TABLE IF NOT EXISTS active_focus (id INTEGER PRIMARY KEY CHECK (id = 1),
        active_notebook_id TEXT, updated_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS create_requests (
        operation_id TEXT PRIMARY KEY, notebook_id TEXT NOT NULL, signature TEXT NOT NULL
      );
    `);
    if (!this.sql.exec('PRAGMA table_info(notebooks_index)').toArray().some(column => column.name === 'owner_id')) {
      this.sql.exec('ALTER TABLE notebooks_index ADD COLUMN owner_id TEXT');
    }
  }

  first(query, ...params) { return [...this.sql.exec(query, ...params)][0]; }

  rows(ownerId) {
    return this.sql.exec('SELECT * FROM notebooks_index WHERE owner_id IS ? ORDER BY last_opened_at DESC', ownerId).toArray().map(row => ({
      ...JSON.parse(row.payload), notebook_id: row.notebook_id, is_archived: !!row.is_archived, pending: !!row.pending,
      last_opened_at: row.last_opened_at, revision: row.revision
    }));
  }

  list(ownerId) {
    const active = this.first('SELECT * FROM active_focus WHERE id = 1')?.active_notebook_id;
    return {
      active_notebook_id: active ?? null,
      mcp_last_seen_at: this.ctx.storage.kv.get('mcpLastSeen') ?? null,
      notebooks: this.rows(ownerId).filter(row => !row.pending).map(({ pending, revision, ...row }) => ({
        ...row, is_active: !row.is_archived && row.notebook_id === active,
        share_link_status: row.active_share_slug && row.share_expires_at <= Date.now() ? 'expired' : row.share_link_status
      }))
    };
  }

  reserve(id, fields, ownerId) {
    this.sql.exec('INSERT OR IGNORE INTO notebooks_index (notebook_id, payload, last_opened_at, owner_id) VALUES (?, ?, ?, ?)',
      id, JSON.stringify(fields), Date.now(), ownerId);
  }

  sync(id, data, ownerId, allowInsert = false) {
    const { revision, ...fields } = data;
    if (allowInsert) this.reserve(id, fields, ownerId);
    this.sql.exec(`UPDATE notebooks_index SET payload = ?, pending = 0, revision = ?
      WHERE notebook_id = ? AND revision <= ? AND pending <> 2 AND owner_id IS ?`, JSON.stringify(fields), revision, id, revision, ownerId);
  }

  focus(id) {
    this.sql.exec(`INSERT INTO active_focus VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET active_notebook_id = excluded.active_notebook_id, updated_at = excluded.updated_at`, id, Date.now());
    this.sql.exec('UPDATE notebooks_index SET last_opened_at = ? WHERE notebook_id = ?', Date.now(), id);
  }

  async room(id, hash, ownerId, action, body = {}) {
    const ns = this.env.REVIEW_ROOM;
    const response = await ns.get(ns.idFromName(id)).fetch('https://notebook.internal/_notebook/' + id + '/' + action,
      { method: 'POST', body: JSON.stringify({ ...body, hash, ownerId }) });
    const result = await response.json();
    if (!response.ok) throw new ReviewError(response.status, result.error);
    return result;
  }

  async open(request, hash, ownerId) {
    const body = await readJson(request);
    const op = request.headers.get('Idempotency-Key') || body.operationId;
    if (!operationId.test(op || '')) throw new ReviewError(400, 'A valid request ID is required.');
    const host = new URL(request.url).host;
    if (body.selected_notebook_id && !body.start_fresh) {
      const found = this.rows(ownerId).find(row => row.notebook_id === body.selected_notebook_id && !row.pending && !row.is_archived);
      if (!found) throw notFound();
      const result = await this.room(found.notebook_id, hash, ownerId, 'open');
      this.sync(found.notebook_id, result.metadata, ownerId);
      this.focus(found.notebook_id);
      return json({ ...result, notebook_id: found.notebook_id, resumed: true });
    }
    const source = { live_url: 'url', localhost: 'local', file_folder: 'file' }[body.preview_source];
    const mode = { client_review: 'client', flight_deck: 'solo' }[body.mode];
    const raw = typeof body.raw_source === 'string' ? body.raw_source.trim() : '';
    if (!source || !mode || raw.length > 2048) throw new ReviewError(400, 'Choose a notebook mode and preview source.');
    const manifest = body.folder_manifest;
    const normal = normalizeSource(body.preview_source, raw, manifest);
    const inputBody = { name: body.project_name, source, mode, operationId: op };
    if (source === 'url' && raw) inputBody.url = raw.includes('://') ? raw : 'https://' + raw;
    if (source === 'local' && raw) inputBody.port = Number(normal.source_origin?.split(':').at(-1));
    if (typeof body.project_name !== 'string') throw new ReviewError(400, 'Enter a project name.');
    const fields = notebookFields(inputBody, raw, manifest);
    const signature = JSON.stringify({ fields, fresh: !!body.start_fresh, update: !!body.update_source });
    const reservation = this.first('SELECT * FROM create_requests WHERE operation_id = ?', op);
    const rows = this.rows(ownerId);
    const { match, conflict } = reservation ? {} : matchNotebook(rows, { ...fields,
      start_fresh: !!body.start_fresh, update_source: body.update_source === true });
    if (conflict) return json({ code: 'SOURCE_CONFLICT', error: 'This project already has a different preview source.', notebook: conflict }, 409);
    if (reservation && reservation.signature !== signature) throw new ReviewError(409, 'This request ID is already in use.');
    const reserved = reservation && rows.find(row => row.notebook_id === reservation.notebook_id && !row.is_archived);
    if (reservation && !reserved) throw notFound();
    const target = reserved || match;
    if (target && !target.pending) {
      const update = !reservation && !!normal.normalized_source &&
        (body.update_source === true || target.source_origin === normal.source_origin) &&
        target.normalized_source !== normal.normalized_source;
      const input = update ? creationInput({ ...inputBody, name: target.project_name }, host) : undefined;
      const result = await this.room(target.notebook_id, hash, ownerId, 'open', { input, raw, manifest });
      this.sync(target.notebook_id, result.metadata, ownerId);
      this.focus(target.notebook_id);
      return json({ ...result, notebook_id: target.notebook_id, resumed: true });
    }
    if (!ownerId && request.headers.get(legacyCreateHeader) !== 'true') {
      throw new ReviewError(401, 'Sign in to create a notebook.');
    }
    const input = creationInput(inputBody, host);
    if (raw && !normal.normalized_source) throw new ReviewError(400, 'Enter a valid preview source.');
    const id = target?.notebook_id ?? randomBytes(16).toString('hex');
    this.ctx.storage.transactionSync(() => {
      this.reserve(id, fields, ownerId);
      this.sql.exec('INSERT OR IGNORE INTO create_requests VALUES (?, ?, ?)', op, id, signature);
    });
    const result = await this.room(id, hash, ownerId, 'create', { input, raw, fields });
    this.sync(id, result.metadata, ownerId);
    this.focus(id);
    return json({ ...result, notebook_id: id, resumed: !!target });
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/_sync' && request.method === 'POST') {
        const { id, metadata, ownerId = null } = await readJson(request);
        this.sync(id, metadata, ownerId);
        return json({ ok: true });
      }
      const key = bearer(request) || '';
      const path = url.pathname;
      const method = request.method;
      const kv = this.ctx.storage.kv;
      const agent = agentKeyPattern.test(key) && key === kv.get('agentKey');
      const ownerId = request.headers.get(userHeader) || (agent ? kv.get('ownerId') : null);
      if (path === '/_agent' && method === 'GET') return new Response(null, { status: agent ? 204 : 401 });
      if ((agent && !['/api/dev/mcp-heartbeat', '/api/notebooks', '/api/notebooks/open-or-create'].includes(path)) ||
          (!agent && !ownerId && !devKeyPattern.test(key))) {
        throw new ReviewError(401, 'Use your SiteNote developer key or sign in.');
      }
      const hash = ownerId ? accountHash(ownerId) : agent ? Buffer.from(agentKeyPattern.exec(key)[1], 'base64url').toString('hex') : devHash(key);
      if (method !== 'GET') requireSameHost(request);
      if (path === '/api/dev/agent-key' && method === 'POST' && (ownerId || request.headers.get(legacyCreateHeader) === 'true') && !agent) {
        let agentKey = kv.get('agentKey');
        if (!agentKey) {
          agentKey = 'sn_agent_' + Buffer.from(hash, 'hex').toString('base64url') + '_' + randomBytes(18).toString('base64url');
          this.ctx.storage.transactionSync(() => {
            if (ownerId) kv.put('ownerId', ownerId);
            kv.put('agentKey', agentKey);
          });
        }
        return json({ agentKey });
      }
      if (path === '/api/notebooks' && method === 'GET') {
        const library = this.list(ownerId);
        if (agent) library.notebooks = library.notebooks.map(({ active_share_slug, ...row }) => row);
        return json(library);
      }
      if (path === '/api/notebooks/open-or-create' && method === 'POST') {
        const response = await this.open(request, hash, ownerId);
        if (!agent || !response.ok) return response;
        const { notebook_id, resumed } = await response.json();
        return json({ notebook_id, resumed });
      }
      if (path === '/api/notebooks/import' && method === 'POST') {
        const { owner, clientReview } = await readJson(request);
        if (!roomToken.test(owner || '')) throw notFound();
        const id = owner.slice(0, 32);
        const result = await this.room(id, hash, ownerId, 'import', { owner, clientReview: clientReview === true });
        this.sync(id, result.metadata, ownerId, true);
        return json({ notebook_id: id, guest: result.guest });
      }
      if (path === '/api/dev/mcp-heartbeat' && method === 'POST') {
        this.ctx.storage.kv.put('mcpLastSeen', Date.now());
        const library = this.list(ownerId);
        if (agent) library.notebooks = library.notebooks.map(({ active_share_slug, ...row }) => row);
        return json(library);
      }
      if (path === '/api/dev/active-notebook') {
        if (method === 'GET') return json(this.list(ownerId));
        if (method !== 'POST') throw notFound();
        const { notebook_id: id } = await readJson(request);
        if (!notebookIdPattern.test(id || '') || !this.rows(ownerId).some(row => row.notebook_id === id && !row.is_archived && !row.pending)) throw notFound();
        this.focus(id);
        return json({ notebook_id: id, mcp_last_seen_at: this.ctx.storage.kv.get('mcpLastSeen') ?? null });
      }
      const [, , , id, action, extra] = path.split('/');
      if (!notebookIdPattern.test(id || '') || extra) throw notFound();
      const row = this.rows(ownerId).find(item => item.notebook_id === id && (!item.pending || method === 'DELETE'));
      if (!row) throw notFound();
      if (action === 'archive' && method === 'POST') {
        const { archived } = await readJson(request);
        this.sql.exec('UPDATE notebooks_index SET is_archived = ? WHERE notebook_id = ? AND pending = 0', archived === false ? 0 : 1, id);
        if (archived !== false) this.sql.exec('DELETE FROM active_focus WHERE active_notebook_id = ?', id);
        return json(this.list(ownerId));
      }
      if (!action && method === 'DELETE' && row.is_archived) {
        this.sql.exec('UPDATE notebooks_index SET pending = 2 WHERE notebook_id = ?', id);
        try { await this.room(id, hash, ownerId, 'purge'); } catch (error) {
          this.sql.exec('UPDATE notebooks_index SET pending = 0 WHERE notebook_id = ? AND pending = 2', id);
          throw error;
        }
        this.ctx.storage.transactionSync(() => {
          this.sql.exec('DELETE FROM notebooks_index WHERE notebook_id = ?', id);
          this.sql.exec('DELETE FROM create_requests WHERE notebook_id = ?', id);
        });
        return json({ deleted: true });
      }
      if (action === 'source' && method === 'POST') {
        const { preview_source: type, raw_source: raw } = await readJson(request);
        const source = { live_url: 'url', localhost: 'local', file_folder: 'file' }[type];
        if (!source || typeof raw !== 'string' || raw.length > 2048) throw new ReviewError(400, 'Choose a valid preview source.');
        const { normalized_source, source_origin } = normalizeSource(type, raw);
        if (!normalized_source && source !== 'file') throw new ReviewError(400, 'Choose a valid preview source.');
        const input = creationInput({ name: row.project_name, source, mode: row.mode === 'flight_deck' ? 'solo' : 'client',
          url: raw.includes('://') ? raw : 'https://' + raw, port: Number(source_origin?.split(':').at(-1)) }, url.host);
        const result = await this.room(id, hash, ownerId, 'open', { input, raw });
        this.sync(id, result.metadata, ownerId);
        return json(result.metadata);
      }
      throw notFound();
    } catch (error) { return failure(error); }
  }
}
