const { createHash, randomBytes } = require('node:crypto');

const id = () => randomBytes(18).toString('base64url');
const hash = value => createHash('sha256').update(value).digest('hex');
const maxSnapshotEdge = 4096;
const maxNotes = 200;
const maxTransitions = 50;
const maxSessionMetadata = 2 * 1024 * 1024;
const maxStoreMetadata = 32 * 1024 * 1024;
const maxProjectedPercent = 1e7;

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

function isPosition(point, offscreen = false) {
  return Array.isArray(point) && point.length === 2 && point.every(n => Number.isFinite(n) &&
    (offscreen ? Math.abs(n) <= maxProjectedPercent : n >= 0 && n <= 100));
}

function readScroll(value) {
  if (!value || ![value.x, value.y].every(n => Number.isFinite(n) && Math.abs(n) <= 10000000) ||
      typeof value.page !== 'string' || value.page.length > 1024 || !/^\/(?!\/)[^?\s]*$/.test(value.page)) return;
  const scroll = { x: value.x, y: value.y, page: value.page };
  if (value.viewport && [value.viewport.width, value.viewport.height].every(n => Number.isInteger(n) && n > 0 && n <= 10000) &&
      Array.isArray(value.tile) && value.tile.length === 4 && value.tile.every(n => Number.isFinite(n) && n >= 0 && n <= 10000) &&
      value.tile[2] > 0 && value.tile[3] > 0) Object.assign(scroll, { viewport: value.viewport, tile: value.tile });
  return scroll;
}

function readTextAnnotations(value, { anchors, offscreen } = {}) {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length > 20) throw new ReviewError(400, 'Use up to 20 text labels per note.');
  return value.map(label => {
    const text = typeof label?.text === 'string' ? label.text.trim() : '';
    const witness = anchors && readWitness(label?.witness, offscreen);
    if (!text || text.length > 500 || !isPosition(label.position, offscreen && witness)) {
      throw new ReviewError(400, 'Each text label needs up to 500 characters and a position within the preview.');
    }
    const scroll = anchors && readScroll(label.scroll);
    return { text, position: label.position, ...(witness ? { witness } : {}), ...(scroll ? { scroll } : {}) };
  });
}

function readStrokes(value, { anchors, offscreen } = {}) {
  if (!Array.isArray(value) || value.length > 48) throw new ReviewError(400, 'Use up to 48 strokes per note.');
  let count = 0;
  return value.map(stroke => {
    const { points, size } = stroke ?? {};
    const witness = anchors && readWitness(stroke?.witness, offscreen);
    if (!Array.isArray(points) || !points.length || (count += points.length) > 3000 ||
        !points.every(point => isPosition(point, offscreen && witness)) ||
        ![0.25, 0.5, 0.9].includes(size)) {
      throw new ReviewError(400, 'The drawing is too large or contains invalid coordinates.');
    }
    const scroll = anchors && readScroll(stroke.scroll);
    return { size, points, ...(witness ? { witness } : {}), ...(scroll ? { scroll } : {}) };
  });
}

