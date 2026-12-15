'use strict';
/**
 * Limitation des tentatives (connexion, code parent, mot de passe oublié), enregistrée en base :
 * elle résiste aux redémarrages et compte aussi par compte / par numéro, pas seulement par adresse IP.
 */
const { q } = require('../db');

/** Minutes restantes de blocage (0 si libre). */
function lockedFor(key) {
  const r = q.get('SELECT locked_until FROM throttle WHERE key = ?', key);
  if (!r || !r.locked_until || r.locked_until <= Date.now()) return 0;
  return Math.ceil((r.locked_until - Date.now()) / 60000);
}

/** Enregistre un échec ; renvoie true si la clé vient d'être bloquée. */
function fail(key, { max, windowMin = 15, lockMin = 15 }) {
  const now = Date.now();
  const r = q.get('SELECT * FROM throttle WHERE key = ?', key);
  if (!r || now - r.first_at > windowMin * 60000) {
    q.run('INSERT INTO throttle (key, count, first_at, locked_until) VALUES (?, 1, ?, NULL) ON CONFLICT (key) DO UPDATE SET count = 1, first_at = excluded.first_at, locked_until = NULL', key, now);
    return max <= 1 && lock(key, lockMin);
  }
  const count = r.count + 1;
  q.run('UPDATE throttle SET count = ? WHERE key = ?', count, key);
  if (count >= max) return lock(key, lockMin);
  return false;
}

function lock(key, lockMin) {
  q.run('UPDATE throttle SET locked_until = ? WHERE key = ?', Date.now() + lockMin * 60000, key);
  return true;
}

function reset(key) {
  q.run('DELETE FROM throttle WHERE key = ?', key);
}

module.exports = { lockedFor, fail, reset };
