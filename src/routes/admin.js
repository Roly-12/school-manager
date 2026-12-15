'use strict';
/** Super-administration de la plateforme : établissements clients et abonnements. */
const express = require('express');
const { q, audit } = require('../db');
const auth = require('../lib/auth');
const fmt = require('../lib/format');
const plans = require('../lib/plans');
const services = require('../lib/services');
const backup = require('../lib/backup');
const { act, notFound } = require('./school/util');

const r = express.Router();
r.use(auth.requireUser('superadmin'));
// La double authentification est obligatoire pour le super-administrateur.
r.use((req, res, next) => {
  if (req.user.totp_enabled) return next();
  auth.flash(req, 'error', 'Activez la double authentification pour accéder à la plateforme.');
  res.redirect('/securite');
});

r.get('/', act((req, res) => {
  const t = fmt.today();
  const schools = q.all(`SELECT s.*, (SELECT COUNT(*) FROM enrollments e JOIN school_years y ON y.id = e.school_year_id AND y.is_current = 1
      WHERE e.school_id = s.id AND e.status = 'actif') AS students,
      (SELECT MAX(paid_at) FROM subscription_payments sp WHERE sp.school_id = s.id) AS last_payment,
      (SELECT MAX(last_login_at) FROM users u WHERE u.school_id = s.id) AS last_login
    FROM schools s ORDER BY s.created_at DESC`).map((s) => ({ ...s, state: plans.status(s, t), days: plans.daysLeft(s, t) }));
  const active = schools.filter((s) => s.state === 'actif');
  const stats = {
    total: schools.length, active: active.length, trial: schools.filter((s) => s.state === 'essai').length,
    expired: schools.filter((s) => s.state === 'expire' || s.state === 'suspendu').length,
    mrr: active.reduce((a, s) => a + plans.plan(s.plan).price, 0),
    students: schools.reduce((a, s) => a + s.students, 0),
    revenueMonth: q.get('SELECT COALESCE(SUM(amount),0) AS s FROM subscription_payments WHERE substr(paid_at,1,7) = ?', t.slice(0, 7)).s,
  };
  res.render('admin/index', { title: 'Plateforme — établissements', schools, stats });
}));

r.post('/ecoles', act((req, res) => {
  const b = req.body;
  const { schoolId } = services.createSchool({ name: b.name, city: b.city, phone: b.phone, adminName: b.adminName, login: b.login, password: b.password, plan: b.plan });
  auth.flash(req, 'success', 'Établissement créé (30 jours d\'essai).');
  res.redirect(`/admin/ecoles/${schoolId}`);
}));

function renderSchool(req, res, id, tempPassword = null) {
  const s = q.get('SELECT * FROM schools WHERE id = ?', id);
  if (!s) throw notFound();
  const t = fmt.today();
  const history = q.all('SELECT sp.*, u.name AS recorder FROM subscription_payments sp LEFT JOIN users u ON u.id = sp.recorded_by WHERE sp.school_id = ? ORDER BY sp.id DESC', s.id);
  const users = q.all('SELECT id, name, login, role, phone, totp_enabled, active, last_login_at FROM users WHERE school_id = ? ORDER BY role', s.id);
  const students = services.activeCount(s.id, q.get('SELECT id FROM school_years WHERE school_id = ? AND is_current = 1', s.id)?.id ?? -1);
  const sms = q.get("SELECT COUNT(*) AS n FROM messages WHERE school_id = ? AND status = 'envoye' AND substr(created_at,1,7) = ?", s.id, t.slice(0, 7)).n;
  res.render('admin/school', { title: s.name, tempPassword, s, state: plans.status(s, t), days: plans.daysLeft(s, t), history, users, students, sms, PLANS: plans.PLANS });
}

r.get('/ecoles/:id', act((req, res) => renderSchool(req, res, req.params.id)));

