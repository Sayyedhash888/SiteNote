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
  const { operation, history, aiRequestId, ...fields } = note;
  return { ...fields, history: history.map(({ operation, ...event }) => event) };
}

function snapshots(note) {
  return [note.before, ...((note.history || []).map(event => event.snapshot))].filter(Boolean);
}

function openStore(file) {
  const { DatabaseSync } = require('node:sqlite');
  const assets = file + '.snapshots';
  fs.closeSync(fs.openSync(file + '.sqlite', 'a', 0o600));
  const database = new DatabaseSync(file + '.sqlite');
  database.exec(
    'PRAGMA synchronous = FULL;' +
    'CREATE TABLE IF NOT EXISTS sessions (owner TEXT PRIMARY KEY, payload TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, image BLOB NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS migration (done INTEGER PRIMARY KEY);'
  );
  const write = database.prepare('INSERT INTO sessions (owner, payload) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET payload = excluded.payload');
  const writeImage = database.prepare('INSERT INTO snapshots (id, image) VALUES (?, ?)');
  const deleteImage = database.prepare('DELETE FROM snapshots WHERE id = ?');
  const readImage = database.prepare('SELECT image FROM snapshots WHERE id = ?');
  if (!database.prepare('SELECT done FROM migration').get()) {
    database.exec('BEGIN IMMEDIATE');
    try {
      if (!database.prepare('SELECT done FROM migration').get()) {
        const legacy = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        for (const session of Object.values(legacy)) {
          write.run(session.owner, JSON.stringify(session));
          for (const note of session.notes || []) {
            for (const { id: imageId } of snapshots(note)) {
              if (!/^[\w-]{24}$/.test(imageId)) continue;
              try { writeImage.run(imageId, fs.readFileSync(path.join(assets, imageId + '.webp'))); }
              catch (error) { if (error.code !== 'ENOENT') throw error; }
            }
          }
        }
        database.exec('INSERT INTO migration VALUES (1)');
      }
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  const sessions = Object.fromEntries(database.prepare('SELECT owner, payload FROM sessions').all()
    .map(({ owner, payload }) => [owner, JSON.parse(payload)]));
  let metadataSize = 0;
  const byKey = new Map();
  const byPreview = new Map();
  const byPreviewAccess = new Map();
  function index(session) {
    byKey.set(session.owner, session);
    if (session.guest) byKey.set(session.guest, session);
    if (session.previewId) {
      byPreview.set(session.previewId, session);
      byPreviewAccess.set(session.previewAccessId ?? session.previewId, session);
      if (session.guestPreviewId) byPreviewAccess.set(session.guestPreviewId, session);
    }
  }
  const imageSizes = new Map();
  let totalImageSize = 0;
  function recordImage(session, snapshot, multiplier = 1) {
    const size = snapshot.size * multiplier;
    totalImageSize += size;
    imageSizes.set(session.owner, (imageSizes.get(session.owner) || 0) + size);
  }
  for (const session of Object.values(sessions)) {
    normalize(session);
    metadataSize += Buffer.byteLength(JSON.stringify(session));
    index(session);
    for (const note of session.notes) {
      if (note.before) recordImage(session, note.before);
      for (const event of note.history) if (event.to === 'fixed' && event.snapshot) recordImage(session, event.snapshot);
    }
  }

  function commit(session, snapshot, removedImages = []) {
    const previous = sessions[session.owner];
    const data = JSON.stringify(session);
    const changeSize = Buffer.byteLength(data) - (previous ? Buffer.byteLength(JSON.stringify(previous)) : 0);
    try {
      if (Buffer.byteLength(data) > maxSessionMetadata) {
        throw new ReviewError(507, 'This review has reached its storage limit.');
      }
      if (metadataSize + changeSize > maxStoreMetadata) {
        throw new ReviewError(507, 'The notebook has reached its storage limit.');
      }
      if (snapshot) {
        const size = snapshot.bytes.length;
        if ((imageSizes.get(session.owner) || 0) + size > maxSessionImages || totalImageSize + size > maxStoreImages) {
          throw new ReviewError(507, 'Snapshot storage is full. Your draft is still available to retry.');
        }
      }
      database.exec('BEGIN IMMEDIATE');
      try {
        if (snapshot) writeImage.run(snapshot.meta.id, snapshot.bytes);
        for (const image of removedImages) deleteImage.run(image.id);
        write.run(session.owner, data);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    } catch (error) {
      if (error instanceof ReviewError) throw error;
      console.error('Review store write failed', error.code || error.name);
      throw new ReviewError(503, 'The notebook could not save this change. Try again in a moment.');
    }
    metadataSize += changeSize;
    if (previous?.guest && previous.guest !== session.guest) byKey.delete(previous.guest);
    if (previous?.guestPreviewId && previous.guestPreviewId !== session.guestPreviewId) byPreviewAccess.delete(previous.guestPreviewId);
    if (session.previewAccessId && session.previewAccessId !== (previous?.previewAccessId ?? previous?.previewId)) {
      byPreviewAccess.delete(previous?.previewAccessId ?? previous?.previewId);
    }
    sessions[session.owner] = session;
    index(session);
    if (snapshot) recordImage(session, snapshot.meta);
    for (const image of removedImages) recordImage(session, image, -1);
  }

  function create({ name, url, port, mode = 'client', operationId }) {
    if (operationId !== undefined && (typeof operationId !== 'string' || !/^[\w-]{16,80}$/.test(operationId))) {
      throw new ReviewError(400, 'A valid request ID is required.');
    }
    if (operationId) {
      const previous = Object.values(sessions).find(session => session.creationId === operationId);
      if (previous) {
        if (previous.name !== name || previous.url !== url || previous.port !== port || (previous.mode ?? 'client') !== mode) {
          throw new ReviewError(409, 'This request ID was already used for a different review.');
        }
        return { owner: previous.owner, guest: previous.guest };
      }
    }
    if (Object.keys(sessions).length >= 1000) throw new ReviewError(503, 'This notebook has reached its session limit.');
    const session = { owner: id(), guest: mode === 'solo' ? null : id(), name, url, port, mode, local: !url, notes: [],
      previewId: url ? undefined : id(), creationId: operationId };
    commit(session);
    return { owner: session.owner, guest: session.guest };
  }

  function setClientAccess(session, action, guest, expiresInDays) {
    if (session.mode === 'solo') throw new ReviewError(403, 'Flight Deck does not issue client links.');
    if (!['end', 'invite'].includes(action)) throw new ReviewError(400, 'Choose an access action.');
    if (guest !== (session.guest ?? null)) throw new ReviewError(409, 'The client link changed. Reopen invite settings and try again.');
    if (expiresInDays !== undefined && ![1, 7, 30].includes(expiresInDays)) throw new ReviewError(400, 'Choose a valid link expiry.');
    const invite = action === 'invite';
    const active = !!session.guest && !expired(session);
    if ((invite && active && expiresInDays === undefined) || (!invite && !session.guest)) return session;
    const next = { ...session, guest: invite ? id() : null,
      guestExpiresAt: invite && expiresInDays ? Date.now() + expiresInDays * 86400000 : undefined,
      guestPreviewId: invite && expiresInDays && session.local ? id() : undefined };
    if (session.local) next.previewAccessId = id();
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

  function add(session, role, data, { widget = false } = {}) {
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
    const sendToAi = role === 'owner' && data.sendToAi === true;
    if (sendToAi) contents.push(true);
    let anchor;
    if (widget && data.anchor !== undefined) {
      const { path, page, tag, elementId } = data.anchor || {};
      if (typeof page !== 'string' || page.length > 1024 || !/^\/(?![\/\\])/.test(page) ||
          /[?#\\]/.test(page) || !Array.isArray(path) || path.length > 32 ||
          !path.every(index => Number.isSafeInteger(index) && index >= 0 && index <= 10000) ||
          typeof tag !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(tag) ||
          typeof elementId !== 'string' || elementId.length > 120) throw new ReviewError(400, 'Invalid widget anchor.');
      anchor = { path, page, tag, elementId };
      contents.push(anchor);
    }
    op.hash = hash(JSON.stringify(contents));
    const existing = session.notes.find(note => note.operation?.id === op.id && note.operation.role === role);
    if (existing && replay(existing.operation, op, existing)) return { note: existing, replayed: true };
    if (session.notes.length >= maxNotes) throw new ReviewError(409, 'This review has reached its limit of 200 notes.');
    const before = data.snapshot === undefined ? undefined :
      readSnapshot(data.snapshot, viewport, strokes.length > 0 || !!textPosition || !!textAnnotations?.length);
    const note = { id: id(), text, strokes, textPosition, textAnnotations, anchor, viewport, before: before?.meta, status: 'open', author: role, version: 1,
      created: new Date().toISOString(), history: [], operation: op };
    if (sendToAi) Object.assign(note, { aiRequestedAt: note.created, aiRequestId: op.id });
    const next = { ...session, notes: [...session.notes, note] };
    commit(next, before);
    return { note, session: next };
  }

  function transition(session, role, noteId, data, { agent = false, autoEvidence } = {}) {
    const current = session.notes.find(note => note.id === noteId);
    if (!current) throw new ReviewError(404, 'This review item could not be found.');
    const { status, version } = data;
    const requiredRole = status === 'fixed' || session.mode === 'solo' ? 'owner' : 'guest';
    if (!['fixed', 'approved', 'open'].includes(status)) throw new ReviewError(400, 'Choose a valid review action.');
    if (role !== requiredRole) throw new ReviewError(403, 'This action needs the ' + (requiredRole === 'owner' ? 'developer' : 'client') + ' link.');
    if (!Number.isInteger(version) || version < 0) throw new ReviewError(400, 'A valid item version is required.');
    const op = operation(data, role);
    const feedback = typeof data.feedback === 'string' ? data.feedback.trim() : '';
    const reviewerName = typeof data.reviewerName === 'string' ? data.reviewerName.trim() : '';
    const summary = typeof data.fixSummary === 'string' ? data.fixSummary.trim() : '';
    if (agent && (!summary || summary.length > 500)) throw new ReviewError(400, 'Enter a fix summary of up to 500 characters.');
    const contents = [status, version, feedback, data.viewport, data.snapshot];
    if (reviewerName && status === 'approved' && role === 'guest') contents.push(reviewerName);
    if (agent) contents.push(summary);
    if (agent && data.autoSnapshot === true) contents.push(true);
    op.hash = hash(JSON.stringify(contents));
    if (current.history.some(event => replay(event.operation, op, current))) return { note: current, replayed: true };
    if (version !== current.version) {
      throw new ReviewError(409, 'This item changed in another review. Check the latest version and try again.', publicNote(current));
    }
    const requiredState = status === 'fixed' ? 'open' : 'fixed';
    const evidence = autoEvidence ?? data;
    const addingEvidence = status === 'fixed' && current.status === 'fixed' && !current.after && evidence.snapshot !== undefined;
    if ((!addingEvidence && current.status !== requiredState) || (status === 'approved' && !current.after)) {
      throw new ReviewError(409, 'That action is unavailable for the current item.', publicNote(current));
    }
    if (status === 'approved' && role === 'guest' && (!reviewerName || reviewerName.length > 80)) {
      throw new ReviewError(400, 'Enter your name in up to 80 characters.');
    }
    if (current.history.length >= (status === 'approved' ? maxTransitions : maxTransitions - 1)) {
      throw new ReviewError(409, 'This item has reached its revision limit. Create a new note for further changes.', publicNote(current));
    }
    if (status === 'open' && (!feedback || feedback.length > 500)) {
      throw new ReviewError(400, 'Explain what still needs work in up to 500 characters.');
    }
    const needsImage = status === 'fixed' && (!agent || evidence.snapshot !== undefined);
    const after = needsImage ? readSnapshot(evidence.snapshot,
      agent && evidence.viewport === undefined ? undefined : readViewport(evidence.viewport), false) : undefined;
    const event = { by: role, from: current.status, to: status, at: new Date().toISOString(), operation: op };
    if (after) event.snapshot = after.meta;
    if (autoEvidence) event.replayedPreview = true;
    if (agent) event.summary = summary;
    if (addingEvidence) event.evidence = true;
    if (status === 'approved') {
      event.snapshotId = current.after.id;
      if (role === 'guest') event.reviewerName = reviewerName;
    }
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

  function requestAi(session, noteId, data) {
    const note = session.notes.find(item => item.id === noteId);
    if (!note) throw new ReviewError(404, 'This review note could not be found.');
    const op = operation(data, 'owner');
    if (note.aiRequestId === op.id) return { note, replayed: true };
    const queued = { ...note, aiRequestedAt: new Date().toISOString(), aiRequestId: op.id, aiAcceptedAt: undefined };
    const next = { ...session, notes: session.notes.map(item => item === note ? queued : item) };
    commit(next);
    return { note: queued, session: next };
  }

  function acceptAi(owner, noteId, requestId) {
    const session = byKey.get(owner);
    const note = session.notes.find(item => item.id === noteId);
    if (!note || note.aiRequestId !== requestId || note.aiAcceptedAt) return { note };
    const accepted = { ...note, aiAcceptedAt: new Date().toISOString() };
    const next = { ...session, notes: session.notes.map(item => item === note ? accepted : item) };
    commit(next);
    return { note: accepted, session: next };
  }

  function deleteNote(session, noteId, version) {
    const note = session.notes.find(item => item.id === noteId);
    if (!note) return;
    if (note.version !== version) throw new ReviewError(409, 'This note changed. Review the latest version before deleting it.');
    const next = { ...session, notes: session.notes.filter(item => item !== note) };
    commit(next, undefined, snapshots(note));
    return next;
  }

  function snapshotBytes(session, snapshotId) {
    if (!/^[\w-]{24}$/.test(snapshotId)) return;
    if (session.notes.some(note => snapshots(note).some(snapshot => snapshot.id === snapshotId))) {
      const image = readImage.get(snapshotId)?.image;
      if (image) return Buffer.from(image);
    }
  }

  function expired(session) { return session.guestExpiresAt && Date.now() >= session.guestExpiresAt; }
  return { find: key => {
    const session = byKey.get(key);
    return session && (key === session.owner || !expired(session)) ? session : undefined;
  }, findPreview: id => byPreview.get(id), findPreviewAccess: id => {
    const session = byPreviewAccess.get(id);
    return session && (id !== session.guestPreviewId || !expired(session)) ? session : undefined;
  },
    create, add, transition, requestAi, acceptAi, deleteNote, snapshotBytes, recordPacket, setClientAccess };
}

module.exports = { openStore, ReviewError, publicNote, readLiveDraft, packetVersion };
