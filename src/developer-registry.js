import { DurableObject } from 'cloudflare:workers';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { matchNotebook, modeLabel, normalizeMode, normalizeProjectSlug, normalizeSource, notebookIdPattern } from '../public/notebook-normalize.mjs';
import { serializeNotebook } from '../notebook-serializer.mjs';
import { creationInput } from '../review-input.js';
import { ReviewError } from '../review-model.js';
import { apiError, bearer, failure, json, operationId, readJson, requireSameHost, roomToken } from './worker-http.js';
import { accountRequired, agentHeader, authError, legacyCreateHeader, scopeHeader, userHeader } from './auth.js';

export const developerRegistry = (env, hash) => env.DEVELOPER_REGISTRY.get(env.DEVELOPER_REGISTRY.idFromName(hash));
export function notebookFields(input, rawSource, manifest) {
  const preview_source = { url: 'live_url', local: 'localhost', file: 'file_folder' }[input.source];
  const raw_source = rawSource || input.url || String(input.port ?? '');
  return {
    project_name: input.name, project_slug: normalizeProjectSlug(input.name),
    mode: normalizeMode(input.mode), preview_source, raw_source,
    ...normalizeSource(preview_source, raw_source, manifest),
    ...(preview_source === 'file_folder' && /^[a-f0-9]{64}$/.test(manifest || '') ? { folder_manifest: manifest } : {})
  };
}

function notFound() { return new ReviewError(404, 'This notebook could not be found.'); }

