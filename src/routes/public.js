'use strict';
const express = require('express');
const { q, audit } = require('../db');
const auth = require('../lib/auth');
const fmt = require('../lib/format');
const services = require('../lib/services');
const throttle = require('../lib/throttle');
const totp = require('../lib/totp');
const notify = require('../lib/notify');
const { isDemo } = require('../lib/bootstrap');
const { DEMO_ACCOUNTS } = require('../lib/demo');

const r = express.Router();

// Limites : 30 échecs par adresse IP et 8 par compte en 15 minutes, puis blocage de 15 minutes.
const LIMIT_IP = { max: 30, windowMin: 15, lockMin: 15 };
const LIMIT_ACCOUNT = { max: 8, windowMin: 15, lockMin: 15 };

const safeNext = (s, fallback) => { const n = String(s || ''); return n.startsWith('/') && !n.startsWith('//') && !n.startsWith('/\\') ? n : fallback; };
const home = (u) => (u.role === 'superadmin' ? '/admin' : '/tableau-de-bord');
const loginView = (res, status, error, login) => res.status(status).render('public/login', { title: 'Connexion', error, login, demo: isDemo() ? DEMO_ACCOUNTS : null });
const normLogin = (raw) => (raw.includes('@') ? raw.toLowerCase() : fmt.phone(raw));

let demoQr = null;
r.get('/', async (req, res, next) => {
  if (req.user) return res.redirect(req.user.role === 'superadmin' ? '/admin' : '/tableau-de-bord');
  try {
    demoQr = demoQr || await require('qrcode').toString(`${res.locals.baseUrl}/v`, { type: 'svg', margin: 0 });
    res.render('public/home', { title: 'Logiciel de gestion scolaire', demoQr });
  } catch (e) { next(e); }
});

r.get('/connexion', (req, res) => {
  if (req.user) return res.redirect(home(req.user));
  if (req.query.reinitialise) res.locals.flash = { type: 'success', text: 'Mot de passe modifié. Vous pouvez vous connecter.' };
  loginView(res, 200, null, '');
});

r.post('/connexion', (req, res) => {
  const raw = String(req.body.login || '').trim();
  const login = normLogin(raw);
  const ipKey = 'login-ip:' + req.ip;
  const accKey = 'login:' + login;
  const wait = Math.max(throttle.lockedFor(ipKey), throttle.lockedFor(accKey));
  if (wait) return loginView(res, 429, `Trop de tentatives. Réessayez dans ${wait} minute(s).`, raw);
  const u = q.get('SELECT * FROM users WHERE login = ? AND active = 1', login);
  if (!u || !auth.verifyPassword(req.body.password || '', u.password_hash)) {
    throttle.fail(ipKey, LIMIT_IP);
    if (throttle.fail(accKey, LIMIT_ACCOUNT) && u) audit(u.school_id, u.id, 'connexion.blocage', { ip: req.ip });
    return loginView(res, 401, 'Identifiant ou mot de passe incorrect.', raw);
  }
  throttle.reset(accKey);
  const next = safeNext(req.query.suite, home(u));
  if (u.totp_enabled) {
    // Mot de passe correct : on attend maintenant le code de l'application d'authentification.
    auth.createSession(res, { mfaUserId: u.id }, req);
    return res.redirect('/connexion/verification?suite=' + encodeURIComponent(next));
  }
  completeLogin(req, res, u);
  // Super-administrateur : la double authentification est obligatoire.
  res.redirect(u.role === 'superadmin' ? '/securite' : next);
});

function completeLogin(req, res, u) {
  q.run("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", u.id);
  auth.createSession(res, { userId: u.id }, req);
}

r.get('/connexion/verification', (req, res) => {
  if (!req.mfaUserId) return res.redirect('/connexion');
  res.render('public/login-2fa', { title: 'Vérification', error: null });
});

r.post('/connexion/verification', (req, res) => {
  if (!req.mfaUserId) return res.redirect('/connexion');
  const u = q.get('SELECT * FROM users WHERE id = ? AND active = 1', req.mfaUserId);
  const key = 'mfa:' + req.mfaUserId;
  const wait = throttle.lockedFor(key);
  if (!u || wait) {
    auth.destroySession(req, res);
    return loginView(res, 429, `Trop de codes incorrects. Réessayez dans ${wait || 15} minute(s).`, '');
  }
  const code = String(req.body.code || '').trim();
  let ok = false;
  const step = totp.verify(u.totp_secret, code, { lastStep: u.totp_last_step });
  if (step != null) {
    q.run('UPDATE users SET totp_last_step = ? WHERE id = ?', step, u.id);
    ok = true;
  } else if (auth.useRecoveryCode(u, code)) {
    ok = true;
    audit(u.school_id, u.id, '2fa.code_secours', {});
  }
  if (!ok) {
    if (throttle.fail(key, { max: 5, windowMin: 15, lockMin: 15 })) {
      audit(u.school_id, u.id, '2fa.blocage', { ip: req.ip });
      auth.destroySession(req, res);
      return loginView(res, 429, 'Trop de codes incorrects. Réessayez dans 15 minute(s).', '');
    }
    return res.status(401).render('public/login-2fa', { title: 'Vérification', error: 'Code incorrect ou expiré.' });
  }
  throttle.reset(key);
  completeLogin(req, res, u);
  res.redirect(safeNext(req.query.suite, home(u)));
});

// ---------- Mot de passe oublié : code à 6 chiffres envoyé par SMS au numéro du compte ----------

const RESET_MSG = 'Si ce compte existe et possède un numéro de téléphone, un code de réinitialisation vient d\'y être envoyé par SMS. Il est valable 15 minutes.';

