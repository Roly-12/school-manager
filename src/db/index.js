'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'kelasi.db');

let db;

function open(file = DB_PATH) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  return db;
}

function get() {
  if (!db) open();
  return db;
}

const q = {
  all: (sql, ...p) => get().prepare(sql).all(...p),
  get: (sql, ...p) => get().prepare(sql).get(...p),
  run: (sql, ...p) => get().prepare(sql).run(...p),
  insert: (sql, ...p) => Number(get().prepare(sql).run(...p).lastInsertRowid),
  /** Exécute fn dans une transaction ; annule tout en cas d'erreur. */
  tx(fn) {
    const d = get();
    d.exec('BEGIN IMMEDIATE');
    try {
      const r = fn();
      d.exec('COMMIT');
      return r;
    } catch (e) {
      d.exec('ROLLBACK');
      throw e;
    }
  },
};

function audit(schoolId, userId, action, details) {
  q.run('INSERT INTO audit_log (school_id, user_id, action, details) VALUES (?,?,?,?)',
    schoolId ?? null, userId ?? null, action, details == null ? null : (typeof details === 'string' ? details : JSON.stringify(details)));
}

module.exports = { open, get, q, audit, DB_PATH };
