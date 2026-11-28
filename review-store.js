const fs = require('node:fs');
const path = require('node:path');
const { createHash, randomBytes } = require('node:crypto');

const id = () => randomBytes(18).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const maxSnapshot = 768 * 1024;
const maxSnapshotEdge = 1600;
const maxNotes = 200;
const maxTransitions = 50;
const maxSessionImages = 64 * 1024 * 1024;
const maxStoreImages = 512 * 1024 * 1024;
const maxSessionMetadata = 2 * 1024 * 1024;
const maxStoreMetadata = 32 * 1024 * 1024;

class ReviewError extends Error {
  constructor(status, message, note) {
    super(message);
    Object.assign(this, { status, note });
  }
}

function readViewport(value) {
  if (!value || ![value.width, value.height].every(n => Number.isInteger(n) && n >= 1 && n <= 10000)) {
    throw new ReviewError(400, 'Provide the dimensions of the preview used for this snapshot.');
  }
  return { width: value.width, height: value.height };
}

function isPosition(point) {
  return Array.isArray(point) && point.length === 2 && point.every(n => Number.isFinite(n) && n >= 0 && n <= 100);
}

function readTextAnnotations(value) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 20) throw new ReviewError(400, 'Use up to 20 text labels per note.');
  return value.map(label => {
    const text = typeof label?.text === 'string' ? label.text.trim() : '';
    if (!text || text.length > 500 || !isPosition(label.position)) {
      throw new ReviewError(400, 'Each text label needs up to 500 characters and a position within the preview.');
    }
    return { text, position: label.position };
  });
}

function readStrokes(value) {
  if (!Array.isArray(value) || value.length > 48) throw new ReviewError(400, 'Use up to 48 strokes per note.');
  let count = 0;
  return value.map(stroke => {
    const { points, size } = stroke ?? {};
    if (!Array.isArray(points) || !points.length || (count += points.length) > 3000 ||
        !points.every(isPosition) ||
        ![0.25, 0.5, 0.9].includes(size)) {
      throw new ReviewError(400, 'The drawing is too large or contains invalid coordinates.');
    }
    return { size, points };
  });
}

function withWitness(items, source) {
  return items.map((item, index) => {
    const witness = source[index]?.witness;
    if (!witness) return item;
    const { point, offset, path, key, size, viewport, page, context } = witness;
    if (!isPosition(point) || !isPosition(offset) || typeof key !== 'string' || !/^[0-9a-f]{8}$/.test(key) ||
        !Array.isArray(path) || path.length > 32 || !path.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 100000) ||
        !Array.isArray(size) || size.length !== 2 || !size.every(n => Number.isFinite(n) && n > 0 && n <= 100000) ||
        !viewport || ![viewport.width, viewport.height].every(n => Number.isInteger(n) && n >= 1 && n <= 10000)) return item;
    const route = typeof page === 'string' && page.length <= 1024 && /^\/(?!\/)[^#?\\\s]*(?:#!?\/[^#?\\\s]*)?$/.test(page) ? { page } : {};
    const identity = typeof context === 'string' && /^[0-9a-f]{8}$/.test(context) ? { context } : {};
    return { ...item, witness: { point, offset, path, key, size, viewport: readViewport(viewport), ...route, ...identity } };
  });
}

function readLiveDraft(value) {
  if (value === null) return null;
  const { viewport, strokes, textAnnotations, text } = value ?? {};
  if (typeof text !== 'string' || text.length > 500) throw new ReviewError(400, 'Invalid live draft.');
  const draft = { viewport: readViewport(viewport), strokes: withWitness(readStrokes(strokes), strokes),
    textAnnotations: withWitness(readTextAnnotations(textAnnotations) || [], textAnnotations || []), text: text.trim() };
  return draft.strokes.length || draft.textAnnotations.length || draft.text ? draft : null;
}