r.post('/ecoles/:id/abonnement', act((req, res) => {
  const s = q.get('SELECT * FROM schools WHERE id = ?', req.params.id);
  if (!s) throw notFound();
  const b = req.body;
  const plan = plans.PLANS[b.plan] ? b.plan : s.plan;
  const months = Math.min(24, Math.max(1, fmt.int(b.months)));
  const amount = b.amount ? fmt.int(b.amount) : plans.priceFor(plan, months);
  const t = fmt.today();
  const base = s.subscription_ends_at > t ? s.subscription_ends_at : t;
  const d = new Date(base + 'T00:00:00Z');
  d.setUTCMonth(d.getUTCMonth() + months);
  const newEnd = d.toISOString().slice(0, 10);
  q.tx(() => {
    q.insert('INSERT INTO subscription_payments (school_id, plan, months, amount, method, reference, paid_at, new_end, recorded_by) VALUES (?,?,?,?,?,?,?,?,?)',
      s.id, plan, months, amount, b.method || null, b.reference || null, b.paid_at || t, newEnd, req.user.id);
    q.run("UPDATE schools SET plan = ?, subscription_status = 'actif', subscription_ends_at = ? WHERE id = ?", plan, newEnd, s.id);
  });
  audit(s.id, req.user.id, 'abonnement.paiement', { plan, months, amount, newEnd });
  auth.flash(req, 'success', `Abonnement prolongé jusqu'au ${fmt.date(newEnd)}.`);
  res.redirect(`/admin/ecoles/${s.id}`);
}));

r.post('/ecoles/:id/statut', act((req, res) => {
  const s = q.get('SELECT * FROM schools WHERE id = ?', req.params.id);
  if (!s) throw notFound();
  const b = req.body;
  if (b.plan && plans.PLANS[b.plan]) q.run('UPDATE schools SET plan = ? WHERE id = ?', b.plan, s.id);
  if (b.status === 'suspendu') q.run("UPDATE schools SET subscription_status = 'suspendu' WHERE id = ?", s.id);
  if (b.status === 'reactiver') q.run("UPDATE schools SET subscription_status = CASE WHEN EXISTS (SELECT 1 FROM subscription_payments WHERE school_id = ?) THEN 'actif' ELSE 'essai' END WHERE id = ?", s.id, s.id);
  if (b.ends_at && /^\d{4}-\d{2}-\d{2}$/.test(b.ends_at)) q.run('UPDATE schools SET subscription_ends_at = ? WHERE id = ?', b.ends_at, s.id);
  audit(s.id, req.user.id, 'abonnement.modification', { plan: b.plan, status: b.status, ends_at: b.ends_at });
  auth.flash(req, 'success', 'Établissement mis à jour.');
  res.redirect(`/admin/ecoles/${s.id}`);
}));

// Assistance : mot de passe provisoire (affiché une seule fois) et désactivation de la 2FA
r.post('/ecoles/:id/utilisateurs/:uid/reinitialiser', act((req, res) => {
  const u = q.get("SELECT * FROM users WHERE id = ? AND school_id = ? AND role <> 'superadmin'", req.params.uid, req.params.id);
  if (!u) throw notFound();
  const password = auth.randomCode(4, 'abcdefghjkmnpqrstuvwxyz') + '-' + auth.randomCode(4, 'abcdefghjkmnpqrstuvwxyz') + '-' + auth.randomCode(4, '23456789');
  q.tx(() => {
    q.run('UPDATE users SET password_hash = ?, totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL, active = 1 WHERE id = ?', auth.hashPassword(password), u.id);
    q.run('DELETE FROM sessions WHERE user_id = ? OR mfa_user_id = ?', u.id, u.id);
  });
  audit(u.school_id, req.user.id, 'assistance.reinitialisation', { user: u.login });
  renderSchool(req, res, u.school_id, { login: u.login, password });
}));

// Sauvegardes de la base
r.get('/sauvegardes', act((req, res) => {
  res.render('admin/backups', { title: 'Sauvegardes', list: backup.list(), remote: !!backup.s3Config(), dbPath: require('../db').currentPath() });
}));

r.post('/sauvegardes', act(async (req, res) => {
  const b = await backup.run();
  auth.flash(req, b.remote === 'echec' ? 'error' : 'success', `Sauvegarde ${b.name} créée${b.remote === 'ok' ? ' et envoyée au stockage externe' : b.remote === 'echec' ? ', mais l\'envoi externe a échoué (voir les journaux)' : ''}.`);
  res.redirect('/admin/sauvegardes');
}));

r.get('/sauvegardes/:name', (req, res) => {
  const p = backup.filePath(req.params.name);
  if (!p) return res.status(404).render('public/error', { title: 'Introuvable', message: 'Sauvegarde introuvable.' });
  audit(null, req.user.id, 'sauvegarde.telechargement', { name: req.params.name });
  res.download(p);
});

module.exports = r;
