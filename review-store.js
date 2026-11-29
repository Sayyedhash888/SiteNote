const fs = require('node:fs');
const { createStore, schema } = require('./review-model');

function openStore(file) {
  const { DatabaseSync } = require('node:sqlite');
  fs.closeSync(fs.openSync(file + '.sqlite', 'a', 0o600));
  const database = new DatabaseSync(file + '.sqlite');
  database.exec('PRAGMA synchronous = FULL;' + schema);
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
    write: (owner, payload) => write.run(owner, payload)
  });
}

module.exports = { ...require('./review-model'), openStore };
