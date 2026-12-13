import { normalizeSource } from './notebook-normalize.mjs';
import { roomSnapshotKey } from './snapshot-keys.mjs';
import { webpDataUrl } from './snapshot-encoding.js';

export { webpDataUrl };

let connection;
const memory = new Map();
const memoryMeta = new Map();

function database() {
  return connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('sitenote.snapshots', 3);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('webp')) db.createObjectStore('webp');
      for (const name of ['meta', 'refs', 'blobs', 'outbox', 'pending_commits']) {
        if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Close other SiteNote tabs and try again.'));
  }).catch(error => { connection = undefined; throw error; });
}

async function transaction(mode, operation, table = 'webp') {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(table, mode);
    const request = operation(tx.objectStore(table));
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(tx.error || Error('Snapshot storage was interrupted.'));
  });
}

export function imageBlob(image) {
  if (image.blob instanceof Blob) return image.blob;
  const prefix = 'data:image/webp;base64,';
  if (!image.url?.startsWith(prefix) || image.url.length > prefix.length + 1024 * 1024) throw Error('Invalid snapshot.');
  const data = atob(image.url.slice(prefix.length));
  return new Blob([Uint8Array.from(data, char => char.charCodeAt(0))], { type: 'image/webp' });
}

export async function prepareSnapshot(image, managed = false, persistent = true) {
  const blob = imageBlob(image);
  if (blob.type !== 'image/webp' || !blob.size || blob.size > (managed ? 512 : 120) * 1024) throw Error('Invalid snapshot.');
  const id = image.id ?? crypto.randomUUID();
  const data = (await webpDataUrl(blob)).split(',')[1];
  if (persistent) void cacheSnapshot(id, blob);
  return { id, width: image.width, height: image.height, data, ...(managed && image.visual_patch ? { visual_patch: image.visual_patch } : {}) };
}

export async function cacheSnapshot(id, blob) {
  try { await transaction('readwrite', store => store.put(blob, id)); }
  catch (error) {
    console.error('SiteNote snapshot cache', error.message);
    window.dispatchEvent(new CustomEvent('sitenote-cache-error', { detail: error.message }));
  }
}

export async function notebookMeta(id, value) {
  if (value !== undefined) memoryMeta.set(id, value);
  try {
    return value === undefined
      ? await transaction('readonly', store => store.get(id), 'meta')
      : await transaction('readwrite', store => store.put(value, id), 'meta');
  } catch { return memoryMeta.get(id); }
}

export async function assetDigest(blob) {
  const data = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return [...new Uint8Array(data)].map(n => n.toString(16).padStart(2, '0')).join('');
}

export async function cacheNotebookAsset(notebookId, id, blob, sha) {
  const key = [notebookId, id];
  const stored = JSON.stringify(key);
  memory.delete(stored);
  memory.set(stored, blob);
  if (memory.size > 32) memory.delete(memory.keys().next().value);
  try {
    sha ??= await assetDigest(blob);
    const persist = async () => {
      const db = await database();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['refs', 'blobs'], 'readwrite');
        const blobs = tx.objectStore('blobs');
        const request = blobs.getKey(sha);
        request.onsuccess = () => {
          if (!request.result) blobs.put(blob, sha);
          tx.objectStore('refs').put({ sha, seen: Date.now() }, key);
        };
        tx.oncomplete = resolve;
        tx.onabort = () => reject(tx.error);
      });
    };
    try { await persist(); } catch (error) {
      if (error?.name !== 'QuotaExceededError') throw error;
      await evictNotebookAssets();
      await persist();
    }
  } catch { /* The in-memory copy is still available. */ }
}