function frameSize(bytes, type, offset, end) {
  if (type === 'VP8 ' && end - offset >= 11 && !(bytes[offset] & 1) &&
      bytes.subarray(offset + 3, offset + 6).equals(Buffer.from([157, 1, 42]))) {
    return [bytes.readUInt16LE(offset + 6) & 0x3fff, bytes.readUInt16LE(offset + 8) & 0x3fff];
  }
  if (type === 'VP8L' && end - offset >= 6 && bytes[offset] === 47) {
    const bits = bytes.readUInt32LE(offset + 1);
    if (!(bits >>> 29)) return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1];
  }
}

function webpSize(bytes) {
  if (bytes.length < 26 || bytes.toString('ascii', 0, 4) !== 'RIFF' ||
      bytes.toString('ascii', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) !== bytes.length - 8) return;
  let frame, canvas;
  let flags = 0;
  let profile = false;
  let alpha = false;
  for (let pos = 12; pos < bytes.length;) {
    if (pos + 8 > bytes.length || frame) return;
    const type = bytes.toString('ascii', pos, pos + 4);
    const size = bytes.readUInt32LE(pos + 4);
    const offset = pos + 8;
    const end = offset + size;
    pos = end + (size % 2);
    if (pos > bytes.length || size === 0) return;
    if (type === 'VP8X' && offset === 20 && size === 10 && (bytes[offset] & ~0x30) === 0 &&
        bytes.readUIntLE(offset + 1, 3) === 0) {
      flags = bytes[offset];
      canvas = [bytes.readUIntLE(offset + 4, 3) + 1, bytes.readUIntLE(offset + 7, 3) + 1];
    } else if (type === 'ICCP' && (flags & 0x20) && !profile && !alpha && size <= 32768) {
      profile = true;
    } else if (type === 'ALPH' && (flags & 0x10) && !alpha) {
      alpha = true;
    } else {
      frame = frameSize(bytes, type, offset, end);
      if (!frame || profile !== !!(flags & 0x20) ||
          (type === 'VP8 ' && alpha !== !!(flags & 0x10)) ||
          (type === 'VP8L' && alpha) ||
          (canvas && frame.some((n, i) => n !== canvas[i]))) return;
    }
  }
  if (frame?.every(n => n > 0 && n <= maxSnapshotEdge)) return frame;
}

function readSnapshot(value, viewport, matchAspect) {
  if (typeof value !== 'string' || value.length > Math.ceil(maxSnapshot / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value)) {
    throw new ReviewError(400, 'Attach a cropped WebP snapshot up to 768 KiB.');
  }
  const bytes = Buffer.from(value, 'base64');
  const dimensions = bytes.length <= maxSnapshot && bytes.toString('base64') === value && webpSize(bytes);
  if (!dimensions) throw new ReviewError(400, 'Attach a valid still WebP snapshot up to 1600 pixels per side.');
  const [width, height] = dimensions;
  if (matchAspect && Math.abs(width * viewport.height - height * viewport.width) > Math.max(
    width * viewport.height * 0.03, viewport.width, viewport.height
  )) {
    throw new ReviewError(400, 'Crop to the same proportions as the annotated preview or remove the annotations.');
  }
  return { bytes, meta: { id: id(), width, height, size: bytes.length, viewport: viewport ?? { width, height } } };
}

function packetVersion(session) {
  if (session.notes.length) return hash(JSON.stringify(session.notes.map(note => [note.id, note.version])));
}

