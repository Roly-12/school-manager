'use strict';
const express = require('express');
const { q } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const finance = require('../../lib/finance');
const grades = require('../../lib/grades');
const { act, notFound, ALL, STAFF, FIN } = require('./util');

const r = express.Router();
const staff = auth.requireUser(...STAFF);
const all = auth.requireUser(...ALL);

function enrollment(req) {
  const e = q.get(`SELECT e.*, s.*, e.id AS enrollment_id, s.id AS student_id, c.name AS class_name, c.level, y.label AS year_label, y.start_date
    FROM enrollments e JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id JOIN school_years y ON y.id = e.school_year_id
    WHERE e.id = ? AND e.school_id = ?`, req.params.id, req.school.id);
  if (!e) throw notFound();
  return e;
}

r.get('/documents', staff, act((req, res) => {
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  const needle = String(req.query.recherche || '').trim().toLowerCase();
  const results = needle ? q.all(`SELECT s.*, e.id AS enrollment_id, c.name AS class_name FROM students s
      JOIN enrollments e ON e.student_id = s.id AND e.school_year_id = ? JOIN classes c ON c.id = e.class_id
      WHERE s.school_id = ? AND (lower(s.first_name || ' ' || s.last_name) LIKE ? OR lower(s.last_name || ' ' || s.first_name) LIKE ? OR s.matricule LIKE ?) LIMIT 30`,
  req.year.id, req.school.id, `%${needle}%`, `%${needle}%`, `%${needle}%`) : [];
  res.render('school/documents', { title: 'Documents administratifs', classes, results, needle });
}));

r.get('/documents/certificat/:id', staff, act((req, res) => {
  const e = enrollment(req);
  res.render('print/certificate', { title: 'Certificat de scolarité', e, num: `${req.school.receipt_prefix}-CS-${e.matricule}-${fmt.today().replace(/-/g, '')}` });
}));

r.get('/documents/attestation-paiement/:id', staff, act((req, res) => {
  const e = enrollment(req);
  const acc = finance.account(e.enrollment_id);
  const payments = q.all("SELECT * FROM payments WHERE enrollment_id = ? AND status = 'valide' ORDER BY paid_at", e.enrollment_id);
  res.render('print/payment-attestation', { title: 'Attestation de paiement', e, acc, payments });
}));

r.get('/documents/fiche/:id', staff, act((req, res) => {
  const e = enrollment(req);
  const guardians = q.all('SELECT g.*, sg.is_primary FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id WHERE sg.student_id = ? ORDER BY sg.is_primary DESC', e.student_id);
  const acc = finance.account(e.enrollment_id);
  res.render('print/enrollment-form', { title: "Fiche d'inscription", e, guardians, acc });
}));

r.get('/documents/liste/:id', all, act((req, res) => {
  const c = q.get('SELECT c.*, t.first_name AS t_first, t.last_name AS t_last FROM classes c LEFT JOIN teachers t ON t.id = c.head_teacher_id WHERE c.id = ? AND c.school_id = ?', req.params.id, req.school.id);
  if (!c) throw notFound();
  const kind = ['simple', 'contacts', 'paiements', 'appel'].includes(req.query.type) ? req.query.type : 'simple';
  if (kind === 'paiements' && !['directeur', 'comptable', 'secretaire'].includes(req.user.role)) throw notFound();
  const accs = finance.accounts(req.school.id, c.school_year_id, { classId: c.id });
  const contacts = new Map(q.all(`SELECT sg.student_id, g.name, g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
    WHERE g.school_id = ? ORDER BY sg.is_primary ASC`, req.school.id).map((g) => [g.student_id, g]));
  const birth = new Map(q.all('SELECT s.id, s.birth_date FROM students s WHERE s.school_id = ?', req.school.id).map((s) => [s.id, s.birth_date]));
  res.render('print/class-list', { title: `Liste ${c.name}`, c, accs, contacts, birth, kind });
}));

// ---------- Rapports de direction ----------
r.get('/rapports', auth.requireUser(...FIN), act((req, res) => {
  const s = req.school, y = req.year;
  const accs = finance.accounts(s.id, y.id);
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', s.id, y.id);
  const t = [1, 2, 3].includes(Number(req.query.trimestre)) ? Number(req.query.trimestre) : 1;
  const byClass = classes.map((c) => {
    const list = accs.filter((a) => a.class_id === c.id);
    const sum = (f) => list.reduce((a, x) => a + f(x), 0);
    const res3 = grades.termResults(c.id, t);
    return {
      ...c, count: list.length, girls: list.filter((a) => a.gender === 'F').length, boys: list.filter((a) => a.gender === 'M').length,
      newOnes: list.filter((a) => a.kind === 'inscription').length,
      expected: sum((a) => a.acc.total), dueToDate: sum((a) => a.acc.dueToDate), paid: sum((a) => a.acc.paid), overdue: sum((a) => a.acc.overdue),
      late: list.filter((a) => a.acc.overdue > 0).length, classAverage: res3.stats.classAverage, passed: res3.stats.passed, graded: res3.stats.graded,
    };
  });
  const months = [];
  for (let i = 0; i < 12; i++) {
    const ym = fmt.addMonths(y.first_month, i - 1);
    if (`${ym}-01` > fmt.today()) break;
    const inc = q.get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE school_id = ? AND status = 'valide' AND substr(paid_at,1,7) = ?", s.id, ym).s;
    const exp = q.get('SELECT COALESCE(SUM(amount),0) AS s FROM expenses WHERE school_id = ? AND substr(spent_at,1,7) = ?', s.id, ym).s;
    months.push({ ym, label: fmt.monthLabel(ym), income: inc, expenses: exp });
  }
  const expCat = q.all('SELECT category, SUM(amount) AS total FROM expenses WHERE school_id = ? AND spent_at >= ? GROUP BY category ORDER BY total DESC', s.id, y.start_date.slice(0, 7) + '-01');
  const methods = q.all(`SELECT p.method, SUM(p.amount) AS total, COUNT(*) AS n FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
    WHERE p.school_id = ? AND e.school_year_id = ? AND p.status = 'valide' GROUP BY p.method ORDER BY total DESC`, s.id, y.id);
  const cancelled = q.get(`SELECT COUNT(*) AS n, COALESCE(SUM(amount),0) AS s FROM payments p JOIN enrollments e ON e.id = p.enrollment_id
    WHERE p.school_id = ? AND e.school_year_id = ? AND p.status = 'annule'`, s.id, y.id);
  const discounts = accs.filter((a) => a.monthly_discount > 0 || a.exempt_enrollment_fee).length;
  const left = q.all(`SELECT e.status, COUNT(*) AS n FROM enrollments e WHERE e.school_id = ? AND e.school_year_id = ? AND e.status <> 'actif' GROUP BY e.status`, s.id, y.id);
  res.render('school/reports', { title: 'Rapports de direction', byClass, months, expCat, methods, cancelled, discounts, left, t, print: req.query.imprimer === '1' });
}));

r.get('/journal', auth.requireUser('directeur'), act((req, res) => {
  const list = q.all(`SELECT a.*, u.name AS user_name FROM audit_log a LEFT JOIN users u ON u.id = a.user_id WHERE a.school_id = ? ORDER BY a.id DESC LIMIT 300`, req.school.id);
  res.render('school/audit', { title: "Journal d'activité", list });
}));

module.exports = r;