r.get('/mot-de-passe-oublie', (req, res) => res.render('public/forgot', { title: 'Mot de passe oublié', error: null, login: '' }));

r.post('/mot-de-passe-oublie', async (req, res, next) => {
  try {
    const raw = String(req.body.login || '').trim();
    const login = normLogin(raw);
    const ipKey = 'reset-ip:' + req.ip;
    const accKey = 'reset:' + login;
    if (throttle.lockedFor(ipKey) || throttle.lockedFor(accKey)) {
      return res.status(429).render('public/forgot', { title: 'Mot de passe oublié', error: 'Trop de demandes. Réessayez plus tard.', login: raw });
    }
    throttle.fail(ipKey, { max: 10, windowMin: 60, lockMin: 60 });
    throttle.fail(accKey, { max: 3, windowMin: 60, lockMin: 60 });
    const u = login && q.get('SELECT * FROM users WHERE login = ? AND active = 1', login);
    const phone = u && (u.phone || (u.login.startsWith('+') ? u.login : null));
    if (u && phone && !isDemo()) {
      const code = auth.randomPin();
      q.run("UPDATE auth_codes SET used = 1 WHERE user_id = ? AND purpose = 'reset'", u.id);
      q.insert("INSERT INTO auth_codes (user_id, purpose, code_hash, expires_at) VALUES (?, 'reset', ?, ?)", u.id, auth.hashPassword(code), Date.now() + 15 * 60000);
      const body = `Kelasi : votre code de réinitialisation est ${code}. Valable 15 minutes. Ne le communiquez à personne.`;
      try {
        await notify.sendSms(phone, body);
      } catch (e) {
        console.error('SMS de réinitialisation en échec :', e.message);
      }
      if ((process.env.SMS_PROVIDER || 'log') === 'log') console.log(`[SMS non envoyé, mode journal] ${phone} : ${body}`);
      audit(u.school_id, u.id, 'mot_de_passe.demande', { ip: req.ip });
    }
    res.redirect('/mot-de-passe-oublie/code?envoye=1&identifiant=' + encodeURIComponent(raw));
  } catch (e) { next(e); }
});

r.get('/mot-de-passe-oublie/code', (req, res) => res.render('public/reset', { title: 'Nouveau mot de passe', error: null, login: String(req.query.identifiant || ''), info: req.query.envoye ? RESET_MSG : null }));

r.post('/mot-de-passe-oublie/code', (req, res) => {
  const raw = String(req.body.login || '').trim();
  const b = req.body;
  const view = (error, status = 400) => res.status(status).render('public/reset', { title: 'Nouveau mot de passe', error, login: raw, info: null });
  if (!b.password || b.password.length < 8 || b.password !== b.password2) return view('Nouveau mot de passe invalide ou différent de la confirmation (8 caractères minimum).');
  const u = q.get('SELECT * FROM users WHERE login = ? AND active = 1', normLogin(raw));
  const c = u && q.get("SELECT * FROM auth_codes WHERE user_id = ? AND purpose = 'reset' AND used = 0 AND expires_at > ? ORDER BY id DESC LIMIT 1", u.id, Date.now());
  if (!c || c.attempts >= 5) return view('Code incorrect ou expiré. Demandez un nouveau code.', 401);
  if (!auth.verifyPassword(String(b.code || '').trim(), c.code_hash)) {
    q.run('UPDATE auth_codes SET attempts = attempts + 1 WHERE id = ?', c.id);
    return view('Code incorrect ou expiré. Demandez un nouveau code.', 401);
  }
  q.tx(() => {
    q.run('UPDATE auth_codes SET used = 1 WHERE id = ?', c.id);
    q.run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(b.password), u.id);
    q.run('DELETE FROM sessions WHERE user_id = ? OR mfa_user_id = ?', u.id, u.id);
  });
  throttle.reset('login:' + u.login);
  audit(u.school_id, u.id, 'mot_de_passe.reinitialisation', { ip: req.ip });
  res.redirect('/connexion?reinitialise=1');
});

r.post('/deconnexion', (req, res) => {
  auth.destroySession(req, res);
  res.redirect('/');
});

r.get('/inscription', (req, res) => res.render('public/signup', { title: 'Créer mon établissement', error: null, v: {} }));

r.post('/inscription', (req, res) => {
  const v = req.body;
  try {
    if (v.password !== v.password2) throw new services.UserError('Les deux mots de passe ne correspondent pas.');
    const { userId } = services.createSchool({ name: v.name, city: v.city, phone: v.phone, email: v.email, adminName: v.adminName, login: v.login, password: v.password, plan: v.plan });
    auth.createSession(res, { userId }, req);
    res.redirect('/tableau-de-bord?bienvenue=1');
  } catch (e) {
    if (!e.expose) throw e;
    res.status(400).render('public/signup', { title: 'Créer mon établissement', error: e.message, v });
  }
});

// Vérification publique d'un reçu (QR code imprimé sur le reçu, lien dans le SMS)
r.get(['/v', '/v/:code'], (req, res) => {
  const code = String(req.params.code || req.query.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  let p = null;
  if (code) {
    p = q.get(`SELECT p.amount, p.paid_at, p.receipt_no, p.status, p.method, p.cancel_reason, s.first_name, s.last_name, c.name AS class_name,
        sc.name AS school_name, sc.city
      FROM payments p JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id
      JOIN classes c ON c.id = e.class_id JOIN schools sc ON sc.id = p.school_id WHERE p.verify_code = ?`, code);
  }
  res.render('public/verify', { title: 'Vérification de reçu', code, p });
});

module.exports = r;
