'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', '..', 'data', 'kelasi.db');

let db;
let dbPath = DB_PATH;

function open(file = DB_PATH) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  dbPath = file;
  db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  db.exec(fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8'));
  return db;
}

/** Ajoute aux bases existantes les colonnes apparues depuis leur création. */
function migrate(d) {
  const has = (t) => d.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(t);
  const add = (table, col, def) => {
    if (!has(table)) return;
    const cols = d.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
    if (!cols.includes(col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  add('users', 'phone', 'TEXT');
  add('users', 'totp_secret', 'TEXT');
  add('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');
  add('users', 'totp_last_step', 'INTEGER');
  add('users', 'recovery_codes', 'TEXT');
  if (has('sessions')) {
    const cols = d.prepare('PRAGMA table_info(sessions)').all().map((c) => c.name);
    // Anciennes sessions (jeton en clair) : on les supprime, les utilisateurs se reconnectent.
    if (!cols.includes('mfa_user_id')) { d.exec('DELETE FROM sessions'); add('sessions', 'mfa_user_id', 'INTEGER'); }
  }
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

module.exports = { open, get, q, audit, DB_PATH, currentPath: () => dbPath };
