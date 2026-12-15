'use strict';
/**
 * Démarrage du serveur :
 *  - crée le compte super-administrateur à partir des variables SUPERADMIN_LOGIN / SUPERADMIN_PASSWORD
 *    (uniquement s'il n'existe pas : changer la variable ne modifie pas un compte existant,
 *    sauf avec SUPERADMIN_RESET=1, prévu pour récupérer l'accès) ;
 *  - en mode démonstration (DEMO_MODE=1), crée l'école de démonstration si la base est vide.
 */
const { q } = require('../db');
const auth = require('./auth');

const isDemo = () => process.env.DEMO_MODE === '1';

function ensureSuperadmin(log = console) {
  const login = String(process.env.SUPERADMIN_LOGIN || '').trim().toLowerCase();
  const pw = String(process.env.SUPERADMIN_PASSWORD || '');
  if (!login || !pw) {
    if (!q.get("SELECT 1 FROM users WHERE role = 'superadmin'")) log.warn('Aucun super-administrateur : définissez SUPERADMIN_LOGIN et SUPERADMIN_PASSWORD.');
    return null;
  }
  if (pw.length < 12) { log.warn('SUPERADMIN_PASSWORD trop court (12 caractères minimum) : compte non créé.'); return null; }
  const u = q.get('SELECT * FROM users WHERE login = ?', login);
  if (!u) {
    const id = q.insert("INSERT INTO users (school_id, name, login, password_hash, role) VALUES (NULL, 'Équipe Kelasi', ?, ?, 'superadmin')", login, auth.hashPassword(pw));
    log.log(`Super-administrateur créé : ${login}`);
    return id;
  }
  if (u.role !== 'superadmin') { log.warn(`SUPERADMIN_LOGIN (${login}) appartient déjà à un compte d'école : ignoré.`); return null; }
  if (process.env.SUPERADMIN_RESET === '1') {
    q.run('UPDATE users SET password_hash = ?, totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL, active = 1 WHERE id = ?', auth.hashPassword(pw), u.id);
    q.run('DELETE FROM sessions WHERE user_id = ? OR mfa_user_id = ?', u.id, u.id);
    log.warn('SUPERADMIN_RESET=1 : mot de passe du super-admin réinitialisé et double authentification désactivée. Retirez cette variable maintenant.');
  }
  return u.id;
}

async function seedDemoIfEmpty(log = console) {
  if (q.get('SELECT 1 FROM schools LIMIT 1')) return false;
  const r = await require('./demo').seedDemo();
  log.log(`Démonstration créée : ${r.counts.s} élèves, ${r.counts.p} paiements.`);
  return true;
}

async function bootstrap(log = console) {
  ensureSuperadmin(log);
  if (isDemo()) await seedDemoIfEmpty(log);
}

module.exports = { bootstrap, ensureSuperadmin, seedDemoIfEmpty, isDemo };
