'use strict';
const express = require('express');
const { q, audit } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const notify = require('../../lib/notify');
const plans = require('../../lib/plans');
const { UserError } = require('../../lib/services');
const { act, notFound, ALL } = require('./util');

const r = express.Router();
const director = auth.requireUser('directeur');

r.get('/parametres', director, act((req, res) => {
  const users = q.all('SELECT id, name, login, role, active, last_login_at FROM users WHERE school_id = ? ORDER BY active DESC, role, name', req.school.id);
  const years = q.all('SELECT y.*, (SELECT COUNT(*) FROM enrollments e WHERE e.school_year_id = y.id) AS n FROM school_years y WHERE y.school_id = ? ORDER BY start_date DESC', req.school.id);
  res.render('school/settings', {
    title: 'Paramètres', users, years, templates: { ...notify.DEFAULT_TEMPLATES, ...(req.school.settings.templates || {}) },
    TEMPLATE_LABELS: notify.TEMPLATE_LABELS, VARIABLES: notify.VARIABLES, tab: req.query.onglet || 'ecole',
  });
}));

r.post('/parametres/ecole', director, act((req, res) => {
  const b = req.body;
  if (!b.name?.trim()) throw new UserError("Le nom de l'établissement est obligatoire.");
  const prefix = String(b.receipt_prefix || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6) || req.school.receipt_prefix;
  q.run('UPDATE schools SET name=?, city=?, address=?, phone=?, email=?, motto=?, director_name=?, receipt_prefix=? WHERE id=?',
    b.name.trim(), b.city || null, b.address || null, fmt.phone(b.phone) || null, b.email || null, b.motto || null, b.director_name || null, prefix, req.school.id);
  audit(req.school.id, req.user.id, 'parametres.ecole');
  auth.flash(req, 'success', 'Informations enregistrées.');
  res.redirect('/parametres');
}));

r.post('/parametres/modeles', director, act((req, res) => {
  const templates = {};
  for (const k of Object.keys(notify.DEFAULT_TEMPLATES)) {
    const v = String(req.body[k] || '').trim();
    if (v && v !== notify.DEFAULT_TEMPLATES[k]) templates[k] = v.slice(0, 600);
  }
  const settings = { ...req.school.settings, templates };
  q.run('UPDATE schools SET settings = ? WHERE id = ?', JSON.stringify(settings), req.school.id);
  auth.flash(req, 'success', 'Modèles de messages enregistrés.');
  res.redirect('/parametres?onglet=messages');
}));

r.post('/parametres/utilisateurs', director, act((req, res) => {
  if (require('../../lib/bootstrap').isDemo()) throw new UserError('Gestion des comptes désactivée sur le site de démonstration.');
  const b = req.body;
  if (b.id) {
    const u = q.get('SELECT * FROM users WHERE id = ? AND school_id = ?', b.id, req.school.id);
    if (!u) throw notFound();
    if (u.id === req.user.id && b.active === '0') throw new UserError('Vous ne pouvez pas désactiver votre propre compte.');
    q.run('UPDATE users SET active = ? WHERE id = ?', b.active === '0' ? 0 : 1, u.id);
    if (b.password) {
      if (b.password.length < 8) throw new UserError('Mot de passe : 8 caractères minimum.');
      q.run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(b.password), u.id);
      q.run('DELETE FROM sessions WHERE user_id = ?', u.id);
    }
    audit(req.school.id, req.user.id, 'utilisateur.modification', { id: u.id, active: b.active, password: !!b.password });
  } else {
    if (!['directeur', 'comptable', 'secretaire'].includes(b.role)) throw new UserError('Rôle invalide (les comptes enseignants se créent depuis la fiche enseignant).');
    if (!b.name || !b.password || b.password.length < 8) throw new UserError('Nom et mot de passe (8 caractères minimum) obligatoires.');
    const login = String(b.login || '').includes('@') ? b.login.trim().toLowerCase() : fmt.phone(b.login);
    if (!login) throw new UserError('Identifiant invalide (e-mail ou téléphone).');
    if (q.get('SELECT 1 FROM users WHERE login = ?', login)) throw new UserError('Identifiant déjà utilisé.');
    q.insert('INSERT INTO users (school_id, name, login, password_hash, role) VALUES (?,?,?,?,?)', req.school.id, b.name.trim(), login, auth.hashPassword(b.password), b.role);
    audit(req.school.id, req.user.id, 'utilisateur.creation', { login, role: b.role });
  }
  auth.flash(req, 'success', 'Utilisateurs mis à jour.');
  res.redirect('/parametres?onglet=utilisateurs');
}));