function readWitness(witness, offscreen) {
  if (!witness) return;
  const { point, offset, path, key, size, viewport, page, context, dom_context } = witness;
  if (!isPosition(point, offscreen) || !isPosition(offset) || typeof key !== 'string' || !/^[0-9a-f]{8}$/.test(key) ||
      !Array.isArray(path) || path.length > 32 || !path.every(n => Number.isSafeInteger(n) && n >= 0 && n <= 100000) ||
      !Array.isArray(size) || size.length !== 2 || !size.every(n => Number.isFinite(n) && n > 0 && n <= 100000) ||
      !viewport || ![viewport.width, viewport.height].every(n => Number.isInteger(n) && n >= 1 && n <= 10000)) return;
  const route = typeof page === 'string' && page.length <= 1024 && /^\/(?!\/)[^#?\\\s]*(?:#!?\/[^#?\\\s]*)?$/.test(page) ? { page } : {};
  const identity = typeof context === 'string' && /^[0-9a-f]{8}$/.test(context) ? { context } : {};
  const dom = readDomContext(dom_context);
  return { point, offset, path, key, size, viewport: readViewport(viewport), ...route, ...identity, ...(dom ? { dom_context: dom } : {}) };
}

function readDomContext(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  const { selector, tag, text, attributes, bounding_box, viewport, computed_styles, outer_html_snippet } = value;
  const short = (s, max) => typeof s === 'string' && s.length <= max;
  const styles = ['display', 'position', 'width', 'height', 'margin', 'padding', 'fontSize', 'fontWeight', 'lineHeight', 'color', 'backgroundColor', 'flexDirection', 'gap', 'zIndex', 'overflow'];
  if (!short(selector, 2048) || !short(tag, 64) || !/^[a-z][a-z0-9-]*$/.test(tag) || !short(text, 200) ||
      !short(outer_html_snippet, 500) || !attributes || typeof attributes !== 'object' || Array.isArray(attributes) ||
      Object.keys(attributes).length > 32 || !computed_styles || typeof computed_styles !== 'object' || Array.isArray(computed_styles) ||
      !bounding_box || !['x', 'y', 'width', 'height'].every(k => Number.isFinite(bounding_box[k]) && Math.abs(bounding_box[k]) <= 1000000) ||
      bounding_box.width < 0 || bounding_box.height < 0 || !viewport ||
      ![viewport.width, viewport.height].every(n => Number.isInteger(n) && n >= 1 && n <= 10000)) return;
  const attrs = {};
  for (const [name, item] of Object.entries(attributes)) {
    if (!/^(id|class|href|src|aria-label|data-[\w-]+)$/.test(name) || name.length > 128) return;
    if (name === 'class') {
      if (!Array.isArray(item) || item.length > 32 || !item.every(s => short(s, 128))) return;
    } else if (!short(item, 256)) return;
    attrs[name] = item;
  }
  if (Object.keys(computed_styles).some(name => !styles.includes(name)) ||
      !styles.every(name => short(computed_styles[name], 128))) return;
  return { selector, tag, text, attributes: attrs,
    bounding_box: Object.fromEntries(['x', 'y', 'width', 'height'].map(k => [k, bounding_box[k]])),
    viewport: readViewport(viewport), computed_styles: Object.fromEntries(styles.map(k => [k, computed_styles[k]])), outer_html_snippet };
}

function readLiveDraft(value) {
  if (value === null) return null;
  const { viewport, strokes, textAnnotations, text } = value ?? {};
  if (typeof text !== 'string' || text.length > 500) throw new ReviewError(400, 'Invalid live draft.');
  const draft = { viewport: readViewport(viewport), strokes: readStrokes(strokes, { anchors: true }),
    textAnnotations: readTextAnnotations(textAnnotations, { anchors: true }) || [], text: text.trim() };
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

function webpSize(bytes, maxEdge = 1280) {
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
  if (frame?.every(n => n > 0 && n <= maxEdge)) return frame;
}

function readSnapshot(value, viewport, matchAspect, noteId, kind, managed) {
  const { id, width, height } = value ?? {};
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some(key => !['id', 'width', 'height', 'data'].includes(key)) ||
      typeof id !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id) ||
      ![width, height].every(n => Number.isInteger(n) && n > 0 && n <= maxSnapshotEdge)) {
    throw new ReviewError(400, 'Provide a valid snapshot ID and dimensions.');
  }
  if (matchAspect && Math.abs(width * viewport.height - height * viewport.width) > Math.max(
    width * viewport.height * 0.03, viewport.width, viewport.height
  )) {
    throw new ReviewError(400, 'Crop to the same proportions as the annotated preview or remove the annotations.');
  }
  const meta = { id, width, height, viewport: viewport ?? { width, height } };
  if (value.data === undefined) return { meta };
  const maxKiB = managed ? 512 : 120;
  const maxBytes = maxKiB * 1024;
  const maxEdge = maxSnapshotEdge;
  if (typeof value.data !== 'string' || value.data.length > Math.ceil(maxBytes / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(value.data)) throw new ReviewError(400, `Attach a WebP up to ${maxKiB} KiB.`);
  const bytes = Buffer.from(value.data, 'base64');
  const dimensions = bytes.length <= maxBytes && bytes.toString('base64') === value.data && webpSize(bytes, maxEdge);
  if (!dimensions || dimensions[0] !== width || dimensions[1] !== height) {
    throw new ReviewError(400, `Attach a valid still WebP up to ${maxEdge} pixels per side with matching dimensions.`);
  }
  return { meta: { ...meta, bytes: bytes.length }, image: { id, noteId, kind, width, height, bytes } };
}

function packetVersion(session) {
  if (session.notes.length) return hash(JSON.stringify(session.notes.map(note => [note.id, note.version])));
}

function authorName(value, role) {
  return (typeof value === 'string' ? value.replace(/[\x00-\x1f\x7f-\x9f]/g, '').trim().slice(0, 60).trim() : '') || (role === 'owner' ? 'Dev' : 'Client');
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
    if (!Array.isArray(note.replies)) note.replies = [];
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

const defaultLeaseSeconds = 300;
const maxLeaseSeconds = 3600;
const agentIdPattern = /^[\w.-]{1,80}$/;
const validAgentId = agentId => typeof agentId === 'string' && agentIdPattern.test(agentId);

function activeAiClaim(note, now = Date.now()) {
  const claim = note.aiClaim;
  if (note.status === 'open' && claim && Date.parse(claim.leaseExpiresAt) > now) return claim;
}

function newAiClaim(agentId, now, ttlSeconds = defaultLeaseSeconds) {
  return { claimedBy: agentId, claimedAt: new Date(now).toISOString(),
    leaseExpiresAt: new Date(now + ttlSeconds * 1000).toISOString() };
}

function publicNote(note) {
  const { operation, beforeOperation, history, aiRequestId, aiClaim, aiClaimPrincipal, ...fields } = note;
  return { ...fields, replies: (note.replies || []).map(({ operation, ...reply }) => reply), history: history.map(({ operation, ...event }) => event) };
}

const snapshotSchema = 'CREATE TABLE IF NOT EXISTS snapshots (id TEXT PRIMARY KEY, note_id TEXT NOT NULL, ' +
  "kind TEXT NOT NULL CHECK (kind IN ('before', 'after')), mime TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL, data BLOB NOT NULL);";
const snapshotInsert = 'INSERT INTO snapshots (id, note_id, kind, mime, width, height, data) VALUES (?, ?, ?, ?, ?, ?, ?)';

const schema =
  'CREATE TABLE IF NOT EXISTS sessions (owner TEXT PRIMARY KEY, payload TEXT NOT NULL);' +
  'CREATE TABLE IF NOT EXISTS migration (done INTEGER PRIMARY KEY);';

function createStore(storage, credential = id) {
  const sessions = Object.fromEntries(storage.sessions()
    .map(({ owner, payload }) => [owner, JSON.parse(payload)]));
  let metadataSize = 0;
  const byKey = new Map();
  const byPreview = new Map();
  const byPreviewAccess = new Map();
  function index(session) {
    byKey.set(session.owner, session);
    if (session.guest) byKey.set(session.guest, session);
    if (session.local && session.previewId) {
      byPreview.set(session.previewId, session);
      byPreviewAccess.set(session.previewAccessId ?? session.previewId, session);
      if (session.guestPreviewId) byPreviewAccess.set(session.guestPreviewId, session);
    }
  }
  for (const session of Object.values(sessions)) {
    normalize(session);
    metadataSize += Buffer.byteLength(JSON.stringify(session));
    index(session);
  }

  function commit(session, image, deletedNoteId) {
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
      if (image) {
        const used = session.notes.reduce((sum, note) => sum + (note.before?.bytes || 0) +
          note.history.reduce((total, event) => total + (event.snapshot?.bytes || 0), 0), 0);
        if (used > 64 * 1024 * 1024) throw new ReviewError(507, 'This review has reached its snapshot storage limit.');
      }
      storage.write(session.owner, data, image, deletedNoteId);
    } catch (error) {
      if (error instanceof ReviewError) throw error;
      console.error('Review store write failed', error.code || error.name);
      throw new ReviewError(503, 'The notebook could not save this change. Try again in a moment.');
    }
    const publish = () => {
      metadataSize += changeSize;
      if (previous?.guest && previous.guest !== session.guest) byKey.delete(previous.guest);
      if (previous?.guestPreviewId && previous.guestPreviewId !== session.guestPreviewId) byPreviewAccess.delete(previous.guestPreviewId);
      if (previous?.previewId && (!session.local || previous.previewId !== session.previewId)) {
        byPreview.delete(previous.previewId);
        byPreviewAccess.delete(previous.previewAccessId ?? previous.previewId);
      }
      if (session.previewAccessId && session.previewAccessId !== (previous?.previewAccessId ?? previous?.previewId)) {
        byPreviewAccess.delete(previous?.previewAccessId ?? previous?.previewId);
      }
      sessions[session.owner] = session;
      index(session);
    };
    if (storage.afterCommit) storage.afterCommit(publish);
    else publish();
  }

  function create({ name, url, source = url ? 'url' : 'local', port, mode = 'client', operationId, notebook, linkTtl }) {
    if (operationId !== undefined && (typeof operationId !== 'string' || !/^[\w-]{16,80}$/.test(operationId))) {
      throw new ReviewError(400, 'A valid request ID is required.');
    }
    if (operationId) {
      const previous = Object.values(sessions).find(session => session.creationId === operationId);
      if (previous) {
        const previousSource = previous.source ?? (previous.local ? 'local' : 'url');
        if (previous.name !== name || previous.url !== url || previous.port !== port ||
            previousSource !== source || (previous.mode ?? 'client') !== mode) {
          throw new ReviewError(409, 'This request ID was already used for a different review.');
        }
        return { owner: previous.owner, guest: previous.guest };
      }
    }
    if (Object.keys(sessions).length >= 1000) throw new ReviewError(503, 'This notebook has reached its session limit.');
    const session = { owner: credential(), guest: mode === 'solo' ? null : credential(), name, source, url, port, mode, local: !url, notes: [],
      previewId: url ? undefined : credential(), creationId: operationId };
    if (notebook) {
      session.notebook = { created_at: Date.now(), ...notebook };
      if (session.guest) {
        session.guestExpiresAt = Date.now() + linkTtl;
        if (session.local) {
          session.previewAccessId = credential();
          session.guestPreviewId = credential();
        }
      }
    }
    commit(session);
    return { owner: session.owner, guest: session.guest };
  }

  function setClientAccess(session, action, guest, expiresInDays) {
    if (session.mode === 'solo') throw new ReviewError(403, 'Client links are available in Zephyr. Slate notebooks are private.');
    if (!['end', 'invite'].includes(action)) throw new ReviewError(400, 'Choose an access action.');
    if (guest !== (session.guest ?? null)) throw new ReviewError(409, 'The client link changed. Reopen invite settings and try again.');
    if (expiresInDays !== undefined && ![1, 7, 30].includes(expiresInDays)) throw new ReviewError(400, 'Choose a valid link expiry.');
    const invite = action === 'invite';
    const active = !!session.guest && !expired(session);
    if ((invite && active && expiresInDays === undefined) || (!invite && !session.guest)) return session;
    const next = { ...session, guest: invite ? credential() : null,
      guestExpiresAt: invite && expiresInDays ? Date.now() + expiresInDays * 86400000 : undefined,
      guestPreviewId: invite && expiresInDays && session.local ? credential() : undefined };
    if (session.local) next.previewAccessId = credential();
    commit(next);
    return next;
  }

  function notebookAccess(session, action, ttl, expected = session.guest) {
    if (session.mode === 'solo') throw new ReviewError(403, 'Client links are available in Zephyr. Slate notebooks are private.');
    if (expected !== session.guest) throw new ReviewError(409, 'The client link changed. Reopen sharing and try again.');
    if (action === 'get' || (action === 'renew' && session.guest && !expired(session))) return session;
    if (!['renew', 'regenerate', 'extend', 'end'].includes(action)) throw new ReviewError(400, 'Choose an access action.');
    if (action === 'extend' && !session.guest) throw new ReviewError(409, 'Create a client link first.');
    const next = { ...session };
    if (action === 'extend') {
      next.guestExpiresAt = Math.max(Date.now(), session.guestExpiresAt || 0) + ttl;
    } else {
      next.guest = action === 'end' ? null : credential();
      next.guestExpiresAt = next.guest ? Date.now() + ttl : undefined;
      if (session.local) {
        next.guestPreviewId = next.guest ? credential() : undefined;
        // Replace an old, shared preview credential when migrating legacy rooms.
        next.previewAccessId = session.previewAccessId ?? credential();
      }
    }
    commit(next);
    return next;
  }

  function updateNotebook(session, notebook, input, ttl, clientReview = false) {
    const next = { ...session, notebook: { created_at: session.notebook?.created_at || Date.now(), ...notebook } };
    if (clientReview) Object.assign(next, { mode: 'client', guest: credential() });
    if (input) {
      Object.assign(next, { name: input.name, mode: input.mode, source: input.source,
        url: input.url, port: input.port, local: !input.url });
      if (input.mode !== session.mode) {
        const guest = input.mode === 'client' ? credential() : null;
        Object.assign(next, { guest, guestExpiresAt: guest ? Date.now() + ttl : null,
          guestPreviewId: guest && next.local ? credential() : undefined,
          previewAccessId: next.local ? credential() : undefined });
      }
      if (next.local && (!session.local || session.source !== input.source || session.port !== input.port ||
          (input.source === 'file' && session.notebook?.normalized_source !== notebook.normalized_source))) {
        Object.assign(next, { previewId: credential(), previewAccessId: credential(),
          guestPreviewId: next.guest ? credential() : undefined });
      }
    }
    if (!session.notebook && next.guest && !next.guestExpiresAt) next.guestExpiresAt = Date.now() + ttl;
    if (!session.notebook && next.local && next.guest && !next.guestPreviewId) {
      next.previewAccessId = credential();
      next.guestPreviewId = credential();
    }
    commit(next);
    return next;
  }

  function attachNotebookAsset(session, noteId, asset) {
    const note = session.notes.find(item => item.id === noteId);
    if (!note) throw new ReviewError(404, 'This review item could not be found.');
    const field = asset.kind === 'crop' ? 'crop' : 'before';
    const previous = note[field];
    if (previous?.id === asset.screenshot_id) return note;
    if (previous) throw new ReviewError(409, 'This note already has that screenshot.', publicNote(note));
    const { width, height } = note.viewport || {};
    if (field === 'before' && width && height && (note.strokes.length || note.textPosition || note.textAnnotations?.length) &&
        Math.abs(asset.width * height - asset.height * width) > Math.max(asset.width * height * .03, width, height)) {
      throw new ReviewError(400, 'Crop to the same proportions as the annotated preview.');
    }
    const updated = { ...note, version: note.version + 1, [field]: {
      id: asset.screenshot_id, bytes: asset.byte_size, width: asset.width, height: asset.height, viewport: note.viewport
    } };
    commit({ ...session, notes: session.notes.map(item => item === note ? updated : item) });
    return updated;
  }

  function repin(session, noteId, data) {
    const note = session.notes.find(item => item.id === noteId);
    if (!note) throw new ReviewError(404, 'This review item could not be found.');
    if (data.version !== note.version) throw new ReviewError(409, 'This item changed. Check the latest version.', publicNote(note));
    const pin = readNotebookPin(data.pin);
    if (!pin) throw new ReviewError(400, 'Choose a point in the current preview.');
    const updated = { ...note, livePin: pin, version: note.version + 1 };
    commit({ ...session, notes: session.notes.map(item => item === note ? updated : item) });
    return updated;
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

  function add(session, role, data, { widget = false, reviewSessionId, hasCanvasSketch = false, canvasMarks } = {}) {
    const op = operation(data, role);
    const text = typeof data.text === 'string' ? data.text.trim() : '';
    if (!text || text.length > 500) throw new ReviewError(400, 'Enter a note between 1 and 500 characters.');
    const viewport = readViewport(data.viewport);
    const coordinates = { anchors: session.local, offscreen: session.local };
    const strokes = readStrokes(data.strokes, coordinates);
    const { textPosition } = data;
    const textAnnotations = readTextAnnotations(data.textAnnotations, coordinates);
    if (textPosition !== undefined && (!isPosition(textPosition) || textAnnotations !== undefined)) {
      throw new ReviewError(400, 'Place the text within the preview using coordinates from 0 to 100.');
    }
    const author = authorName(data.author, role);
    const contents = [text, viewport, strokes, data.snapshot];
    if (data.canvas_composited === true) contents.push('composited');
    if (data.author !== undefined) contents.push(author);
    if (textPosition || textAnnotations) contents.push(textPosition || textAnnotations);
    const sendToAi = role === 'owner' && data.sendToAi === true;
    if (sendToAi) contents.push(true);
    const pin = readNotebookPin(data.pin);
    if (pin) contents.push(pin);
    let anchor;
    if (widget && data.anchor !== undefined) {
      const { path, page, tag, elementId } = data.anchor || {};
      if (typeof page !== 'string' || page.length > 1024 || !/^\/(?![\/\\])/.test(page) ||
          /[?#\\]/.test(page) || !Array.isArray(path) || path.length > 32 ||
          !path.every(index => Number.isSafeInteger(index) && index >= 0 && index <= 10000) ||
          typeof tag !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(tag) ||
          typeof elementId !== 'string' || elementId.length > 120) throw new ReviewError(400, 'Invalid widget anchor.');
      const dom = readDomContext(data.anchor.dom_context);
      anchor = { path, page, tag, elementId, ...(dom ? { dom_context: dom } : {}) };
      contents.push(anchor);
    }
    const { priority } = data;
    if (priority !== undefined) {
      if (role !== 'owner') throw new ReviewError(403, 'Only the developer can set a note priority.');
      if (!['normal', 'high', 'urgent'].includes(priority)) throw new ReviewError(400, 'Choose normal, high or urgent priority.');
      contents.push({ priority });
    }
    op.hash = hash(JSON.stringify(contents));
    const existing = session.notes.find(note => note.operation?.id === op.id && note.operation.role === role);
    if (existing && replay(existing.operation, op, existing)) return { note: existing, replayed: true };
    if (session.notes.length >= maxNotes) throw new ReviewError(409, 'This review has reached its limit of 200 notes.');
    const noteId = id();
    const before = data.snapshot === undefined ? undefined :
      readSnapshot(data.snapshot, viewport, strokes.length > 0 || !!textPosition || !!textAnnotations?.length, noteId, 'before', !!session.notebook);
    if (data.canvas_composited === true && !before?.image) throw new ReviewError(400, 'Attach the before WebP to share this markup.');
    const note = { id: noteId, text, strokes, textPosition, textAnnotations, anchor, viewport, before: before?.meta, status: 'open', author, role, replies: [], version: 1,
      created: new Date().toISOString(), history: [], operation: op, pin, sessionId: reviewSessionId,
      ...(priority !== undefined ? { priority } : {}),
      ...(data.canvas_composited === true ? { canvasComposited: true } : {}),
      ...(hasCanvasSketch ? { hasCanvasSketch: true } : {}), ...(canvasMarks?.length ? { canvasMarks } : {}) };
    if (sendToAi) Object.assign(note, { aiRequestedAt: note.created, aiRequestId: op.id });
    const next = { ...session, notes: [...session.notes, note] };
    if (next.liveDraft && (role === 'guest' || next.liveDraft.role === role)) next.liveDraft = null;
    commit(next, before?.image);
    return { note, session: next };
  }

  function addReply(session, role, noteId, data) {
    if (role === 'guest' && expired(session)) throw new ReviewError(404, 'This review link is invalid or is no longer available.');
    if (role === 'guest' && session.mode === 'solo') throw new ReviewError(403, 'Client replies are unavailable in this review.');
    const note = session.notes.find(item => item.id === noteId);
    if (!note) throw new ReviewError(404, 'This note is no longer available.');
    const text = typeof data?.text === 'string' ? data.text.trim() : '';
    if (!text || text.length > 1000) throw new ReviewError(400, 'Enter a reply between 1 and 1000 characters.');
    const author = authorName(data.author, role);
    const { parentReplyId } = data;
    if (parentReplyId !== undefined && (typeof parentReplyId !== 'string' ||
        !(note.replies || []).some(reply => reply.id === parentReplyId))) {
      throw new ReviewError(400, 'The parent reply must belong to this note.');
    }
    const op = data.operationId === undefined ? undefined : operation(data, role);
    if (op) {
      op.hash = hash(JSON.stringify(parentReplyId === undefined ? [text, author] : [text, author, parentReplyId]));
      const previous = (note.replies || []).find(reply => reply.operation?.id === op.id && reply.operation.role === role);
      if (previous && replay(previous.operation, op, note)) return { note, replayed: true };
    }
    if ((note.replies || []).length >= 50) throw new ReviewError(409, 'This note has reached its limit of 50 replies.');
    const reply = { id: id(), author, role, text, createdAt: new Date().toISOString(),
      ...(parentReplyId !== undefined ? { parentReplyId } : {}), ...(op ? { operation: op } : {}) };
    const updated = { ...note, replies: [...(note.replies || []), reply] };
    const next = { ...session, notes: session.notes.map(item => item === note ? updated : item) };
    commit(next);
    return { note: updated, session: next };
  }

  function attachBefore(session, role, noteId, data) {
    const note = session.notes.find(item => item.id === noteId);
    if (!note) throw new ReviewError(404, 'This review item could not be found.');
    if (note.role !== role) throw new ReviewError(403, 'Only the note author can attach its before image.');
    const op = operation(data, role);
    op.hash = hash(JSON.stringify(data.snapshot));
    if (replay(note.beforeOperation, op, note)) return { note, replayed: true };
    if (note.before || note.status !== 'open' || note.version !== data.version) {
      throw new ReviewError(409, 'This note changed. Open the latest copy before trying again.', publicNote(note));
    }
    const before = readSnapshot(data.snapshot, note.viewport, true, noteId, 'before', !!session.notebook);
    if (!before?.image) throw new ReviewError(400, 'Attach the before WebP to this note.');
    const updated = { ...note, before: before.meta, canvasComposited: true, beforeOperation: op, version: note.version + 1 };
    const next = { ...session, notes: session.notes.map(item => item === note ? updated : item) };
    commit(next, before.image);
    return { note: updated, session: next };
  }

  function transition(session, role, noteId, data, { agent = false, autoClaim, claimPrincipal } = {}) {
    const current = session.notes.find(note => note.id === noteId);
    if (!current) throw new ReviewError(404, 'This review item could not be found.');
    const { status, version } = data;
    const requiredRole = status === 'fixed' || session.mode === 'solo' ? 'owner' : 'guest';
    if (status !== 'fixed' && data.snapshot !== undefined) {
      throw new ReviewError(400, 'Attach an after snapshot only when marking the note fixed.');
    }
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
    if (agent) {
      contents.push(summary);
      if (data.agentId !== undefined) {
        if (!validAgentId(data.agentId)) throw new ReviewError(400, 'Provide a valid agent ID.');
        contents.push(data.agentId);
      }
    }
    let verification;
    if (data.verification !== undefined) {
      const value = data.verification;
      if (!agent || status !== 'fixed' || !value || typeof value !== 'object' || Array.isArray(value) ||
          !['passed', 'failed', 'not_run'].includes(value.outcome) || typeof value.summary !== 'string' ||
          value.summary.trim().length > 500 || Object.keys(value).some(key => key !== 'outcome' && key !== 'summary')) {
        throw new ReviewError(400, 'Provide an agent fix verification outcome and a summary of up to 500 characters.');
      }
      verification = { outcome: value.outcome, summary: value.summary.trim() };
      contents.push(verification);
    }
    op.hash = hash(JSON.stringify(contents));
    if (current.history.some(event => replay(event.operation, op, current))) return { note: current, replayed: true };
    if (version !== current.version) {
      throw new ReviewError(409, 'This item changed in another review. Check the latest version and try again.', publicNote(current));
    }
    const canAutoClaim = !!autoClaim && status === 'fixed' && current.status === 'open';
    const claim = agent ? activeAiClaim(current) : undefined;
    if (agent) {
      if (claim && (claim.claimedBy !== data.agentId ||
          (current.aiClaimPrincipal !== undefined && current.aiClaimPrincipal !== claimPrincipal))) {
        throw new ReviewError(409, 'This note is already claimed by another agent.');
      }
      if (!claim && data.agentId !== undefined && !canAutoClaim) throw new ReviewError(409, 'This note has no active lease. Claim it again before submitting a fix.');
    }
    const requiredState = status === 'fixed' ? 'open' : 'fixed';
    const addingEvidence = status === 'fixed' && current.status === 'fixed' && !current.after && data.snapshot !== undefined;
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
    const needsImage = status === 'fixed' && (!agent || data.snapshot !== undefined);
    const after = needsImage ? readSnapshot(data.snapshot,
      agent && data.viewport === undefined ? undefined : readViewport(data.viewport), false, noteId, 'after', !!session.notebook) : undefined;
    if (after && !after.image && session.notebook) {
      const staged = storage.readAsset(after.meta.id, noteId);
      if (!staged || staged.kind !== 'session_snapshot' || staged.width !== after.meta.width || staged.height !== after.meta.height) {
        throw new ReviewError(400, 'Upload the after snapshot before marking the note fixed.');
      }
      after.meta.bytes = staged.byte_size;
    }
    const now = Date.now();
    const event = { by: role, from: current.status, to: status, at: new Date(now).toISOString(), operation: op };
    if (after) event.snapshot = after.meta;
    if (agent) { event.summary = summary; event.agent = true; }
    if (verification) event.verification = verification;
    if (claim) event.claim = claim;
    // Consume the implicit lease in the same write as the fix. Only its
    // audit record survives; a failed or replayed resolve never leaves a lease.
    if (agent && !claim && canAutoClaim) {
      event.claim = { ...newAiClaim(data.agentId ?? autoClaim, now), implicit: true };
    }
    if (addingEvidence) event.evidence = true;
    if (status === 'approved') {
      event.snapshotId = current.after.id;
      if (role === 'guest') event.reviewerName = reviewerName;
    }
    if (status === 'open') {
      event.feedback = feedback;
      event.snapshotId = current.after?.id;
    }
    const note = { ...current, aiClaim: undefined, aiClaimPrincipal: undefined, status, version: version + 1, after: status === 'fixed' ? after?.meta : current.after,
      history: [...current.history, event] };
    const next = { ...session, notes: session.notes.map(item => item === current ? note : item) };
    commit(next, after?.image);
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

  function updateAiClaim(session, noteId, action, data, { allowUnqueued = false, claimPrincipal } = {}) {
    const { agentId, ttlSeconds = defaultLeaseSeconds, force = false } = data ?? {};
    if (!validAgentId(agentId)) throw new ReviewError(400, 'Provide a valid agent ID.');
    if (action === 'claim' && (!Number.isInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > maxLeaseSeconds)) {
      throw new ReviewError(400, 'Provide a lease duration between 1 and 3600 seconds.');
    }
    if (action === 'release' && typeof force !== 'boolean') throw new ReviewError(400, 'Force must be a boolean.');
    const note = session.notes.find(item => item.id === noteId);
    if (!note) throw new ReviewError(404, 'This review item could not be found.');
    const now = Date.now();
    const active = activeAiClaim(note, now);
    const ownsLease = active?.claimedBy === agentId &&
      (note.aiClaimPrincipal === undefined || note.aiClaimPrincipal === claimPrincipal);
    let claim;
    if (action === 'claim') {
      if (note.status !== 'open') throw new ReviewError(409, 'Only open notes can be claimed.');
      if (!allowUnqueued && !note.aiRequestedAt) throw new ReviewError(409, 'This open note is not queued for AI.');
      if (ownsLease) return { noteId, ...active };
      if (active) throw new ReviewError(409, 'This note is already claimed by another agent.');
      claim = newAiClaim(agentId, now, ttlSeconds);
    } else {
      if (!active) return { noteId, released: false };
      if (!force && !ownsLease) throw new ReviewError(409, 'This lease belongs to another agent.');
    }
    const updated = { ...note, aiClaim: claim, aiClaimPrincipal: claim ? claimPrincipal : undefined };
    commit({ ...session, notes: session.notes.map(item => item === note ? updated : item) });
    return claim ? { noteId, ...claim } : { noteId, released: true };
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

  function deleteNote(session, noteId, version, role = 'owner') {
    const note = session.notes.find(item => item.id === noteId);
    if (!note) return;
    if (role !== 'owner' && (role !== 'guest' || note.role !== 'guest')) throw new ReviewError(403, 'Clients can only delete client notes.');
    if (note.version !== version) throw new ReviewError(409, 'This note changed. Review the latest version before deleting it.');
    const next = { ...session, notes: session.notes.filter(item => item !== note) };
    commit(next, undefined, noteId);
    return next;
  }

  function snapshotBytes(session, snapshotId) {
    const note = session.notes.find(item =>
      item.before?.id === snapshotId || item.after?.id === snapshotId || item.crop?.id === snapshotId ||
      item.history.some(event => event.snapshot?.id === snapshotId));
    return note && storage.readImage(snapshotId, note.id);
  }

  function expired(session) { return session.guestExpiresAt && Date.now() >= session.guestExpiresAt; }
  return { current: () => Object.values(sessions)[0], find: key => {
    const session = byKey.get(key);
    return session && (key === session.owner || !expired(session)) ? session : undefined;
  }, findPreview: id => byPreview.get(id), findPreviewAccess: id => {
    const session = byPreviewAccess.get(id);
    return session && (id !== session.guestPreviewId || !expired(session)) ? session : undefined;
  },
    create, add, addReply, attachBefore, transition, requestAi, updateAiClaim, acceptAi, deleteNote, snapshotBytes, recordPacket, setClientAccess,
    notebookAccess, updateNotebook, attachNotebookAsset, repin };
}

function readNotebookPin(value) {
  if (value === undefined) return;
  const { point, route, viewport, visual_patch: patch, dom, scroll } = value || {};
  const short = (text, n) => typeof text === 'string' && text.length <= n;
  if (!isPosition(point) || !short(route, 1024) || !/^\/(?![\/\\])[^\s\\]*$/.test(route)) {
    throw new ReviewError(400, 'Invalid preview pin.');
  }
  let visual_patch;
  if (patch) {
    if (patch.patchSize !== 24 || !/^[a-f0-9]{16}$/.test(patch.dhash) || !/^[A-Za-z0-9+/]{768}$/.test(patch.lumaB64) ||
        ![patch.mean, patch.std].every(n => Number.isFinite(n) && n >= 0 && n <= 255)) {
      throw new ReviewError(400, 'Invalid visual patch.');
    }
    const { dhash, mean, std, lumaB64 } = patch;
    visual_patch = { patchSize: 24, searchRadiusCssPx: 160, dhash, mean, std, lumaB64 };
  }
  const dpr = Number.isFinite(viewport?.dpr) && viewport.dpr > 0 && viewport.dpr <= 10 ? viewport.dpr : 1;
  let element;
  if (value.element !== undefined) {
    const { selector, role, name, tag } = value.element || {};
    if (!short(selector, 2048) || !selector.trim() || !short(role, 100) || !short(name, 1000) || !short(tag, 64)) {
      throw new ReviewError(400, 'Invalid captured element.');
    }
    element = { selector, role, name, tag };
  }
  const position = readScroll(scroll);
  const witness = readWitness(dom, false);
  let marks;
  if (value.marks !== undefined) {
    if (!Array.isArray(value.marks) || value.marks.length > 100) throw new ReviewError(400, 'Invalid mark bounds.');
    marks = value.marks.map(mark => {
      const { id, type, from, to, point, start, end } = mark || {};
      const line = type === 'arrow' || type === 'line';
      if (!short(id, 80) || !/^[\w-]+$/.test(id) || !['geo', 'arrow', 'line', 'text', 'draw', 'highlight'].includes(type) ||
          !isPosition(from) || !isPosition(to) || !isPosition(point) || from[0] > to[0] || from[1] > to[1] ||
          (line && (!isPosition(start) || !isPosition(end)))) throw new ReviewError(400, 'Invalid mark bounds.');
      return { id, type, from, to, point, ...(line ? { start, end } : {}) };
    });
  }
  return { point, route, ...(element ? { element } : {}), viewport: { ...readViewport(viewport), dpr },
    dom: witness ? { ...witness, available: !!witness.dom_context } : { available: false },
    ...(marks?.length ? { marks } : {}),
    ...(visual_patch ? { visual_patch } : {}), ...(position ? { scroll: position } : {}) };
}

module.exports = { activeAiClaim, defaultLeaseSeconds, maxLeaseSeconds, agentIdPattern, createStore, schema, snapshotSchema, snapshotInsert, ReviewError, publicNote, readLiveDraft, packetVersion, webpSize };