async function evictNotebookAssets(notebookId) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['refs', 'blobs'], 'readwrite');
    let count = 0;
    const refs = tx.objectStore('refs');
    const entries = [];
    const request = refs.openCursor();
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor) {
        entries.push({ key: cursor.key, ...cursor.value });
        cursor.continue();
        return;
      }
      const recent = new Map();
      for (const entry of entries) recent.set(entry.key[0], Math.max(recent.get(entry.key[0]) || 0, entry.seen));
      entries.sort((a, b) => recent.get(a.key[0]) - recent.get(b.key[0]) || a.seen - b.seen);
      const removed = notebookId ? entries.filter(entry => entry.key[0] === notebookId) : entries.slice(0, Math.ceil(entries.length / 4));
      count = removed.length;
      const removedSet = new Set(removed);
      const retained = new Set(entries.filter(entry => !removedSet.has(entry)).map(entry => entry.sha));
      for (const { key, sha } of removed) {
        refs.delete(key);
        if (!retained.has(sha)) tx.objectStore('blobs').delete(sha);
        memory.delete(JSON.stringify(key));
      }
    };
    tx.oncomplete = () => resolve(count);
    tx.onabort = () => reject(tx.error);
  });
}

export async function loadNotebookAsset(notebookId, id) {
  const key = [notebookId, id];
  const cached = memory.get(JSON.stringify(key));
  if (cached) return cached;
  try {
    const ref = await transaction('readonly', store => store.get(key), 'refs');
    if (ref) {
      const blob = await transaction('readonly', store => store.get(ref.sha), 'blobs');
      if (blob) {
        void transaction('readwrite', store => store.put({ ...ref, seen: Date.now() }, key), 'refs').catch(() => {});
        return blob;
      }
    }
  } catch {}
  return loadSnapshot(notebookId + '/' + id);
}

export async function pendingAssets(notebookId) {
  try {
    const range = IDBKeyRange.bound([notebookId, ''], [notebookId, '\uffff']);
    return await transaction('readonly', store => store.getAll(range), 'outbox') || [];
  } catch { return []; }
}

export async function savePendingAsset(notebookId, asset, remove = false) {
  try {
    const key = [notebookId, asset.id];
    await transaction('readwrite', store => remove ? store.delete(key) : store.put(asset, key), 'outbox');
  } catch { /* The active tab retains its pending upload. */ }
}

export function storePendingCommit(namespace, entry, remove) {
  const key = [namespace, entry.id];
  return transaction('readwrite', store => remove ? store.delete(key) : store.put(entry, key), 'pending_commits');
}

export function listPendingCommits(namespace) {
  return transaction('readonly', store => store.getAll(IDBKeyRange.bound([namespace, ''], [namespace, '\uffff'])), 'pending_commits');
}

export async function loadSnapshot(id) {
  try {
    const blob = await transaction('readonly', store => store.get(id));
    if (blob?.type === 'image/webp' && blob.size) return blob;
  } catch { /* Storage is unavailable in this browser context. */ }
}

export function deleteSnapshot(id) {
  return transaction('readwrite', store => store.delete(id));
}

export function downloadSnapshot(blob, id) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = 'sitenote-' + id + '.webp';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// Prefix with the room so Clear snapshots also evicts full-page captures.
export function cloudSnapshot(room, url, width, height, data) {
  const key = room + '/cloud/' + JSON.stringify([normalizeSource('live_url', url).normalized_source, width, height]);
  return data === undefined
    ? transaction('readonly', store => store.get(key))
    : transaction('readwrite', store => store.put(data, key));
}

export async function clearRoomSnapshots(roomId) {
  const compactCount = await evictNotebookAssets(roomId);
  for (const key of memory.keys()) if (JSON.parse(key)[0] === roomId) memory.delete(key);
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('webp', 'readwrite');
    const request = tx.objectStore('webp').openCursor();
    let count = 0;
    request.onsuccess = () => {
      const cursor = request.result;
      if (!cursor) return;
      if (roomSnapshotKey(cursor.key, roomId)) { cursor.delete(); count++; }
      cursor.continue();
    };
    tx.oncomplete = () => resolve(compactCount + count);
    tx.onabort = () => reject(tx.error || Error('Snapshot storage was interrupted.'));
    tx.onerror = () => reject(tx.error || Error('Snapshot storage is unavailable.'));
  });
}
