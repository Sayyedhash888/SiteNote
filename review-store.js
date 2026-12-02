const fs = require('node:fs');
const { createStore, schema, snapshotSchema, snapshotInsert } = require('./review-model');
const { createCanvasStore } = require('./src/canvas-store.mjs');

function openStore(file) {
  const { DatabaseSync } = require('node:sqlite');
  fs.closeSync(fs.openSync(file + '.sqlite', 'a', 0o600));
  const database = new DatabaseSync(file + '.sqlite');
  database.exec('PRAGMA synchronous = FULL;' + schema + snapshotSchema.replace('snapshots', 'review_snapshots'));
  const write = database.prepare('INSERT INTO sessions (owner, payload) VALUES (?, ?) ON CONFLICT(owner) DO UPDATE SET payload = excluded.payload');
  if (!database.prepare('SELECT done FROM migration').get()) {
    database.exec('BEGIN IMMEDIATE');
    try {
      if (!database.prepare('SELECT done FROM migration').get()) {
        const legacy = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
        for (const session of Object.values(legacy)) write.run(session.owner, JSON.stringify(session));
        database.exec('INSERT INTO migration VALUES (1)');
      }
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    }
  }
  let afterCommit;
  function transactionSync(work) {
    if (afterCommit) return work();
    database.exec('BEGIN IMMEDIATE');
    const callbacks = afterCommit = [];
    let result;
    try {
      result = work();
      database.exec('COMMIT');
    } catch (error) {
      database.exec('ROLLBACK');
      throw error;
    } finally { afterCommit = undefined; }
    for (const publish of callbacks) publish();
    return result;
  }
  const sql = {
    exec(query, ...params) {
      if (/^\s*CREATE\b/i.test(query)) return database.exec(query);
      const statement = database.prepare(query);
      if (/^\s*SELECT\b/i.test(query)) return { toArray: () => statement.all(...params), one: () => statement.get(...params) };
      return statement.run(...params);
    }
  };
  const canvas = createCanvasStore({ sql, transactionSync });
  const store = createStore({
    sessions: () => database.prepare('SELECT owner, payload FROM sessions').all(),
    readImage: (id, noteId) => database.prepare('SELECT data FROM review_snapshots WHERE id = ? AND note_id = ?').get(id, noteId)?.data,
    write(owner, payload, image, deletedNoteId) {
      if (!image && !deletedNoteId) return write.run(owner, payload);
      transactionSync(() => {
        if (image) database.prepare(snapshotInsert.replace('snapshots', 'review_snapshots')).run(
          image.id, image.noteId, image.kind, 'image/webp', image.width, image.height, image.bytes);
        if (deletedNoteId) database.prepare('DELETE FROM review_snapshots WHERE note_id = ?').run(deletedNoteId);
        write.run(owner, payload);
      });
    },
    afterCommit(publish) { if (afterCommit) afterCommit.push(publish); else publish(); }
  });
  return { ...store, canvas, transactionSync };
}

module.exports = { ...require('./review-model'), openStore };