export class DeveloperRegistryDO extends DurableObject {
  async cloudMode(hostname, remember) {
    const key = 'capture_mode:' + hostname;
    if (remember) {
      await this.ctx.storage.put(key, { mode: 'cloud_browser', expires: Date.now() + 7 * 86400000 });
      return true;
    }
    const entry = await this.ctx.storage.get(key);
    if (entry && entry.expires <= Date.now()) await this.ctx.storage.delete(key);
    return entry?.mode === 'cloud_browser' && entry.expires > Date.now();
  }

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
    const columns = this.sql.exec('PRAGMA table_info(notebooks_index)').toArray().map(column => column.name);
    if (!columns.includes('owner_id')) {
      this.sql.exec('ALTER TABLE notebooks_index ADD COLUMN owner_id TEXT');
    }
    if (!columns.includes('archive_updated_at')) {
      this.sql.exec('ALTER TABLE notebooks_index ADD COLUMN archive_updated_at INTEGER');
    }
  }

  first(query, ...params) { return [...this.sql.exec(query, ...params)][0]; }

  rows(ownerId) {
    return this.sql.exec('SELECT * FROM notebooks_index WHERE owner_id IS ? ORDER BY last_opened_at DESC', ownerId).toArray().map(row => ({
      ...JSON.parse(row.payload), notebook_id: row.notebook_id, is_archived: !!row.is_archived, pending: !!row.pending,
      last_opened_at: row.last_opened_at, revision: row.revision, archive_updated_at: row.archive_updated_at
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
    if (!this.first('SELECT 1 FROM notebooks_index WHERE notebook_id = ? AND pending = 0 AND is_archived = 0', id)) return;
    this.sql.exec(`INSERT INTO active_focus VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET active_notebook_id = excluded.active_notebook_id, updated_at = excluded.updated_at`, id, Date.now());
    this.sql.exec('UPDATE notebooks_index SET last_opened_at = ? WHERE notebook_id = ?', Date.now(), id);
  }

  async resources(ownerId, hash, origin, { includeArchived = true, mode, summaryOnly = false } = {}) {
    const library = this.list(ownerId);
    const rows = library.notebooks.filter(row => (includeArchived || !row.is_archived) && (!mode || normalizeMode(row.mode) === mode));
    if (summaryOnly) {
      return { active_notebook_id: library.active_notebook_id, notebooks: rows.map(row => ({
        notebook_id: row.notebook_id, project_name: row.project_name, mode_label: modeLabel(row.mode), is_archived: !!row.is_archived
      })) };
    }
    const resources = await Promise.all(rows.map(async row => {
      try {
        return this.resource(row, await this.room(row.notebook_id, hash, ownerId, 'open'), origin);
      } catch (error) {
        if (error.status !== 404 || this.first('SELECT 1 FROM notebooks_index WHERE notebook_id = ? AND pending = 0', row.notebook_id)) throw error;
        return null;
      }
    }));
    library.notebooks = resources.filter(Boolean);
    return library;
  }

  resource(row, result, origin) {
    const { revision, ...fields } = result.metadata;
    const { archive_updated_at, pending, revision: indexRevision, ...summary } = row;
    return { ...summary, ...fields, ...serializeNotebook({ ...fields, ...result,
      notebook_id: row.notebook_id, is_archived: row.is_archived,
      updated_at: Math.max(fields.updated_at, archive_updated_at ?? 0)
    }, { includeSecrets: true, origin }) };
  }

  opened(result, id, resumed, origin) {
    return { owner: result.owner, guest: result.guest, metadata: result.metadata,
      ...this.resource({ notebook_id: id }, result, origin), resumed };
  }

  async room(id, hash, ownerId, action, body = {}) {
    const ns = this.env.REVIEW_ROOM;
    const response = await ns.get(ns.idFromName(id)).fetch('https://notebook.internal/_notebook/' + id + '/' + action,
      { method: 'POST', body: JSON.stringify({ ...body, hash, ownerId }) });
    const result = await response.json();
    if (!response.ok) throw authError(response.status, result.error, result.message, result.hint);
    return result;
  }

  async open(request, hash, ownerId) {
    const body = await readJson(request);
    const op = request.headers.get('Idempotency-Key') || body.operationId;
    if (!operationId.test(op || '')) throw new ReviewError(400, 'A valid request ID is required.');
    const { host, origin } = new URL(request.url);
    if (body.selected_notebook_id && !body.start_fresh) {
      const found = this.rows(ownerId).find(row => row.notebook_id === body.selected_notebook_id && !row.pending && !row.is_archived);
      if (!found) throw notFound();
      const result = await this.room(found.notebook_id, hash, ownerId, 'open');
      this.sync(found.notebook_id, result.metadata, ownerId);
      this.focus(found.notebook_id);
      return json(this.opened(result, found.notebook_id, true, origin));
    }
    const manifest = body.folder_manifest;
    const preview = Object.hasOwn(body, 'preview_source') ? body.preview_source : 'url';
    const input = creationInput({ ...body, preview_source: preview, name: body.project_name, operationId: op }, host);
    const fields = notebookFields(input, body.raw_source?.trim(), manifest);
    const raw = fields.raw_source;
    const signature = JSON.stringify({ fields, fresh: !!body.start_fresh, update: !!body.update_source });
    const reservation = this.first('SELECT * FROM create_requests WHERE operation_id = ?', op);
    const rows = this.rows(ownerId);
    const { match, conflict } = reservation ? {} : matchNotebook(rows, { ...fields,
      start_fresh: !!body.start_fresh, update_source: body.update_source === true });
    if (conflict) return json({ code: 'SOURCE_CONFLICT', error: 'SOURCE_CONFLICT', message: 'This project already has a different preview source.',
      hint: 'Set update_source to true to replace the preview, or start_fresh to create a separate notebook.', notebook: conflict }, 409);
    if (reservation && reservation.signature !== signature) throw new ReviewError(409, 'This request ID is already in use.');
    const reserved = reservation && rows.find(row => row.notebook_id === reservation.notebook_id && !row.is_archived);
    if (reservation && !reserved) throw notFound();
    const target = reserved || match;
    if (target && !target.pending) {
      const update = !reservation && !!fields.normalized_source &&
        (body.update_source === true || target.source_origin === fields.source_origin) &&
        target.normalized_source !== fields.normalized_source;
      const result = await this.room(target.notebook_id, hash, ownerId, 'open',
        { input: update ? { ...input, name: target.project_name } : undefined, raw, manifest });
      this.sync(target.notebook_id, result.metadata, ownerId);
      this.focus(target.notebook_id);
      return json(this.opened(result, target.notebook_id, true, origin));
    }
    if (!ownerId && request.headers.get(legacyCreateHeader) !== 'true') throw accountRequired();
    const id = target?.notebook_id ?? randomBytes(16).toString('hex');
    this.ctx.storage.transactionSync(() => {
      this.reserve(id, fields, ownerId);
      this.sql.exec('INSERT OR IGNORE INTO create_requests VALUES (?, ?, ?)', op, id, signature);
    });
    const result = await this.room(id, hash, ownerId, 'create', { input, raw, fields });
    this.sync(id, result.metadata, ownerId);
    this.focus(id);
    return json(this.opened(result, id, !!target, origin));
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
      if (path === '/_agent' && method === 'GET') {
        const stored = kv.get('agentKey');
        return stored && key.length === stored.length && timingSafeEqual(Buffer.from(key), Buffer.from(stored))
          ? json({ accountId: kv.get('ownerId') ?? null }) :
          apiError(401, 'This personal API token is invalid.');
      }
      const ownerId = request.headers.get(userHeader);
      const agent = key.startsWith('sn_agent_');
      if (path === '/_state' && method === 'GET') {
        const row = this.first('SELECT is_archived, archive_updated_at FROM notebooks_index WHERE notebook_id = ? AND owner_id IS ? AND pending = 0',
          url.searchParams.get('id'), ownerId);
        return json(row ?? {});
      }
      if (path === '/_active' && method === 'GET') {
        const active = this.first('SELECT active_notebook_id FROM active_focus WHERE id = 1')?.active_notebook_id;
        return json({ active_notebook_id: active ?? null });
      }
      const hash = request.headers.get(agentHeader);
      if (!hash) throw accountRequired();
      const scopedId = request.headers.get(scopeHeader);
      if (method !== 'GET') requireSameHost(request);
      if (path === '/api/dev/agent-key' && method === 'POST' && (ownerId || request.headers.get(legacyCreateHeader) === 'true') && !agent) {
        const body = request.body ? await readJson(request) : {};
        const action = body.action === undefined ? 'get' : body.action;
        if (!['get', 'rotate', 'revoke'].includes(action)) throw new ReviewError(400, 'Choose get, rotate or revoke.');
        if (action === 'revoke') {
          kv.delete('agentKey');
          return json({ revoked: true });
        }
        let agentKey = kv.get('agentKey');
        if (!agentKey || action === 'rotate') {
          agentKey = 'sn_agent_' + Buffer.from(hash, 'hex').toString('base64url') + '_' + randomBytes(18).toString('base64url');
          this.ctx.storage.transactionSync(() => {
            if (ownerId) kv.put('ownerId', ownerId);
            kv.put('agentKey', agentKey);
          });
        }
        return json({ agentKey });
      }
      if (path === '/api/notebooks' && method === 'GET') {
        const filter = url.searchParams.get('mode');
        const mode = normalizeMode(filter);
        if (filter !== null && !mode) throw new ReviewError(400, 'Choose a notebook mode.');
        return json(await this.resources(ownerId, hash, url.origin,
          { includeArchived: url.searchParams.get('include_archived') !== 'false', mode, summaryOnly: url.searchParams.get('summary_only') === 'true' }));
      }
      if (['/api/notebooks/open-or-create', '/api/notebooks'].includes(path) && method === 'POST') {
        const response = await this.open(request, hash, ownerId);
        if (!agent || !response.ok) return response;
        const { owner, guest, metadata, ...resource } = await response.json();
        return json(resource);
      }
      if (path === '/api/notebooks/import' && method === 'POST') {
        const { owner, clientReview } = await readJson(request);
        if (!roomToken.test(owner || '')) throw notFound();
        const id = owner.slice(0, 32);
        const result = await this.room(id, hash, ownerId, 'import', { owner, clientReview: clientReview === true });
        this.sync(id, result.metadata, ownerId, true);
        return json({ ...this.resource({ notebook_id: id }, result, url.origin), guest: result.guest });
      }
      if (path === '/api/dev/mcp-heartbeat' && method === 'POST') {
        this.ctx.storage.kv.put('mcpLastSeen', Date.now());
        return json(await this.resources(ownerId, hash, url.origin, { summaryOnly: url.searchParams.get('summary_only') === 'true' }));
      }
      if (path === '/api/dev/active-notebook') {
        if (method === 'GET') return json(await this.resources(ownerId, hash, url.origin));
        if (method !== 'POST') throw notFound();
        const id = scopedId;
        const row = this.rows(ownerId).find(row => row.notebook_id === id && !row.is_archived && !row.pending);
        if (!row) throw notFound();
        this.focus(id);
        return json({ ...this.resource(row, await this.room(id, hash, ownerId, 'open'), url.origin),
          mcp_last_seen_at: kv.get('mcpLastSeen') ?? null });
      }
      const [, , , id, action, extra] = path.split('/');
      if (!notebookIdPattern.test(id || '') || extra) throw notFound();
      const row = this.rows(ownerId).find(item => item.notebook_id === id && (!item.pending || method === 'DELETE'));
      if (!row) throw notFound();
      if (!action && method === 'GET') return json(this.resource(row, await this.room(id, hash, ownerId, 'open'), url.origin));
      if (action === 'archive' && method === 'POST') {
        const { archived = true } = await readJson(request);
        if (typeof archived !== 'boolean') throw new ReviewError(400, 'Set archived to true or false.');
        const result = await this.room(id, hash, ownerId, 'open');
        const current = this.rows(ownerId).find(item => item.notebook_id === id && !item.pending);
        if (!current) throw notFound();
        if (current.is_archived !== archived) {
          current.is_archived = archived;
          current.archive_updated_at = Date.now();
          this.ctx.storage.transactionSync(() => {
            this.sql.exec('UPDATE notebooks_index SET is_archived = ?, archive_updated_at = ? WHERE notebook_id = ?',
              +archived, current.archive_updated_at, id);
            if (archived) this.sql.exec('DELETE FROM active_focus WHERE active_notebook_id = ?', id);
          });
        }
        return json(this.resource(current, result, url.origin));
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
      if ((!action && method === 'PATCH') || (action === 'source' && method === 'POST')) {
        const body = await readJson(request);
        if (body.set_active !== undefined && typeof body.set_active !== 'boolean') {
          throw new ReviewError(400, 'Set set_active to true or false.');
        }
        if (body.set_active && row.is_archived) {
          throw authError(409, 'NOTEBOOK_ARCHIVED', 'The notebook is archived.', 'Restore it with archive_notebook before setting it active.');
        }
        const changes = ['project_name', 'mode', 'preview_source', 'raw_source', 'port'].some(field => body[field] !== undefined);
        const result = await this.room(id, hash, ownerId, changes ? 'update' : 'open', { changes: body, host: url.host });
        this.sync(id, result.metadata, ownerId);
        const current = this.rows(ownerId).find(item => item.notebook_id === id && !item.pending);
        if (!current) throw notFound();
        if (body.set_active && !current.is_archived) this.focus(id);
        return json(this.resource(current, result, url.origin));
      }
      throw notFound();
    } catch (error) { return failure(error); }
  }
}
