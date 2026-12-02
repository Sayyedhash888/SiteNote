import { assetDigest, cacheNotebookAsset, imageBlob, loadNotebookAsset, pendingAssets, savePendingAsset } from './local-snapshots.js';
import { cssFrame, extractPatch, matchPatch, viewportMismatch } from './visual-patch.mjs';
import { encodeSnapshot } from './snapshot-encoding.js';

const root = '/__sitenote_notebook/api/notebooks/';
const pause = time => new Promise(resolve => setTimeout(resolve, time));

export async function fetchNotebookAsset(notebookId, id, credential) {
  const cached = await loadNotebookAsset(notebookId, id);
  if (cached) return cached;
  const response = await fetch(root + notebookId + '/assets/' + encodeURIComponent(id), {
    headers: { Authorization: 'Bearer ' + credential }, signal: AbortSignal.timeout(10000)
  });
  if (!response.ok || response.headers.get('Content-Type') !== 'image/webp') return;
  const blob = await response.blob();
  const etag = response.headers.get('ETag')?.replace(/"/g, '');
  void cacheNotebookAsset(notebookId, id, blob, etag);
  return blob;
}

export function pinPosition(body, live, fallbackPoint = [50, 50]) {
  const mark = body.textAnnotations?.[0] || body.strokes?.[0];
  const point = (mark?.position || mark?.points?.[0] || body.textPosition || fallbackPoint).map(n => Math.max(0, Math.min(100, n)));
  const dom = mark?.witness;
  const scroll = mark?.scroll || live.scroll;
  const route = dom?.page || scroll?.page || live.page || '/';
  return { point, route, dom, scroll, viewport: { ...body.viewport, dpr: Math.min(10, devicePixelRatio || 1) } };
}

export async function pinWithPatch(pin, blob) {
  if (!blob) return pin;
  const bitmap = await createImageBitmap(blob);
  try {
    const frame = cssFrame(bitmap, pin.viewport.width, pin.viewport.height);
    return { ...pin, visual_patch: extractPatch(frame, pin.point[0] * frame.width / 100, pin.point[1] * frame.height / 100) };
  } finally { bitmap.close(); }
}

export async function visualPinMatcher(image, current) {
  if (!image) return () => undefined;
  const bitmap = await createImageBitmap(imageBlob(image));
  let frame;
  try {
    frame = cssFrame(bitmap, current.viewport.width, current.viewport.height);
  } finally { bitmap.close(); }
  const scale = frame.width / current.viewport.width;
  return pin => {
    if (!pin.visual_patch || viewportMismatch(pin.viewport, current.viewport)) return;
    const x = pin.point[0] * frame.width / 100 + ((pin.scroll?.x || 0) - (current.scroll?.x || 0)) * scale;
    const y = pin.point[1] * frame.height / 100 + ((pin.scroll?.y || 0) - (current.scroll?.y || 0)) * scale;
    const match = matchPatch(frame, pin.visual_patch, x, y, Math.round(160 * scale));
    if (match) return { ...match, point: [match.x / frame.width * 100, match.y / frame.height * 100] };
  };
}

async function cropFor(blob, pin) {
  const bitmap = await createImageBitmap(blob);
  try {
    const width = Math.max(1, Math.min(bitmap.width, Math.round(240 * bitmap.width / pin.viewport.width)));
    const height = Math.max(1, Math.min(bitmap.height, Math.round(160 * bitmap.height / pin.viewport.height)));
    const x = Math.max(0, Math.min(bitmap.width - width, Math.round(pin.point[0] * bitmap.width / 100 - width / 2)));
    const y = Math.max(0, Math.min(bitmap.height - height, Math.round(pin.point[1] * bitmap.height / 100 - height / 2)));
    return (await encodeSnapshot(bitmap, { x, y, width, height }, 'crop')).blob;
  } finally { bitmap.close(); }
}

export function notebookEvidence({ notebookId, credential, update, message, origin = '' }) {
  const pending = new Map();
  let draining;
  let stopped = false;
  function status(text) { message(text, pending.size > 0 && !draining); }
  async function upload(asset) {
    const { id, noteId, kind, blob, dpr } = asset;
    const params = new URLSearchParams({ annotation_id: noteId, kind, dpr });
    const hash = await assetDigest(blob);
    const response = await fetch(origin + root + notebookId + '/assets/' + id + '?' + params, {
      method: 'PUT', headers: { 'Content-Type': 'image/webp', Authorization: 'Bearer ' + credential, 'X-Content-SHA256': hash },
      body: blob, signal: AbortSignal.timeout(20000)
    });
    const result = await response.json();
    if (!response.ok || !result.stored) throw Object.assign(Error(result.reason === 'storage_full' ?
      'Notebook screenshot storage is full. Your note is saved.' : result.error || 'Screenshot upload failed.'), { status: response.status });
    void cacheNotebookAsset(notebookId, id, blob, hash);
    return { id, width: result.width, height: result.height };
  }
  async function drain() {
    if (draining || stopped || !pending.size || !navigator.onLine) return;
    draining = true;
    status('Syncing screenshots…');
    let lastError;
    try {
      for (const [id, asset] of pending) {
        if (stopped) break;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await upload(asset);
            pending.delete(id);
            await savePendingAsset(notebookId, asset, true);
            update();
            break;
          } catch (error) {
            lastError = error.message;
            if (error.status === 404 || error.status === 410) {
              pending.delete(id);
              await savePendingAsset(notebookId, asset, true);
            }
            if ([400, 401, 403, 404, 409, 410, 413, 415, 507].includes(error.status) || !navigator.onLine || stopped) break;
            if (attempt < 2) await pause(500 * 2 ** attempt);
          }
        }
      }
    } finally {
      draining = false;
      status(pending.size ? lastError || 'Screenshot upload pending.' : '');
    }
  }
  void pendingAssets(notebookId).then(assets => {
    for (const asset of assets) if (!pending.has(asset.id)) pending.set(asset.id, asset);
    void drain();
  });
  window.addEventListener('online', drain);
  async function queue(noteId, snapshot, pin) {
    const blob = imageBlob({ url: 'data:image/webp;base64,' + snapshot.data });
    const dpr = pin.viewport.dpr || 1;
    const context = { id: snapshot.id, noteId, kind: 'context', blob, dpr };
    status('Screenshot upload pending.');
    const assets = [context];
    try {
      const cropped = await cropFor(blob, pin);
      const id = snapshot.id.slice(0, -1) + (parseInt(snapshot.id.at(-1), 16) ^ 1).toString(16);
      const crop = { id, noteId, kind: 'crop', blob: cropped, dpr };
      assets.push(crop);
    } catch { /* The viewport image is independently available. */ }
    for (const asset of assets) pending.set(asset.id, asset);
    await Promise.all(assets.map(asset => savePendingAsset(notebookId, asset)));
    void drain();
  }
  return { queue, drain, upload, stop: () => { stopped = true; window.removeEventListener('online', drain); } };
}
