'use strict';
const express = require('express');
const { q } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const finance = require('../../lib/finance');
const { act, ALL } = require('./util');

const r = express.Router();
// Toutes les pages ci-dessous : utilisateur d'un établissement, abonnement actif pour modifier.
r.use(auth.requireSchool, auth.requireActiveSubscription);

r.get('/tableau-de-bord', auth.requireUser(...ALL), act((req, res) => {
  const s = req.school, y = req.year;
  const t = fmt.today();
  const month = t.slice(0, 7);
  const accs = finance.accounts(s.id, y.id);
  const sum = (f) => accs.reduce((a, x) => a + f(x), 0);
  const paidQ = (from, to) => q.get(`SELECT COALESCE(SUM(amount),0) AS s, COUNT(*) AS n FROM payments
    WHERE school_id = ? AND status = 'valide' AND paid_at BETWEEN ? AND ?`, s.id, from, to);
  const months = [];
  for (let i = 5; i >= 0; i--) {
    const ym = fmt.addMonths(month, -i);
    months.push({ ym, label: fmt.monthLabel(ym).slice(0, 3) + ' ' + ym.slice(2, 4), total: paidQ(`${ym}-01`, `${ym}-31`).s });
  }
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', s.id, y.id).map((c) => {
    const list = accs.filter((a) => a.class_id === c.id);
    const due = list.reduce((a, x) => a + x.acc.dueToDate, 0);
    const late = list.reduce((a, x) => a + x.acc.overdue, 0);
    return { ...c, count: list.length, overdue: late, rate: due ? Math.round(((due - late) / due) * 100) : 100 };
  });
  const stats = {
    students: accs.length,
    girls: accs.filter((a) => a.gender === 'F').length,
    boys: accs.filter((a) => a.gender === 'M').length,
    today: paidQ(t, t),
    month: paidQ(`${month}-01`, `${month}-31`),
    expectedYear: sum((a) => a.acc.total),
    paidYear: sum((a) => a.acc.paid),
    dueToDate: sum((a) => a.acc.dueToDate),
    overdue: sum((a) => a.acc.overdue),
    lateStudents: accs.filter((a) => a.acc.overdue > 0).length,
    expensesMonth: q.get('SELECT COALESCE(SUM(amount),0) AS s FROM expenses WHERE school_id = ? AND spent_at BETWEEN ? AND ?', s.id, `${month}-01`, `${month}-31`).s,
    absentToday: q.get("SELECT COUNT(*) AS n FROM attendance WHERE school_id = ? AND day = ? AND status = 'absent'", s.id, t).n,
    lateToday: q.get("SELECT COUNT(*) AS n FROM attendance WHERE school_id = ? AND day = ? AND status = 'retard'", s.id, t).n,
    teachers: q.get('SELECT COUNT(*) AS n FROM teachers WHERE school_id = ? AND active = 1', s.id).n,
  };
  const recent = q.all(`SELECT p.*, s.first_name, s.last_name, c.name AS class_name FROM payments p
    JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id
    WHERE p.school_id = ? ORDER BY p.id DESC LIMIT 8`, s.id);
  const myClasses = req.user.role === 'enseignant' && req.user.teacher_id
    ? q.all(`SELECT DISTINCT c.* FROM classes c LEFT JOIN subjects sb ON sb.class_id = c.id
        WHERE c.school_id = ? AND c.school_year_id = ? AND (sb.teacher_id = ? OR c.head_teacher_id = ?) ORDER BY c.name`, s.id, y.id, req.user.teacher_id, req.user.teacher_id)
    : [];
  // Alertes de sécurité des 7 derniers jours (directeur uniquement)
  const securityAlerts = req.user.role === 'directeur'
    ? q.all(`SELECT action, details, created_at FROM audit_log WHERE school_id = ? AND action IN ('parent.code.blocage', 'connexion.blocage', '2fa.blocage')
        AND created_at >= datetime('now', '-7 days') ORDER BY id DESC LIMIT 5`, s.id).map((a) => ({ ...a, details: JSON.parse(a.details || '{}') }))
    : [];
  res.render('school/dashboard', { title: 'Tableau de bord', stats, months, classes, recent, myClasses, securityAlerts, twofaOff: req.user.role === 'directeur' && !req.user.totp_enabled, welcome: req.query.bienvenue });
}));

r.use(require('./students'));
r.use(require('./classes'));
r.use(require('./finance'));
r.use(require('./pedagogy'));
r.use(require('./attendance'));
r.use(require('./documents'));
r.use(require('./communication'));
r.use(require('./settings'));

module.exports = r;
