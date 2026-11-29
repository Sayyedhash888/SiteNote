const fs = require('node:fs');
const { createStore, schema, snapshotSchema, snapshotInsert } = require('./review-model');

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
  return createStore({
    sessions: () => database.prepare('SELECT owner, payload FROM sessions').all(),
    readImage: (id, noteId) => database.prepare('SELECT data FROM review_snapshots WHERE id = ? AND note_id = ?').get(id, noteId)?.data,
    write(owner, payload, image, deletedNoteId) {
      if (!image && !deletedNoteId) return write.run(owner, payload);
      database.exec('BEGIN IMMEDIATE');
      try {
        if (image) database.prepare(snapshotInsert.replace('snapshots', 'review_snapshots')).run(
          image.id, image.noteId, image.kind, 'image/webp', image.width, image.height, image.bytes);
        if (deletedNoteId) database.prepare('DELETE FROM review_snapshots WHERE note_id = ?').run(deletedNoteId);
        write.run(owner, payload);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    }
  });
}

module.exports = { ...require('./review-model'), openStore };
