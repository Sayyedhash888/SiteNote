import { createHash } from 'node:crypto';
import { publicNote, ReviewError } from '../review-model.js';
import { detachBindings, markGeometry, normalizeStyle, routePath, shapeId, shapeKinds, shapeTypes, validRoute } from '../public/canvas-engine.mjs';

const fail = (status, message) => { throw new ReviewError(status, message); };
const finite = (v, min, max) => Number.isFinite(v) && v >= min && v <= max;
const pair = (point, min, max) => Array.isArray(point) && point.length === 2 && point.every(value => finite(value, min, max));
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const storedId = (scope, id) => scope ? scope + ':' + id : id;
const range = scope => scope ? [scope + ':', scope + ';'] : ['', '\uffff'];

function binding(value) {
  if (value == null) return;
  if (!shapeId.test(value.id || '') || !['shape', 'pin'].includes(value.kind) || !finite(value.x, 0, 1) || !finite(value.y, 0, 1)) {
    fail(400, 'Invalid arrow binding.');
  }
  const { id, kind, x, y } = value;
  return { id, kind, x, y };
}

function normalize(shape, route) {
  const { id, type, geo_kind, x, y, w, h, rotation, seed, z_index, group_id, props, anchor } = shape || {};
  if (!shapeId.test(id || '') || !shapeTypes.includes(type) || (type === 'geo' && !shapeKinds.includes(geo_kind)) ||
      ![x, y].every(n => finite(n, -1000, 1000)) || ![w, h].every(n => finite(n, 0, 1000)) ||
      (['geo', 'arrow', 'line', 'text'].includes(type) && (!w || !h)) ||
      !finite(rotation, -Math.PI * 8, Math.PI * 8) || !Number.isSafeInteger(seed) ||
      !finite(z_index, -1e9, 1e9) || (group_id != null && !shapeId.test(group_id)) || !props ||
      ![anchor?.width, anchor?.height].every(n => Number.isInteger(n) && finite(n, 1, 10000)) ||
      ![anchor?.scrollX, anchor?.scrollY].every(n => finite(n, -1e5, 1e5))) {
    fail(400, 'Invalid drawing geometry.');
  }
  const style = normalizeStyle(props.style || {});
  const shapeProps = { style };
  if (['highlight', 'draw'].includes(type)) {
    if (!Array.isArray(props.points) || !props.points.length || props.points.length > 256 ||
        !props.points.every(point => Array.isArray(point) && point.length === 3 &&
          pair(point.slice(0, 2), 0, 1) && finite(point[2], 0, 1))) fail(400, 'Invalid ink points.');
    shapeProps.points = props.points;
  }
  if (['line', 'arrow'].includes(type)) {
    for (const name of ['start', 'end', 'bend']) {
      if (props[name] !== undefined && !pair(props[name], -100000, 100000)) fail(400, 'Invalid arrow position.');
      if (props[name]) shapeProps[name] = props[name];
    }
    shapeProps.startBinding = binding(props.startBinding);
    shapeProps.endBinding = binding(props.endBinding);
  }
  if (typeof props.text === 'string' && props.text.trim()) shapeProps.text = props.text.trim().slice(0, 500);
  if (type === 'text' && !shapeProps.text) fail(400, 'Enter text before saving a label.');
  return { id, route_path: route, type, geo_kind: type === 'geo' ? geo_kind : null, x, y, w, h, rotation, seed, z_index,
    group_id: group_id ?? null, props: shapeProps, anchor: { width: anchor.width, height: anchor.height,
      scrollX: anchor.scrollX, scrollY: anchor.scrollY, dpr: finite(anchor.dpr, .1, 10) ? anchor.dpr : 1,
      ...(anchor.pageScroll === true ? { pageScroll: true } : {}) } };
}