function normalize(session) {
  if (session.local === undefined) {
    let hostname = '';
    try { hostname = new URL(session.url).hostname; } catch {}
    session.local = !hostname || /\.(?:trycloudflare\.com|lhr\.life|loca\.lt|localtunnel\.me)$/i.test(hostname);
  }
  if (session.local) {
    session.url = '';
    session.previewId ??= hash('preview:' + session.guest).slice(0, 32);
  }
  session.notes ||= [];
  for (const note of session.notes) {
    if (note.version !== undefined) continue;
    const legacyStatus = note.status;
    note.status = legacyStatus === 'closed' ? 'approved' : 'open';
    note.version = 0;
    note.history = [];
    note.legacy = true;
    if (legacyStatus !== 'open') note.legacyStatus = legacyStatus;
    note.strokes = (Array.isArray(note.strokes) ? note.strokes : []).flatMap(stroke => {
      const points = (Array.isArray(stroke) ? stroke : stroke?.points);
      if (!Array.isArray(points)) return [];
      return [{
        size: 0.5,
        points: points.filter(point => Array.isArray(point) && point.length === 2 &&
          point.every(n => Number.isFinite(n) && n >= 0 && n <= 1)).map(point => point.map(n => n * 100))
      }];
    });
  }
  return session;
}

function publicNote(note) {
  const { operation, history, ...fields } = note;
  return { ...fields, history: history.map(({ operation, ...event }) => event) };
}

