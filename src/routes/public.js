'use strict';
const express = require('express');
const { q } = require('../db');
const auth = require('../lib/auth');
const fmt = require('../lib/format');
const services = require('../lib/services');

const r = express.Router();

// Limitation simple des tentatives de connexion (par IP, en mémoire)
const attempts = new Map();
function tooMany(key) {
  const now = Date.now();
  const a = (attempts.get(key) || []).filter((t) => now - t < 15 * 60000);
  attempts.set(key, a);
  return a.length >= 10;
}
function fail(key) { (attempts.get(key) || attempts.set(key, []).get(key)).push(Date.now()); }

let demoQr = null;
r.get('/', async (req, res, next) => {
  if (req.user) return res.redirect(req.user.role === 'superadmin' ? '/admin' : '/tableau-de-bord');
  try {
    demoQr = demoQr || await require('qrcode').toString(`${res.locals.baseUrl}/v`, { type: 'svg', margin: 0 });
    res.render('public/home', { title: 'Logiciel de gestion scolaire', demoQr });
  } catch (e) { next(e); }
});

r.get('/connexion', (req, res) => res.render('public/login', { title: 'Connexion', error: null, login: '' }));

r.post('/connexion', (req, res) => {
  const key = 'u:' + req.ip;
  const raw = String(req.body.login || '').trim();
  const login = raw.includes('@') ? raw.toLowerCase() : fmt.phone(raw);
  if (tooMany(key)) return res.status(429).render('public/login', { title: 'Connexion', error: 'Trop de tentatives. Réessayez dans 15 minutes.', login: raw });
  const u = q.get('SELECT * FROM users WHERE login = ? AND active = 1', login);
  if (!u || !auth.verifyPassword(req.body.password || '', u.password_hash)) {
    fail(key);
    return res.status(401).render('public/login', { title: 'Connexion', error: 'Identifiant ou mot de passe incorrect.', login: raw });
  }
  q.run("UPDATE users SET last_login_at = datetime('now') WHERE id = ?", u.id);
  auth.createSession(res, { userId: u.id });
  const next = String(req.query.suite || '');
  res.redirect(next.startsWith('/') && !next.startsWith('//') ? next : u.role === 'superadmin' ? '/admin' : '/tableau-de-bord');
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
    auth.createSession(res, { userId });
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
