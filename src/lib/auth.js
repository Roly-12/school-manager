'use strict';
const crypto = require('node:crypto');
const { q } = require('../db');
const plans = require('./plans');
const { today } = require('./format');

const COOKIE = 'kelasi_sid';
const SESSION_DAYS = 7;

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const h = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `scrypt$${salt}$${h}`;
}

function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [, salt, h] = stored.split('$');
  if (!salt || !h) return false;
  const a = Buffer.from(h, 'hex');
  const b = crypto.scryptSync(String(pw), salt, 64);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function randomCode(len = 8, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789') {
  const bytes = crypto.randomBytes(len);
  let s = '';
  for (let i = 0; i < len; i++) s += alphabet[bytes[i] % alphabet.length];
  return s;
}

function randomPin() {
  return String(crypto.randomInt(0, 1000000)).padStart(6, '0');
}

/** Codes de secours (2FA) : 8 codes à usage unique, seule leur empreinte est stockée. */
const normRecovery = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function generateRecoveryCodes(userId) {
  const codes = Array.from({ length: 8 }, () => randomCode(10));
  q.run('UPDATE users SET recovery_codes = ? WHERE id = ?', JSON.stringify(codes.map(hashToken)), userId);
  return codes.map((c) => `${c.slice(0, 5)}-${c.slice(5)}`);
}

function useRecoveryCode(user, code) {
  const c = normRecovery(code);
  if (c.length !== 10 || !user.recovery_codes) return false;
  const list = JSON.parse(user.recovery_codes);
  const i = list.indexOf(hashToken(c));
  if (i < 0) return false;
  list.splice(i, 1);
  q.run('UPDATE users SET recovery_codes = ? WHERE id = ?', JSON.stringify(list), user.id);
  return true;
}

function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

/** Seule l'empreinte du jeton est stockée : une copie volée de la base ne permet pas d'usurper une session. */
function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/**
 * Ouvre une nouvelle session (l'ancienne éventuelle est supprimée : pas de fixation de session).
 * mfaUserId : mot de passe validé, en attente du code de double authentification (session limitée, 10 min).
 */
function createSession(res, { userId = null, guardianId = null, mfaUserId = null }, req = null) {
  if (req?.sessionId) q.run('DELETE FROM sessions WHERE id = ?', req.sessionId);
  const token = crypto.randomBytes(32).toString('hex');
  const csrf = crypto.randomBytes(16).toString('hex');
  const ttl = mfaUserId ? 600000 : SESSION_DAYS * 86400000;
  const exp = new Date(Date.now() + ttl).toISOString();
  q.run('INSERT INTO sessions (id, user_id, guardian_id, mfa_user_id, csrf, expires_at) VALUES (?,?,?,?,?,?)', hashToken(token), userId, guardianId, mfaUserId, csrf, exp);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ttl / 1000)}${process.env.NODE_ENV === 'production' ? '; Secure' : ''}`);
}

function destroySession(req, res) {
  if (req.sessionId) q.run('DELETE FROM sessions WHERE id = ?', req.sessionId);
  res.setHeader('Set-Cookie', `${COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

/** Charge la session, l'utilisateur, l'établissement et l'année scolaire en cours. */
function sessionMiddleware(req, res, next) {
  const sid = parseCookies(req.headers.cookie)[COOKIE];
  res.locals.user = null;
  res.locals.guardian = null;
  res.locals.school = null;
  res.locals.flash = null;
  if (sid) {
    const s = q.get('SELECT * FROM sessions WHERE id = ? AND expires_at > ?', hashToken(sid), new Date().toISOString());
    if (s) {
      req.sessionId = s.id;
      req.mfaUserId = s.mfa_user_id;
      req.csrf = s.csrf;
      if (s.flash) {
        try { res.locals.flash = JSON.parse(s.flash); } catch { /* ignore */ }
        q.run('UPDATE sessions SET flash = NULL WHERE id = ?', sid);
      }
      if (s.user_id) {
        const u = q.get('SELECT id, school_id, name, login, role, teacher_id, phone, totp_enabled, active FROM users WHERE id = ?', s.user_id);
        if (u && u.active) req.user = u;
      }
      if (s.guardian_id) req.guardian = q.get('SELECT * FROM guardians WHERE id = ?', s.guardian_id);
    }
  }
  const schoolId = req.user?.school_id || req.guardian?.school_id;
  if (schoolId) {
    req.school = q.get('SELECT * FROM schools WHERE id = ?', schoolId);
    req.school.settings = JSON.parse(req.school.settings || '{}');
    req.year = q.get('SELECT * FROM school_years WHERE school_id = ? AND is_current = 1', schoolId)
      || q.get('SELECT * FROM school_years WHERE school_id = ? ORDER BY start_date DESC LIMIT 1', schoolId);
    req.sub = { status: plans.status(req.school, today()), daysLeft: plans.daysLeft(req.school, today()), plan: plans.plan(req.school.plan) };
  }
  Object.assign(res.locals, { user: req.user || null, guardian: req.guardian || null, school: req.school || null, year: req.year || null, sub: req.sub || null, csrf: req.csrf || '' });
  next();
}

function flash(req, type, text) {
  if (req.sessionId) q.run('UPDATE sessions SET flash = ? WHERE id = ?', JSON.stringify({ type, text }), req.sessionId);
}

/** Protection CSRF : tout POST doit porter le jeton de la session. */
function csrfCheck(req, res, next) {
  if (req.method !== 'POST') return next();
  if (!req.sessionId) return next(); // formulaires publics (connexion, inscription) : pas encore de session
  const token = req.body?._csrf || req.headers['x-csrf-token'];
  if (token && token === req.csrf) return next();
  res.status(403).render('public/error', { title: 'Session expirée', message: 'Le formulaire a expiré. Rechargez la page et réessayez.' });
}

function requireUser(...roles) {
  return (req, res, next) => {
    if (!req.user) return res.redirect('/connexion?suite=' + encodeURIComponent(req.originalUrl));
    if (roles.length && !roles.includes(req.user.role)) {
      return res.status(403).render('public/error', { title: 'Accès refusé', message: "Votre rôle ne permet pas d'accéder à cette page." });
    }
    next();
  };
}

/** Utilisateur d'un établissement (pas le super-admin) */
function requireSchool(req, res, next) {
  if (!req.user) return res.redirect('/connexion?suite=' + encodeURIComponent(req.originalUrl));
  if (!req.school) return res.redirect('/admin');
  next();
}

/** Abonnement expiré ou suspendu : consultation possible, modifications bloquées. */
function requireActiveSubscription(req, res, next) {
  if (req.method === 'GET' || !req.sub || req.path === '/compte') return next();
  if (req.sub.status === 'expire' || req.sub.status === 'suspendu') {
    flash(req, 'error', "Votre abonnement n'est plus actif : les données restent consultables mais les modifications sont bloquées. Renouvelez l'abonnement pour continuer.");
    return res.redirect('/abonnement');
  }
  next();
}

function requireGuardian(req, res, next) {
  if (!req.guardian) return res.redirect('/parent/connexion');
  next();
}

module.exports = {
  hashToken, hashPassword, verifyPassword, generateRecoveryCodes, useRecoveryCode, randomCode, randomPin, createSession, destroySession,
  sessionMiddleware, flash, csrfCheck, requireUser, requireSchool, requireActiveSubscription, requireGuardian,
};
