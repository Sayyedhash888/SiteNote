import { DurableObject } from 'cloudflare:workers';
import { createHash, randomBytes } from 'node:crypto';
import { devKeyPattern, matchNotebook, normalizeProjectSlug, normalizeSource, notebookIdPattern } from '../public/notebook-normalize.mjs';
import { creationInput } from '../review-input.js';
import { ReviewError } from '../review-model.js';
import { bearer, failure, json, operationId, readJson, requireSameHost, roomToken } from './worker-http.js';

export const devHash = key => createHash('sha256').update(key).digest('hex');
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
  }

  first(query, ...params) { return [...this.sql.exec(query, ...params)][0]; }

  rows() {
    return this.sql.exec('SELECT * FROM notebooks_index ORDER BY last_opened_at DESC').toArray().map(row => ({
      ...JSON.parse(row.payload), notebook_id: row.notebook_id, is_archived: !!row.is_archived, pending: !!row.pending,
      last_opened_at: row.last_opened_at, revision: row.revision
    }));
  }

  list() {
    const active = this.first('SELECT * FROM active_focus WHERE id = 1')?.active_notebook_id;
    return {
      active_notebook_id: active ?? null,
      mcp_last_seen_at: this.ctx.storage.kv.get('mcpLastSeen') ?? null,
      notebooks: this.rows().filter(row => !row.pending).map(({ pending, revision, ...row }) => ({
        ...row, is_active: !row.is_archived && row.notebook_id === active,
        share_link_status: row.active_share_slug && row.share_expires_at <= Date.now() ? 'expired' : row.share_link_status
      }))
    };
  }

  reserve(id, fields) {
    this.sql.exec('INSERT OR IGNORE INTO notebooks_index (notebook_id, payload, last_opened_at) VALUES (?, ?, ?)',
      id, JSON.stringify(fields), Date.now());
  }

  sync(id, data, allowInsert = false) {
    const { revision, ...fields } = data;
    if (allowInsert) this.reserve(id, fields);
    this.sql.exec(`UPDATE notebooks_index SET payload = ?, pending = 0, revision = ?
      WHERE notebook_id = ? AND revision <= ? AND pending <> 2`, JSON.stringify(fields), revision, id, revision);
  }

  focus(id) {
    this.sql.exec(`INSERT INTO active_focus VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET active_notebook_id = excluded.active_notebook_id, updated_at = excluded.updated_at`, id, Date.now());
    this.sql.exec('UPDATE notebooks_index SET last_opened_at = ? WHERE notebook_id = ?', Date.now(), id);
  }

  async room(id, hash, action, body = {}) {
    const ns = this.env.REVIEW_ROOM;
    const response = await ns.get(ns.idFromName(id)).fetch('https://notebook.internal/_notebook/' + id + '/' + action,
      { method: 'POST', body: JSON.stringify({ ...body, hash }) });
    const result = await response.json();
    if (!response.ok) throw new ReviewError(response.status, result.error);
    return result;
  }

  async open(request, hash) {
    const body = await readJson(request);
    const op = request.headers.get('Idempotency-Key') || body.operationId;
    if (!operationId.test(op || '')) throw new ReviewError(400, 'A valid request ID is required.');
    const host = new URL(request.url).host;
    if (body.selected_notebook_id && !body.start_fresh) {
      const found = this.rows().find(row => row.notebook_id === body.selected_notebook_id && !row.pending && !row.is_archived);
      if (!found) throw notFound();
      const result = await this.room(found.notebook_id, hash, 'open');
      this.sync(found.notebook_id, result.metadata);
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
    const rows = this.rows();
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
      const result = await this.room(target.notebook_id, hash, 'open', { input, raw, manifest });
      this.sync(target.notebook_id, result.metadata);
      this.focus(target.notebook_id);
      return json({ ...result, notebook_id: target.notebook_id, resumed: true });
    }
    const input = creationInput(inputBody, host);
    if (raw && !normal.normalized_source) throw new ReviewError(400, 'Enter a valid preview source.');
    const id = target?.notebook_id ?? randomBytes(16).toString('hex');
    this.ctx.storage.transactionSync(() => {
      this.reserve(id, fields);
      this.sql.exec('INSERT OR IGNORE INTO create_requests VALUES (?, ?, ?)', op, id, signature);
    });
    const result = await this.room(id, hash, 'create', { input, raw, fields });
    this.sync(id, result.metadata);
    this.focus(id);
    return json({ ...result, notebook_id: id, resumed: !!target });
  }

  async fetch(request) {
    const url = new URL(request.url);
    try {
      if (url.pathname === '/_sync' && request.method === 'POST') {
        const { id, metadata } = await readJson(request);
        this.sync(id, metadata);
        return json({ ok: true });
      }
      const key = bearer(request) || '';
      if (!devKeyPattern.test(key)) throw new ReviewError(401, 'Use your SiteNote developer key.');
      const hash = devHash(key);
      const path = url.pathname;
      const method = request.method;
      if (method !== 'GET') requireSameHost(request);
      if (path === '/api/notebooks' && method === 'GET') return json(this.list());
      if (path === '/api/notebooks/open-or-create' && method === 'POST') return await this.open(request, hash);
      if (path === '/api/notebooks/import' && method === 'POST') {
        const { owner } = await readJson(request);
        if (!roomToken.test(owner || '')) throw notFound();
        const id = owner.slice(0, 32);
        const result = await this.room(id, hash, 'import', { owner });
        this.sync(id, result.metadata, true);
        return json({ notebook_id: id });
      }
      if (path === '/api/dev/mcp-heartbeat' && method === 'POST') {
        this.ctx.storage.kv.put('mcpLastSeen', Date.now());
        return json(this.list());
      }
      if (path === '/api/dev/active-notebook') {
        if (method === 'GET') return json(this.list());
        if (method !== 'POST') throw notFound();
        const { notebook_id: id } = await readJson(request);
        if (!notebookIdPattern.test(id || '') || !this.rows().some(row => row.notebook_id === id && !row.is_archived && !row.pending)) throw notFound();
        this.focus(id);
        return json({ notebook_id: id, mcp_last_seen_at: this.ctx.storage.kv.get('mcpLastSeen') ?? null });
      }
      const [, , , id, action, extra] = path.split('/');
      if (!notebookIdPattern.test(id || '') || extra) throw notFound();
      const row = this.rows().find(item => item.notebook_id === id && (!item.pending || method === 'DELETE'));
      if (!row) throw notFound();
      if (action === 'archive' && method === 'POST') {
        const { archived } = await readJson(request);
        this.sql.exec('UPDATE notebooks_index SET is_archived = ? WHERE notebook_id = ? AND pending = 0', archived === false ? 0 : 1, id);
        if (archived !== false) this.sql.exec('DELETE FROM active_focus WHERE active_notebook_id = ?', id);
        return json(this.list());
      }
      if (!action && method === 'DELETE' && row.is_archived) {
        this.sql.exec('UPDATE notebooks_index SET pending = 2 WHERE notebook_id = ?', id);
        try { await this.room(id, hash, 'purge'); } catch (error) {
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
        const result = await this.room(id, hash, 'open', { input, raw });
        this.sync(id, result.metadata);
        return json(result.metadata);
      }
      throw notFound();
    } catch (error) { return failure(error); }
  }
}
