'use strict';
const express = require('express');
const { q, audit } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const finance = require('../../lib/finance');
const services = require('../../lib/services');
const { act, notFound, STAFF } = require('./util');

const r = express.Router();
const staff = auth.requireUser(...STAFF);

function loadStudent(req) {
  const s = q.get('SELECT * FROM students WHERE id = ? AND school_id = ?', req.params.id, req.school.id);
  if (!s) throw notFound();
  return s;
}

function filteredAccounts(req) {
  const { classe, recherche, statut } = req.query;
  let list = finance.accounts(req.school.id, req.year.id, { classId: classe ? Number(classe) : undefined });
  if (recherche) {
    const needle = String(recherche).toLowerCase();
    const phoneHits = new Set(q.all(`SELECT sg.student_id FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
      WHERE g.school_id = ? AND (g.phone LIKE ? OR lower(g.name) LIKE ?)`, req.school.id, `%${needle.replace(/\D/g, '') || '§'}%`, `%${needle}%`).map((x) => x.student_id));
    list = list.filter((a) => `${a.first_name} ${a.last_name} ${a.last_name} ${a.first_name} ${a.matricule}`.toLowerCase().includes(needle) || phoneHits.has(a.student_id));
  }
  if (statut === 'retard') list = list.filter((a) => a.acc.overdue > 0);
  if (statut === 'ajour') list = list.filter((a) => a.acc.overdue === 0);
  if (statut === 'solde') list = list.filter((a) => a.acc.balance === 0);
  return list;
}

r.get('/eleves', staff, act((req, res) => {
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  if (req.query.vue === 'a-reinscrire') {
    const list = q.all(`SELECT s.*, c.name AS last_class, y.label AS last_year, e.decision FROM students s
      JOIN enrollments e ON e.student_id = s.id JOIN classes c ON c.id = e.class_id JOIN school_years y ON y.id = e.school_year_id
      WHERE s.school_id = ? AND e.school_year_id = (SELECT MAX(e2.school_year_id) FROM enrollments e2 WHERE e2.student_id = s.id)
        AND e.school_year_id <> ? AND e.status = 'actif' ORDER BY s.last_name`, req.school.id, req.year.id);
    return res.render('school/students/reenroll-list', { title: 'Élèves à réinscrire', list, classes });
  }
  const list = filteredAccounts(req);
  res.render('school/students/list', { title: 'Élèves', list, classes });
}));