function openStore(file) {
  const sessions = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
  const byKey = new Map();
  const byPreview = new Map();
  const byPreviewAccess = new Map();
  function index(session) {
    byKey.set(session.owner, session);
    if (session.guest) byKey.set(session.guest, session);
    if (session.previewId) {
      byPreview.set(session.previewId, session);
      byPreviewAccess.set(session.previewAccessId ?? session.previewId, session);
    }
  }
  const assets = file + '.snapshots';
  const imageSizes = new Map();
  let totalImageSize = 0;
  function recordImage(session, snapshot) {
    totalImageSize += snapshot.size;
    imageSizes.set(session.owner, (imageSizes.get(session.owner) || 0) + snapshot.size);
  }
  for (const session of Object.values(sessions)) {
    normalize(session);
    index(session);
    for (const note of session.notes) {
      if (note.before) recordImage(session, note.before);
      for (const event of note.history) if (event.to === 'fixed' && event.snapshot) recordImage(session, event.snapshot);
    }
  }

  // ponytail: single writer with atomic JSON replacement. Use a shared transactional store for multiple instances.
  function commit(session, snapshot) {
    const temp = file + '.tmp';
    let writtenAsset;
    try {
      if (Buffer.byteLength(JSON.stringify(session)) > maxSessionMetadata) {
        throw new ReviewError(507, 'This review has reached its storage limit.');
      }
      const data = JSON.stringify({ ...sessions, [session.owner]: session });
      if (Buffer.byteLength(data) > maxStoreMetadata) {
        throw new ReviewError(507, 'The notebook has reached its storage limit.');
      }
      if (snapshot) {
        const size = snapshot.bytes.length;
        if ((imageSizes.get(session.owner) || 0) + size > maxSessionImages || totalImageSize + size > maxStoreImages) {
          throw new ReviewError(507, 'Snapshot storage is full. Your draft is still available to retry.');
        }
        fs.mkdirSync(assets, { recursive: true, mode: 0o700 });
        const target = path.join(assets, snapshot.meta.id + '.webp');
        const handle = fs.openSync(target, 'wx', 0o600);
        writtenAsset = target;
        try {
          fs.writeFileSync(handle, snapshot.bytes);
          fs.fsyncSync(handle);
        } finally { fs.closeSync(handle); }
      }
      fs.writeFileSync(temp, data, { mode: 0o600, flush: true });
      fs.renameSync(temp, file);
    } catch (error) {
      if (writtenAsset) {
        try { fs.unlinkSync(writtenAsset); } catch {}
      }
      if (error instanceof ReviewError) throw error;
      console.error('Review store write failed', error.code || error.name);
      throw new ReviewError(503, 'The notebook could not save this change. Try again in a moment.');
    }
    const previous = sessions[session.owner];
    if (previous?.guest && previous.guest !== session.guest) byKey.delete(previous.guest);
    if (session.previewAccessId && session.previewAccessId !== (previous?.previewAccessId ?? previous?.previewId)) {
      byPreviewAccess.delete(previous?.previewAccessId ?? previous?.previewId);
    }
    sessions[session.owner] = session;
    index(session);
    if (snapshot) recordImage(session, snapshot.meta);
  }

  function create({ name, url, port, operationId }) {
    if (operationId !== undefined && (typeof operationId !== 'string' || !/^[\w-]{16,80}$/.test(operationId))) {
      throw new ReviewError(400, 'A valid request ID is required.');
    }
    if (operationId) {
      const previous = Object.values(sessions).find(session => session.creationId === operationId);
      if (previous) {
        if (previous.name !== name || previous.url !== url || previous.port !== port) {
          throw new ReviewError(409, 'This request ID was already used for a different review.');
        }
        return { owner: previous.owner, guest: previous.guest };
      }
    }
    if (Object.keys(sessions).length >= 1000) throw new ReviewError(503, 'This notebook has reached its session limit.');
    const session = { owner: id(), guest: id(), name, url, port, local: !url, notes: [],
      previewId: url ? undefined : id(), creationId: operationId };
    commit(session);
    return { owner: session.owner, guest: session.guest };
  }

  function setClientAccess(session, action, guest) {
    if (!['end', 'invite'].includes(action)) throw new ReviewError(400, 'Choose an access action.');
    if (guest !== (session.guest ?? null)) throw new ReviewError(409, 'The client link changed. Reopen invite settings and try again.');
    if ((action === 'invite') === !!session.guest) return session;
    const next = { ...session, guest: action === 'invite' ? id() : null };
    if (session.local && action === 'end') next.previewAccessId = id();
    commit(next);
    return next;
  }

  function operation(data, role) {
    if (typeof data.operationId !== 'string' || !/^[\w-]{16,80}$/.test(data.operationId)) {
      throw new ReviewError(400, 'A valid request ID is required.');
    }
    return { id: data.operationId, role };
  }

  function replay(previous, op, note) {
    if (previous?.id !== op.id || previous.role !== op.role) return false;
    if (previous.hash !== op.hash) throw new ReviewError(409, 'This request ID was already used for a different change.', publicNote(note));
    return true;
  }

  function add(session, role, data) {
    const op = operation(data, role);
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text || text.length > 500) throw new ReviewError(400, 'Enter a note between 1 and 500 characters.');
    const viewport = readViewport(data.viewport);
    let strokes = readStrokes(data.strokes);
    const { textPosition } = data;
    let textAnnotations = readTextAnnotations(data.textAnnotations);
    if (session.local) {
      strokes = withWitness(strokes, data.strokes);
      if (textAnnotations) textAnnotations = withWitness(textAnnotations, data.textAnnotations);
    }
    if (textPosition !== undefined && (!isPosition(textPosition) || textAnnotations !== undefined)) {
      throw new ReviewError(400, 'Place the text within the preview using coordinates from 0 to 100.');
    }
    const contents = [text, viewport, strokes, data.snapshot];
    if (textPosition || textAnnotations) contents.push(textPosition || textAnnotations);
    op.hash = hash(JSON.stringify(contents));
    const existing = session.notes.find(note => note.operation?.id === op.id && note.operation.role === role);
    if (existing && replay(existing.operation, op, existing)) return { note: existing, replayed: true };
    if (session.notes.length >= maxNotes) throw new ReviewError(409, 'This review has reached its limit of 200 notes.');
    const before = readSnapshot(data.snapshot, viewport, strokes.length > 0 || !!textPosition || !!textAnnotations?.length);
    const note = { id: id(), text, strokes, textPosition, textAnnotations, viewport, before: before.meta, status: 'open', author: role, version: 1,
      created: new Date().toISOString(), history: [], operation: op };
    const next = { ...session, notes: [...session.notes, note] };
    commit(next, before);
    return { note, session: next };
  }

  function transition(session, role, noteId, data, { agent = false } = {}) {
    const current = session.notes.find(note => note.id === noteId);
    if (!current) throw new ReviewError(404, 'This review item could not be found.');
    const { status, version } = data;
    const requiredRole = { fixed: 'owner', approved: 'guest', open: 'guest' }[status];
    if (!['fixed', 'approved', 'open'].includes(status)) throw new ReviewError(400, 'Choose a valid review action.');
    if (role !== requiredRole) throw new ReviewError(403, 'This action needs the ' + (requiredRole === 'owner' ? 'developer' : 'client') + ' link.');
    if (!Number.isInteger(version) || version < 0) throw new ReviewError(400, 'A valid item version is required.');
    const op = operation(data, role);
    const feedback = typeof data.feedback === 'string' ? data.feedback.trim() : '';
    const summary = typeof data.fixSummary === 'string' ? data.fixSummary.trim() : '';
    if (agent && (!summary || summary.length > 500)) throw new ReviewError(400, 'Enter a fix summary of up to 500 characters.');
    const contents = [status, version, feedback, data.viewport, data.snapshot];
    if (agent) contents.push(summary);
    op.hash = hash(JSON.stringify(contents));
    if (current.history.some(event => replay(event.operation, op, current))) return { note: current, replayed: true };
    if (version !== current.version) {
      throw new ReviewError(409, 'This item changed in another review. Check the latest version and try again.', publicNote(current));
    }
    const requiredState = status === 'fixed' ? 'open' : 'fixed';
    const addingEvidence = status === 'fixed' && current.status === 'fixed' && !current.after && data.snapshot !== undefined;
    if ((!addingEvidence && current.status !== requiredState) || (status === 'approved' && !current.after)) {
      throw new ReviewError(409, 'That action is unavailable for the current item.', publicNote(current));
    }
    if (current.history.length >= (status === 'approved' ? maxTransitions : maxTransitions - 1)) {
      throw new ReviewError(409, 'This item has reached its revision limit. Create a new note for further changes.', publicNote(current));
    }
    if (status === 'open' && (!feedback || feedback.length > 500)) {
      throw new ReviewError(400, 'Explain what still needs work in up to 500 characters.');
    }
    const needsImage = status === 'fixed' && (!agent || data.snapshot !== undefined);
    const after = needsImage ? readSnapshot(data.snapshot,
      agent && data.viewport === undefined ? undefined : readViewport(data.viewport), false) : undefined;
    const event = { by: role, from: current.status, to: status, at: new Date().toISOString(), operation: op };
    if (after) event.snapshot = after.meta;
    if (agent) event.summary = summary;
    if (addingEvidence) event.evidence = true;
    if (status === 'approved') event.snapshotId = current.after.id;
    if (status === 'open') {
      event.feedback = feedback;
      event.snapshotId = current.after?.id;
    }
    const note = { ...current, status, version: version + 1, after: status === 'fixed' ? after?.meta : current.after,
      history: [...current.history, event] };
    const next = { ...session, notes: session.notes.map(item => item === current ? note : item) };
    commit(next, after);
    return { note, session: next };
  }

  function recordPacket(owner, version) {
    const session = byKey.get(owner);
    if (session.downloadedPacket !== version && packetVersion(session) === version) {
      commit({ ...session, downloadedPacket: version });
    }
  }

  function snapshotPath(session, snapshotId) {
    if (!/^[\w-]{24}$/.test(snapshotId)) return;
    if (session.notes.some(note => note.before?.id === snapshotId || note.history.some(event => event.snapshot?.id === snapshotId))) {
      return path.resolve(assets, snapshotId + '.webp');
    }
  }

  return { find: key => byKey.get(key), findPreview: id => byPreview.get(id), findPreviewAccess: id => byPreviewAccess.get(id),
    create, add, transition, snapshotPath, recordPacket, setClientAccess };
}

module.exports = { openStore, ReviewError, publicNote, readLiveDraft, packetVersion };
