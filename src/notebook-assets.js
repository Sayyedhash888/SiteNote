import { createHash } from 'node:crypto';
import { ReviewError, webpSize } from '../review-model.js';
import { apiError, failure, json, readBytes, reply } from './worker-http.js';

export const assetIdPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const shaPattern = /^[a-f0-9]{64}$/;
const limits = { crop: 100 * 1024, context: 512 * 1024, session_snapshot: 512 * 1024 };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export function notebookAssets(ctx, store, broadcast) {
  const sql = ctx.storage.sql;
  sql.exec(`
    CREATE TABLE IF NOT EXISTS screenshot_assets (
      screenshot_id TEXT PRIMARY KEY, annotation_id TEXT, kind TEXT NOT NULL
        CHECK (kind IN ('context', 'crop', 'session_snapshot')),
      mime_type TEXT NOT NULL DEFAULT 'image/webp', width INTEGER NOT NULL, height INTEGER NOT NULL,
      dpr REAL NOT NULL DEFAULT 1, sha256 TEXT NOT NULL, byte_size INTEGER NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_assets_sha256 ON screenshot_assets(sha256);
    CREATE INDEX IF NOT EXISTS idx_assets_annotation ON screenshot_assets(annotation_id);
    CREATE TABLE IF NOT EXISTS screenshot_blobs (
      sha256 TEXT PRIMARY KEY, mime_type TEXT NOT NULL DEFAULT 'image/webp',
      byte_size INTEGER NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL
    );
  `);
  const first = (query, ...params) => [...sql.exec(query, ...params)][0];
  const meta = id => first('SELECT * FROM screenshot_assets WHERE screenshot_id = ?', id);
  const used = () => first(`SELECT (SELECT COALESCE(SUM(byte_size), 0) FROM screenshot_blobs) +
    (SELECT COALESCE(SUM(length(data)), 0) FROM snapshots) AS bytes`).bytes;
  function write({ id, noteId, kind, width, height, dpr = 1, hash, bytes }) {
    hash ??= sha(bytes);
    const size = bytes.byteLength;
    const existing = meta(id);
    if (existing) {
      if (existing.annotation_id !== noteId || existing.kind !== kind || existing.sha256 !== hash ||
          existing.dpr !== dpr) throw new ReviewError(409, 'This screenshot ID is already in use.');
      return existing;
    }
    if (!first('SELECT 1 AS found FROM screenshot_blobs WHERE sha256 = ?', hash)) {
      if (used() + size > 64 * 1024 * 1024) throw new ReviewError(507, 'Notebook screenshot storage is full.');
      sql.exec('INSERT INTO screenshot_blobs (sha256, byte_size, data, created_at) VALUES (?, ?, ?, ?)',
        hash, size, Uint8Array.from(bytes).buffer, Date.now());
    }
    sql.exec(`INSERT INTO screenshot_assets
      (screenshot_id, annotation_id, kind, width, height, dpr, sha256, byte_size, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, id, noteId, kind, width, height, dpr, hash, size, Date.now());
    return meta(id);
  }
  function remove(noteId) {
    sql.exec('DELETE FROM screenshot_assets WHERE annotation_id = ?', noteId);
    sql.exec('DELETE FROM screenshot_blobs WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM screenshot_assets)');
  }
  function read(id, noteId) {
    return first(`SELECT b.data FROM screenshot_assets a JOIN screenshot_blobs b USING (sha256)
      WHERE a.screenshot_id = ? AND a.annotation_id = ?`, id, noteId)?.data;
  }
  function migrateLegacy(id) {
    const row = first('SELECT * FROM snapshots WHERE id = ?', id);
    if (!row) return;
    const bytes = new Uint8Array(row.data);
    const kind = row.kind === 'before' ? 'context' : 'session_snapshot';
    try {
      ctx.storage.transactionSync(() => {
        write({ id, noteId: row.note_id, kind, width: row.width, height: row.height, bytes });
        sql.exec('DELETE FROM snapshots WHERE id = ?', id);
      });
      return { ...meta(id), data: bytes };
    } catch {
      return { annotation_id: row.note_id, kind, sha256: sha(bytes), data: bytes };
    }
  }
  async function fetchAsset(request, parts, authenticate) {
    try {
      const { session, role } = authenticate();
      const [id, hashPart, extra] = parts;
      const method = request.method;
      if (id === 'blob' && !extra && method === 'HEAD' && shaPattern.test(hashPart || '')) {
        return first('SELECT 1 AS found FROM screenshot_blobs WHERE sha256 = ?', hashPart) ? reply(null, 200) : apiError(404, 'This notebook screenshot could not be found.');
      }
      if (hashPart || !assetIdPattern.test(id || '')) return apiError(404, 'This notebook screenshot could not be found.');
      if (method === 'GET' || method === 'HEAD') {
        const current = meta(id) || migrateLegacy(id);
        if (!current || (role === 'guest' && current.kind === 'session_snapshot' &&
            !session.notes.some(note => note.after?.id === id || note.history.some(event => event.snapshot?.id === id)))) return apiError(404, 'This notebook screenshot could not be found.');
        const etag = '"' + current.sha256 + '"';
        const headers = { 'Content-Type': 'image/webp', ETag: etag, 'Cache-Control': 'private, max-age=31536000, immutable',
          Vary: 'Authorization' };
        if (request.headers.get('If-None-Match') === etag) return reply(null, 304, headers);
        return reply(method === 'HEAD' ? null : current.data || read(id, current.annotation_id), 200, headers);
      }
      if (method !== 'PUT') return reply(null, 405, { Allow: 'PUT, GET, HEAD' });
      const params = new URL(request.url).searchParams;
      const kind = params.get('kind');
      const noteId = params.get('annotation_id');
      const note = session.notes.find(item => item.id === noteId);
      if (!note || (role === 'guest' && note.role !== 'guest')) throw new ReviewError(404, 'This review item could not be found.');
      if (!Object.hasOwn(limits, kind) || (kind === 'session_snapshot' && role !== 'owner')) {
        throw new ReviewError(400, 'Choose a valid screenshot kind.');
      }
      if (request.headers.get('Content-Type') !== 'image/webp') throw new ReviewError(415, 'Send a WebP image.');
      const bytes = await readBytes(request, limits[kind], 'The WebP exceeds the screenshot size limit.');
      const live = authenticate().session;
      const hash = sha(bytes);
      if (request.headers.has('X-Content-SHA256') && hash !== request.headers.get('X-Content-SHA256')) {
        throw new ReviewError(400, 'The screenshot checksum did not match.');
      }
      const size = webpSize(bytes, 1440);
      if (!size) throw new ReviewError(400, 'Send a still WebP up to 1440 pixels per side.');
      if (!live.notes.some(item => item.id === noteId)) throw new ReviewError(404, 'This review item could not be found.');
      const dpr = Number(params.get('dpr') ?? 1);
      if (!(dpr > 0 && dpr <= 10)) throw new ReviewError(400, 'Invalid screenshot pixel ratio.');
      let asset, updated;
      try {
        ctx.storage.transactionSync(() => {
          if (kind === 'session_snapshot' && !meta(id)) {
            const staged = sql.exec(`SELECT screenshot_id FROM screenshot_assets WHERE annotation_id = ?
              AND kind = 'session_snapshot'`, noteId).toArray();
            // Discard abandoned uploads when the developer stages a new after image.
            const saved = new Set(live.notes.find(item => item.id === noteId).history.map(event => event.snapshot?.id));
            const stale = staged.filter(row => !saved.has(row.screenshot_id));
            if (stale.length) {
              for (const row of stale) sql.exec('DELETE FROM screenshot_assets WHERE screenshot_id = ?', row.screenshot_id);
              sql.exec('DELETE FROM screenshot_blobs WHERE sha256 NOT IN (SELECT DISTINCT sha256 FROM screenshot_assets)');
            }
          }
          asset = write({ id, noteId, kind, width: size[0], height: size[1], dpr, hash, bytes });
          if (kind !== 'session_snapshot') updated = store().attachNotebookAsset(live, noteId, asset);
        });
      } catch (error) {
        if (error.status === 507 || /SQLITE_FULL|database or disk is full/i.test(error.code + ' ' + error.message)) {
          return json({ stored: false, reason: 'storage_full' }, 507);
        }
        throw error;
      }
      if (updated) broadcast(updated);
      return json({ stored: true, ...asset });
    } catch (error) { return failure(error); }
  }
  return { used, write, remove, read, meta, fetchAsset };
}