export function createCanvasStore(storage) {
  const { sql } = storage;
  sql.exec(`
    CREATE TABLE IF NOT EXISTS canvas_shapes (
      shape_id TEXT PRIMARY KEY, route_path TEXT NOT NULL, shape_type TEXT NOT NULL, geo_kind TEXT,
      group_id TEXT, z_index REAL NOT NULL, x REAL NOT NULL, y REAL NOT NULL, w REAL NOT NULL, h REAL NOT NULL,
      rotation REAL NOT NULL, seed INTEGER NOT NULL, props_json TEXT NOT NULL, anchor_json TEXT NOT NULL,
      author_role TEXT NOT NULL CHECK (author_role IN ('dev', 'client', 'mcp')), author_id TEXT,
      version INTEGER NOT NULL, deleted_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_shapes_route ON canvas_shapes(route_path, deleted_at, z_index);
    CREATE TABLE IF NOT EXISTS canvas_commits (commit_id TEXT PRIMARY KEY, actor TEXT NOT NULL, payload_hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS canvas_note_sketches (commit_id TEXT PRIMARY KEY, shapes TEXT NOT NULL);
  `);
  const decode = (row, scope) => {
    const { shape_id: id, shape_type: type, props_json, anchor_json, ...fields } = row;
    const { review_version = fields.version, ...props } = JSON.parse(props_json);
    return { ...fields, id: scope ? id.slice(scope.length + 1) : id, type, props, review_version, anchor: JSON.parse(anchor_json) };
  };
  function list(route, scope = '') {
    const where = 'SELECT * FROM canvas_shapes WHERE shape_id >= ? AND shape_id < ? AND deleted_at IS NULL';
    const order = ' ORDER BY z_index, shape_id';
    return (route ? sql.exec(where + ' AND route_path = ?' + order, ...range(scope), route) :
      sql.exec(where + order, ...range(scope))).toArray().map(row => decode(row, scope));
  }
  function write(shape, scope) {
    sql.exec(`INSERT INTO canvas_shapes VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(shape_id) DO UPDATE SET geo_kind=excluded.geo_kind, group_id=excluded.group_id,
      z_index=excluded.z_index, x=excluded.x, y=excluded.y, w=excluded.w, h=excluded.h, rotation=excluded.rotation,
      props_json=excluded.props_json, anchor_json=excluded.anchor_json, version=excluded.version,
      deleted_at=excluded.deleted_at, updated_at=excluded.updated_at`,
    storedId(scope, shape.id), shape.route_path, shape.type, shape.geo_kind, shape.group_id, shape.z_index, shape.x, shape.y, shape.w, shape.h,
    // A binding repair changes the optimistic concurrency version, not the note's drawing revision.
    shape.rotation, shape.seed, JSON.stringify({ ...shape.props, review_version: shape.review_version ?? shape.version }),
    JSON.stringify(shape.anchor), shape.author_role, shape.author_id,
    shape.version, shape.deleted_at, shape.created_at, shape.updated_at);
  }
  function pinLocation(notes, route) {
    return id => {
      const note = notes.find(item => item.id === id);
      const pin = note?.livePin || note?.pin;
      if (pin && routePath(pin.route) === route) {
        const { viewport: { width, height }, scroll } = pin;
        return [pin.point[0] + (scroll?.x || 0) * 100 / width, pin.point[1] + (scroll?.y || 0) * 100 / height];
      }
    };
  }
  function detach(removed, before, after, pinPoint, now, scope) {
    for (const shape of after.values()) {
      const updated = detachBindings(shape, removed, before, pinPoint);
      if (updated !== shape) write({ ...updated, review_version: updated.review_version ?? updated.version,
        version: updated.version + 1, updated_at: now }, scope);
    }
  }
  function commit(body, session, role, sessionId, save, scope = '') {
    const { commit_id: commitId, canvas_ops: ops, route_path: rawPath } = body;
    if (!shapeId.test(commitId || '') || commitId !== body.operationId ||
        !validRoute(rawPath) || !Array.isArray(ops) || ops.length > 100) fail(400, 'Invalid canvas commit.');
    const route = routePath(rawPath);
    const actor = hash(session[role]);
    const signature = hash(body);
    return storage.transactionSync(() => {
      const receiptId = storedId(scope, commitId);
      const replay = sql.exec('SELECT actor, payload_hash FROM canvas_commits WHERE commit_id = ?', receiptId).toArray()[0];
      if (replay) {
        if (replay.actor !== actor || replay.payload_hash !== signature) fail(409, 'This drawing commit ID was already used.');
        if (!session.notes.some(note => note.operation?.id === commitId && note.operation.role === role)) {
          fail(409, 'This drawing was already shared and its note was deleted.');
        }
        return save();
      }
      const now = Date.now();
      const before = new Map(list(route, scope).map(shape => [shape.id, shape]));
      const after = new Map(before);
      const removed = new Set();
      const touched = new Set();
      for (const op of ops) {
        const id = op?.id;
        if (!shapeId.test(id || '') || touched.has(id) || !['shape:upsert', 'shape:patch', 'shape:delete'].includes(op.type)) {
          fail(400, 'Invalid canvas change.');
        }
        touched.add(id);
        const row = sql.exec('SELECT * FROM canvas_shapes WHERE shape_id = ?', storedId(scope, id)).toArray()[0];
        const previous = row && decode(row, scope);
        if ((previous?.version ?? 0) !== op.version || (previous && previous.route_path !== route)) {
          fail(409, 'A drawing changed in another tab. Restore or discard this draft before retrying.');
        }
        if (op.type === 'shape:delete') {
          if (!previous || previous.deleted_at) fail(409, 'This drawing was already erased.');
          write({ ...previous, version: previous.version + 1, deleted_at: now, updated_at: now }, scope);
          after.delete(id);
          removed.add(id);
        } else {
          const normalized = normalize(op.shape, route);
          if (normalized.id !== id || (previous && (normalized.type !== previous.type || normalized.seed !== previous.seed))) {
            fail(400, 'Drawing identity cannot change.');
          }
          const shape = { ...normalized, version: (previous?.version || 0) + 1, created_at: previous?.created_at ?? now,
            updated_at: now, deleted_at: null, author_role: previous?.author_role ?? (role === 'guest' ? 'client' : 'dev'),
            author_id: previous?.author_id ?? sessionId ?? null };
          after.set(id, shape);
          write(shape, scope);
        }
      }
      const count = sql.exec(`SELECT count(*) AS total, count(*) FILTER (WHERE deleted_at IS NULL) AS active
        FROM canvas_shapes WHERE shape_id >= ? AND shape_id < ?`, ...range(scope)).one();
      if (count.total > 3000 || count.active > 400) fail(409, 'This notebook has reached its drawing limit.');
      const pins = pinLocation(session.notes, route);
      for (const id of touched) {
        const shape = after.get(id);
        if (!shape) continue;
        for (const target of [shape.props.startBinding, shape.props.endBinding]) {
          if (target && !removed.has(target.id) &&
              (target.kind === 'shape' ? !after.has(target.id) || target.id === id : !pins(target.id))) {
            fail(400, 'An arrow target is unavailable on this page.');
          }
        }
      }
      detach(removed, before, after, pins, now, scope);
      sql.exec('INSERT INTO canvas_commits VALUES (?, ?, ?)', receiptId, actor, signature);
      const marks = [...touched].map(id => after.get(id)).filter(Boolean);
      const sketch = body.snapshot === undefined ? marks : [];
      if (sketch.length) sql.exec('INSERT INTO canvas_note_sketches VALUES (?, ?)', receiptId, JSON.stringify(sketch));
      // Keep a stable reference even when the uploaded image serves as this note's evidence.
      // The existing note writer commits under the same synchronous SQLite transaction.
      const result = save(sketch.length > 0, marks.map(({ id, version }) => ({ id, version })));
      if (result.replayed) fail(409, 'This note request ID was already used.');
      return result;
    });
  }
  function noteSketch(note, scope = '') {
    if (!note?.hasCanvasSketch || !note.operation?.id) return;
    const row = sql.exec('SELECT shapes FROM canvas_note_sketches WHERE commit_id = ?', storedId(scope, note.operation.id)).toArray()[0];
    return row && JSON.parse(row.shapes);
  }
  function reviewNote(note, scope = '') {
    const result = publicNote(note);
    // Older notes with a stored sketch still carry exact shape IDs and versions.
    // Screenshot-only history has no reliable link; never guess by text or placement.
    if (!result.canvasMarks && note.hasCanvasSketch) {
      const shapes = noteSketch(note, scope);
      if (shapes?.length) result.canvasMarks = shapes.map(({ id, version }) => ({ id, version }));
    }
    return result;
  }
  function removeNote(note, notes, scope = '') {
    if (note?.hasCanvasSketch) sql.exec('DELETE FROM canvas_note_sketches WHERE commit_id = ?', storedId(scope, note.operation.id));
    const pin = note?.livePin || note?.pin;
    if (!pin) return;
    const route = routePath(pin.route);
    const shapes = new Map(list(route, scope).map(shape => [shape.id, shape]));
    detach(new Set([note.id]), shapes, shapes, pinLocation(notes, route), Date.now(), scope);
  }
  // Only recover a historical box from its exact revision. A later edit or
  // a moved arrow binding is not evidence of what the reviewer saw.
  function withMarkBounds(note, scope = '') {
    const pin = note.pin;
    if (!pin || pin.marks?.length || !note.canvasMarks?.length) return note;
    const view = { ...pin.viewport, scrollX: pin.scroll?.x || 0, scrollY: pin.scroll?.y || 0 };
    const shapes = new Map(list(routePath(pin.route), scope).map(shape => [shape.id, shape]));
    const marks = note.canvasMarks.map(({ id, version }) => {
      const shape = shapes.get(id);
      if (!shape || shape.version !== version || shape.props.startBinding || shape.props.endBinding) return;
      if (!pin.scroll && (shape.anchor.scrollX || shape.anchor.scrollY)) return;
      return markGeometry(shape, view, shapes);
    }).filter(Boolean);
    return marks.length ? { ...note, pin: { ...pin, marks, bounds_source: 'matching_revision' } } : note;
  }
  return { list, commit, noteSketch, reviewNote, removeNote, withMarkBounds };
}
