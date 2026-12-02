import { roomSnapshotKey } from './snapshot-keys.mjs';
import { webpDataUrl } from './snapshot-encoding.js';

export { webpDataUrl };

let connection;

function database() {
  return connection ??= new Promise((resolve, reject) => {
    const request = indexedDB.open('sitenote.snapshots', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('webp');
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(Error('Close other SiteNote tabs and try again.'));
  }).catch(error => { connection = undefined; throw error; });
}

async function transaction(mode, operation) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction('webp', mode);
    const request = operation(tx.objectStore('webp'));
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

export async function prepareSnapshot(image) {
  const blob = imageBlob(image);
  if (blob.type !== 'image/webp' || !blob.size || blob.size > 120 * 1024) throw Error('Invalid snapshot.');
  const id = image.id ?? crypto.randomUUID();
  const data = (await webpDataUrl(blob)).split(',')[1];
  void cacheSnapshot(id, blob);
  return { id, width: image.width, height: image.height, data };
}

export async function cacheSnapshot(id, blob) {
  try { await transaction('readwrite', store => store.put(blob, id)); }
  catch { /* Cross-device access still works if the browser blocks its cache. */ }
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

export async function clearRoomSnapshots(roomId) {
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
    tx.oncomplete = () => resolve(count);
    tx.onabort = () => reject(tx.error || Error('Snapshot storage was interrupted.'));
    tx.onerror = () => reject(tx.error || Error('Snapshot storage is unavailable.'));
  });
}