r.post('/parametres/annees', director, act((req, res) => {
  const b = req.body;
  if (b.current_id) {
    const y = q.get('SELECT * FROM school_years WHERE id = ? AND school_id = ?', b.current_id, req.school.id);
    if (!y) throw notFound();
    q.tx(() => {
      q.run('UPDATE school_years SET is_current = 0 WHERE school_id = ?', req.school.id);
      q.run('UPDATE school_years SET is_current = 1 WHERE id = ?', y.id);
    });
    auth.flash(req, 'success', `Année ${y.label} définie comme année en cours.`);
    return res.redirect('/parametres?onglet=annees');
  }
  if (b.update_id) {
    const y = q.get('SELECT * FROM school_years WHERE id = ? AND school_id = ?', b.update_id, req.school.id);
    if (!y) throw notFound();
    const months = Math.min(12, Math.max(1, fmt.int(b.months_count)));
    const day = Math.min(28, Math.max(1, fmt.int(b.due_day)));
    if (!/^\d{4}-\d{2}$/.test(b.first_month || '')) throw new UserError('Premier mois invalide.');
    q.run('UPDATE school_years SET first_month = ?, months_count = ?, due_day = ? WHERE id = ?', b.first_month, months, day, y.id);
    auth.flash(req, 'success', 'Calendrier des paiements mis à jour.');
    return res.redirect('/parametres?onglet=annees');
  }
  // Nouvelle année : reprend les classes, frais et matières de l'année en cours
  const last = q.get('SELECT * FROM school_years WHERE school_id = ? ORDER BY start_date DESC LIMIT 1', req.school.id);
  const startYear = Number(last.label.slice(0, 4)) + 1;
  const label = `${startYear}-${startYear + 1}`;
  if (q.get('SELECT 1 FROM school_years WHERE school_id = ? AND label = ?', req.school.id, label)) throw new UserError('Cette année existe déjà.');
  q.tx(() => {
    const yid = q.insert('INSERT INTO school_years (school_id, label, start_date, first_month, months_count, due_day, is_current) VALUES (?,?,?,?,?,?,0)',
      req.school.id, label, `${startYear}-${last.start_date.slice(5)}`, `${startYear}-${last.first_month.slice(5)}`, last.months_count, last.due_day);
    if (b.copy_classes === '1') {
      for (const c of q.all('SELECT * FROM classes WHERE school_year_id = ?', last.id)) {
        const cid = q.insert(`INSERT INTO classes (school_id, school_year_id, name, level, capacity, enrollment_fee, monthly_fee, other_fee, other_fee_label, head_teacher_id)
          VALUES (?,?,?,?,?,?,?,?,?,?)`, req.school.id, yid, c.name, c.level, c.capacity, c.enrollment_fee, c.monthly_fee, c.other_fee, c.other_fee_label, c.head_teacher_id);
        q.run('INSERT INTO subjects (school_id, class_id, name, coefficient, teacher_id) SELECT school_id, ?, name, coefficient, teacher_id FROM subjects WHERE class_id = ?', cid, c.id);
      }
    }
  });
  audit(req.school.id, req.user.id, 'annee.creation', { label });
  auth.flash(req, 'success', `Année ${label} créée. Définissez-la comme année en cours au moment de la rentrée, puis réinscrivez les élèves.`);
  res.redirect('/parametres?onglet=annees');
}));

r.get('/compte', auth.requireUser(...ALL), (req, res) => res.render('school/account', { title: 'Mon compte' }));
r.post('/compte', auth.requireUser(...ALL), act((req, res) => {
  if (require('../../lib/bootstrap').isDemo()) throw new UserError('Désactivé sur le site de démonstration.');
  const u = q.get('SELECT * FROM users WHERE id = ?', req.user.id);
  if (!auth.verifyPassword(req.body.current || '', u.password_hash)) throw new UserError('Mot de passe actuel incorrect.');
  if (!req.body.password || req.body.password.length < 8 || req.body.password !== req.body.password2) throw new UserError('Nouveau mot de passe invalide ou différent de la confirmation (8 caractères minimum).');
  q.run('UPDATE users SET password_hash = ? WHERE id = ?', auth.hashPassword(req.body.password), u.id);
  q.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', u.id, req.sessionId);
  auth.flash(req, 'success', 'Mot de passe modifié.');
  res.redirect('/compte');
}));

r.get('/abonnement', auth.requireUser(...ALL), act((req, res) => {
  const history = q.all('SELECT * FROM subscription_payments WHERE school_id = ? ORDER BY id DESC', req.school.id);
  const { activeCount } = require('../../lib/services');
  res.render('school/subscription', {
    title: 'Abonnement', history, students: activeCount(req.school.id, req.year.id),
    payNumbers: { mtn: process.env.PAY_MTN_NUMBER || '+242 06 000 00 00', airtel: process.env.PAY_AIRTEL_NUMBER || '+242 05 000 00 00' },
    smsMonth: q.get("SELECT COUNT(*) AS n FROM messages WHERE school_id = ? AND status = 'envoye' AND substr(created_at,1,7) = ?", req.school.id, fmt.today().slice(0, 7)).n,
    PLANS: plans.PLANS,
  });
}));

module.exports = r;
