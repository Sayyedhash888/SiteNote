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

export async function saveSnapshot(image) {
  const blob = imageBlob(image);
  if (blob.type !== 'image/webp' || !blob.size || blob.size > 768 * 1024) throw Error('Invalid snapshot.');
  const id = crypto.randomUUID();
  await transaction('readwrite', store => store.add(blob, id));
  return { id, width: image.width, height: image.height };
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