r.get('/eleves/export.csv', staff, act((req, res) => {
  const list = filteredAccounts(req);
  const guardians = new Map(q.all(`SELECT sg.student_id, g.name, g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
    WHERE g.school_id = ? ORDER BY sg.is_primary DESC`, req.school.id).reverse().map((g) => [g.student_id, g]));
  // Une cellule commençant par = + - @ serait exécutée comme formule par Excel : on la neutralise.
  const esc = (v) => {
    let t = String(v ?? '');
    if (/^[=+\-@\t\r]/.test(t) && !/^[+-]?[\d\s.,]+$/.test(t)) t = "'" + t;
    return `"${t.replace(/"/g, '""')}"`;
  };
  const lines = [['Matricule', 'Nom', 'Prénom', 'Sexe', 'Classe', 'Parent', 'Téléphone', 'Total année', 'Payé', 'Reste', 'En retard'].map(esc).join(';')];
  for (const a of list) {
    const g = guardians.get(a.student_id) || {};
    lines.push([a.matricule, a.last_name, a.first_name, a.gender, a.class_name, g.name, g.phone, a.acc.total, a.acc.paid, a.acc.balance, a.acc.overdue].map(esc).join(';'));
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="eleves-${req.year.label}.csv"`);
  res.send('﻿' + lines.join('\r\n'));
}));

r.get('/eleves/nouveau', staff, act((req, res) => {
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  res.render('school/students/form', { title: 'Nouvelle inscription', classes, s: {}, g: {}, e: { class_id: req.query.classe } });
}));

r.post('/eleves', staff, act(async (req, res) => {
  const b = req.body;
  const out = services.createStudent(req.school, req.year,
    b,
    { name: b.g_name, relation: b.g_relation, phone: b.g_phone, phone2: b.g_phone2, email: b.g_email, profession: b.g_profession, channel: b.g_channel },
    { classId: Number(b.class_id), kind: 'inscription', monthlyDiscount: fmt.int(b.monthly_discount), discountReason: b.discount_reason, exemptFee: b.exempt_fee === '1' });
  audit(req.school.id, req.user.id, 'eleve.inscription', { studentId: out.studentId });
  if (b.send_pin === '1' && out.guardianId) {
    const g = q.get('SELECT pin_hash FROM guardians WHERE id = ?', out.guardianId);
    if (!g.pin_hash) await services.issueParentPin(req.school, out.guardianId, req.user.id, res.locals.baseUrl);
  }
  auth.flash(req, 'success', `Élève inscrit (matricule ${out.matricule}).`);
  res.redirect(b.then_pay === '1' ? `/paiements/nouveau?inscription=${out.enrollmentId}` : `/eleves/${out.studentId}`);
}));

r.get('/eleves/:id', staff, act((req, res) => {
  const s = loadStudent(req);
  const guardians = q.all(`SELECT g.*, sg.is_primary FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id
    WHERE sg.student_id = ? ORDER BY sg.is_primary DESC`, s.id);
  const enrollments = q.all(`SELECT e.*, c.name AS class_name, y.label AS year_label FROM enrollments e
    JOIN classes c ON c.id = e.class_id JOIN school_years y ON y.id = e.school_year_id WHERE e.student_id = ? ORDER BY y.start_date DESC`, s.id);
  const current = enrollments.find((e) => e.school_year_id === req.year.id) || null;
  const acc = current ? finance.account(current.id) : null;
  const payments = q.all(`SELECT p.*, y.label AS year_label, u.name AS cashier FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
    JOIN school_years y ON y.id = e.school_year_id LEFT JOIN users u ON u.id = p.received_by WHERE e.student_id = ? ORDER BY p.paid_at DESC, p.id DESC`, s.id);
  const absences = q.all(`SELECT a.* FROM attendance a JOIN enrollments e ON e.id = a.enrollment_id WHERE e.student_id = ? ORDER BY a.day DESC LIMIT 30`, s.id);
  const messages = q.all('SELECT * FROM messages WHERE student_id = ? ORDER BY id DESC LIMIT 20', s.id);
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  const history = enrollments.map((e) => ({ ...e, acc: finance.account(e.id) }));
  res.render('school/students/show', { title: fmt.fullName(s), s, guardians, enrollments: history, current, acc, payments, absences, messages, classes });
}));

r.get('/eleves/:id/modifier', staff, act((req, res) => {
  const s = loadStudent(req);
  res.render('school/students/edit', { title: 'Modifier ' + fmt.fullName(s), s });
}));

r.post('/eleves/:id', staff, act((req, res) => {
  const s = loadStudent(req);
  const b = req.body;
  if (!b.first_name || !b.last_name) throw new services.UserError('Nom et prénom obligatoires.');
  q.run(`UPDATE students SET first_name=?, last_name=?, gender=?, birth_date=?, birth_place=?, address=?, previous_school=?, medical_notes=?, notes=? WHERE id=?`,
    b.first_name.trim(), b.last_name.trim(), b.gender || null, b.birth_date || null, b.birth_place || null, b.address || null, b.previous_school || null, b.medical_notes || null, b.notes || null, s.id);
  audit(req.school.id, req.user.id, 'eleve.modification', { studentId: s.id });
  auth.flash(req, 'success', 'Dossier mis à jour.');
  res.redirect(`/eleves/${s.id}`);
}));

r.post('/eleves/:id/tuteurs', staff, act((req, res) => {
  const s = loadStudent(req);
  const { id } = services.upsertGuardian(req.school.id, req.body);
  q.run('INSERT OR IGNORE INTO student_guardians (student_id, guardian_id, is_primary) VALUES (?,?,?)', s.id, id,
    q.get('SELECT COUNT(*) AS n FROM student_guardians WHERE student_id = ?', s.id).n ? 0 : 1);
  auth.flash(req, 'success', 'Parent / tuteur ajouté.');
  res.redirect(`/eleves/${s.id}`);
}));

r.post('/eleves/:id/tuteurs/:gid/principal', staff, act((req, res) => {
  const s = loadStudent(req);
  q.run('UPDATE student_guardians SET is_primary = (guardian_id = ?) WHERE student_id = ?', Number(req.params.gid), s.id);
  res.redirect(`/eleves/${s.id}`);
}));

r.post('/eleves/:id/tuteurs/:gid/retirer', staff, act((req, res) => {
  const s = loadStudent(req);
  q.run('DELETE FROM student_guardians WHERE student_id = ? AND guardian_id = ?', s.id, Number(req.params.gid));
  res.redirect(`/eleves/${s.id}`);
}));

r.post('/tuteurs/:gid', staff, act((req, res) => {
  const g = q.get('SELECT * FROM guardians WHERE id = ? AND school_id = ?', req.params.gid, req.school.id);
  if (!g) throw notFound();
  const b = req.body;
  const phone = fmt.phone(b.phone);
  if (!b.name || !phone) throw new services.UserError('Nom et téléphone obligatoires.');
  q.run('UPDATE guardians SET name=?, relation=?, phone=?, phone2=?, email=?, profession=?, channel=? WHERE id=?',
    b.name, b.relation || null, phone, fmt.phone(b.phone2) || null, b.email || null, b.profession || null, ['sms', 'whatsapp', 'aucun'].includes(b.channel) ? b.channel : 'sms', g.id);
  audit(req.school.id, req.user.id, 'parent.modification', { guardianId: g.id, oldPhone: g.phone, phone });
  auth.flash(req, 'success', 'Coordonnées du parent mises à jour.');
  res.redirect(req.get('referer') || '/eleves');
}));

r.post('/tuteurs/:gid/code', staff, act(async (req, res) => {
  const { msg } = await services.issueParentPin(req.school, Number(req.params.gid), req.user.id, res.locals.baseUrl);
  auth.flash(req, 'success', msg.status === 'a_envoyer'
    ? "Nouveau code généré. Envoyez-le au parent depuis l'historique des messages (bouton WhatsApp)."
    : "Nouveau code d'accès envoyé au parent.");
  res.redirect(req.get('referer') || '/eleves');
}));

r.post('/eleves/:id/reinscription', staff, act((req, res) => {
  const s = loadStudent(req);
  const b = req.body;
  const eid = services.enroll(req.school, { studentId: s.id, classId: Number(b.class_id), yearId: req.year.id, kind: 'reinscription',
    monthlyDiscount: fmt.int(b.monthly_discount), discountReason: b.discount_reason, exemptFee: b.exempt_fee === '1' });
  audit(req.school.id, req.user.id, 'eleve.reinscription', { studentId: s.id, enrollmentId: eid });
  auth.flash(req, 'success', `Réinscription enregistrée pour ${req.year.label}.`);
  res.redirect(`/eleves/${s.id}`);
}));

r.post('/inscriptions/:eid', staff, act((req, res) => {
  const e = q.get('SELECT * FROM enrollments WHERE id = ? AND school_id = ?', req.params.eid, req.school.id);
  if (!e) throw notFound();
  const b = req.body;
  const classId = Number(b.class_id) || e.class_id;
  if (classId !== e.class_id) {
    const c = services.getClass(req.school.id, classId);
    if (c.school_year_id !== e.school_year_id) throw new services.UserError("Classe d'une autre année scolaire.");
  }
  const status = ['actif', 'transfere', 'abandon'].includes(b.status) ? b.status : e.status;
  if (req.user.role !== 'directeur' && (fmt.int(b.monthly_discount) !== e.monthly_discount || (b.exempt_fee === '1' ? 1 : 0) !== e.exempt_enrollment_fee)) {
    throw new services.UserError('Seul le directeur peut accorder ou modifier une réduction.');
  }
  q.run('UPDATE enrollments SET class_id=?, status=?, monthly_discount=?, discount_reason=?, exempt_enrollment_fee=?, decision=? WHERE id=?',
    classId, status, Math.max(0, fmt.int(b.monthly_discount)), b.discount_reason || null, b.exempt_fee === '1' ? 1 : 0,
    ['admis', 'redouble', 'exclu'].includes(b.decision) ? b.decision : null, e.id);
  audit(req.school.id, req.user.id, 'inscription.modification', { enrollmentId: e.id, classId, status, monthlyDiscount: fmt.int(b.monthly_discount), before: { classId: e.class_id, status: e.status, monthlyDiscount: e.monthly_discount } });
  auth.flash(req, 'success', 'Inscription mise à jour.');
  res.redirect(`/eleves/${e.student_id}`);
}));

module.exports = r;
