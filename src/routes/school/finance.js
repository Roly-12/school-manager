'use strict';
const express = require('express');
const QRCode = require('qrcode');
const { q, audit } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const finance = require('../../lib/finance');
const services = require('../../lib/services');
const { act, notFound, FIN, CASH } = require('./util');

const r = express.Router();
const cash = auth.requireUser(...CASH);
const fin = auth.requireUser(...FIN);
const director = auth.requireUser('directeur');

const EXPENSE_CATEGORIES = ['Salaires', 'Loyer', 'Électricité / eau', 'Fournitures', 'Entretien / réparations', 'Transport', 'Communication', 'Impôts et taxes', 'Événements', 'Autres'];

function period(req) {
  const t = fmt.today();
  const from = /^\d{4}-\d{2}-\d{2}$/.test(req.query.du || '') ? req.query.du : t;
  const to = /^\d{4}-\d{2}-\d{2}$/.test(req.query.au || '') ? req.query.au : from > t ? from : t;
  return { from, to };
}

function enrollmentInfo(schoolId, eid) {
  return q.get(`SELECT e.*, s.first_name, s.last_name, s.matricule, s.id AS student_id, c.name AS class_name, y.label AS year_label
    FROM enrollments e JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id JOIN school_years y ON y.id = e.school_year_id
    WHERE e.id = ? AND e.school_id = ?`, eid, schoolId);
}

r.get('/paiements', cash, act((req, res) => {
  const { from, to } = req.query.du || req.query.au ? period(req) : { from: fmt.today().slice(0, 7) + '-01', to: fmt.today() };
  const where = ['p.school_id = ?', 'p.paid_at BETWEEN ? AND ?'];
  const params = [req.school.id, from, to];
  if (req.query.mode && fmt.METHODS[req.query.mode]) { where.push('p.method = ?'); params.push(req.query.mode); }
  if (req.query.caissier) { where.push('p.received_by = ?'); params.push(Number(req.query.caissier)); }
  if (req.query.recu) { where.push('(p.receipt_no LIKE ? OR p.reference LIKE ?)'); params.push(`%${req.query.recu}%`, `%${req.query.recu}%`); }
  const list = q.all(`SELECT p.*, s.first_name, s.last_name, s.id AS student_id, c.name AS class_name, u.name AS cashier FROM payments p
    JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id
    LEFT JOIN users u ON u.id = p.received_by WHERE ${where.join(' AND ')} ORDER BY p.paid_at DESC, p.id DESC`, ...params);
  const cashiers = q.all('SELECT id, name FROM users WHERE school_id = ? ORDER BY name', req.school.id);
  const total = list.filter((p) => p.status === 'valide').reduce((a, p) => a + p.amount, 0);
  res.render('school/finance/payments', { title: 'Paiements', list, total, from, to, cashiers });
}));

r.get('/paiements/nouveau', cash, act((req, res) => {
  if (!req.query.inscription) {
    const needle = String(req.query.recherche || '').trim().toLowerCase();
    const results = needle
      ? finance.accounts(req.school.id, req.year.id).filter((a) => `${a.first_name} ${a.last_name} ${a.last_name} ${a.first_name} ${a.matricule}`.toLowerCase().includes(needle)).slice(0, 30)
      : [];
    return res.render('school/finance/payment-search', { title: 'Encaisser un paiement', results, needle });
  }
  const enr = enrollmentInfo(req.school.id, req.query.inscription);
  if (!enr) throw notFound();
  const acc = finance.account(enr.id);
  const guardian = q.get(`SELECT g.* FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id WHERE sg.student_id = ? ORDER BY sg.is_primary DESC LIMIT 1`, enr.student_id);
  res.render('school/finance/payment-form', { title: 'Encaisser un paiement', enr, acc, guardian });
}));

r.post('/paiements', cash, act(async (req, res) => {
  const b = req.body;
  const { payment, notifications } = await services.recordPayment(req.school, {
    enrollmentId: Number(b.enrollment_id), amount: b.amount, method: b.method, reference: b.reference, payerName: b.payer_name,
    payerPhone: b.payer_phone, paidAt: b.paid_at, note: b.note, userId: req.user.id,
  }, { notifyParent: b.notify !== '0', baseUrl: res.locals.baseUrl });
  const n = notifications[0];
  auth.flash(req, 'success', `Paiement enregistré — reçu ${payment.receipt_no}.` + (n ? (n.status === 'echec' ? " L'envoi du SMS au parent a échoué." : n.status === 'a_envoyer' ? ' Envoyez la confirmation au parent via WhatsApp (bouton ci-dessous).' : ' Le parent a été prévenu.') : ''));
  res.redirect(`/paiements/${payment.id}/recu${n && n.status === 'a_envoyer' ? `?msg=${n.id}` : ''}`);
}));

r.get('/paiements/:id/recu', cash, act(async (req, res) => {
  const p = q.get(`SELECT p.*, u.name AS cashier, cu.name AS canceller FROM payments p LEFT JOIN users u ON u.id = p.received_by
    LEFT JOIN users cu ON cu.id = p.cancelled_by WHERE p.id = ? AND p.school_id = ?`, req.params.id, req.school.id);
  if (!p) throw notFound();
  const enr = enrollmentInfo(req.school.id, p.enrollment_id);
  const acc = finance.account(enr.id);
  // Solde juste après ce paiement (paiements valides jusqu'à celui-ci inclus)
  const paidUpTo = q.get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE enrollment_id = ? AND status = 'valide' AND id <= ?", enr.id, p.id).s;
  const verifyUrl = `${res.locals.baseUrl}/v/${p.verify_code}`;
  const qr = await QRCode.toString(verifyUrl, { type: 'svg', margin: 0, width: 110 });
  const msg = req.query.msg ? q.get('SELECT * FROM messages WHERE id = ? AND school_id = ?', req.query.msg, req.school.id) : null;
  const { waLink } = require('../../lib/notify');
  res.render('print/receipt', { title: `Reçu ${p.receipt_no}`, p, enr, acc, balanceAfter: Math.max(0, acc.total - paidUpTo), verifyUrl, qr, msg, wa: msg ? waLink(msg.phone, msg.body) : null, ticket: req.query.format === 'ticket' });
}));

r.post('/paiements/:id/annuler', director, act((req, res) => {
  services.cancelPayment(req.school, Number(req.params.id), req.body.reason, req.user.id);
  auth.flash(req, 'success', 'Paiement annulé. Il reste visible dans l\'historique avec le motif.');
  res.redirect(`/paiements/${req.params.id}/recu`);
}));

// Impayés et rappels
r.get('/impayes', cash, act((req, res) => {
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  let list = finance.accounts(req.school.id, req.year.id, { classId: req.query.classe ? Number(req.query.classe) : undefined }).filter((a) => a.acc.overdue > 0);
  if (req.query.min) list = list.filter((a) => a.acc.overdueCount >= Number(req.query.min));
  list.sort((a, b) => b.acc.overdue - a.acc.overdue);
  const lastReminder = new Map(q.all("SELECT student_id, MAX(created_at) AS at FROM messages WHERE school_id = ? AND kind = 'rappel' GROUP BY student_id", req.school.id).map((m) => [m.student_id, m.at]));
  const phones = new Map(q.all(`SELECT sg.student_id, g.name, g.phone FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id
    WHERE g.school_id = ? ORDER BY sg.is_primary ASC`, req.school.id).map((g) => [g.student_id, g]));
  const total = list.reduce((s, a) => s + a.acc.overdue, 0);
  res.render('school/finance/arrears', { title: 'Impayés et rappels', list, classes, total, lastReminder, phones });
}));

r.post('/impayes/rappels', cash, act(async (req, res) => {
  let ids = [].concat(req.body.ids || []).map(Number).filter(Boolean);
  if (req.body.all === '1') ids = finance.accounts(req.school.id, req.year.id).filter((a) => a.acc.overdue > 0).map((a) => a.enrollment_id);
  if (!ids.length) throw new services.UserError('Sélectionnez au moins un élève.');
  let sent = 0, manual = 0, failed = 0;
  for (const id of ids) {
    for (const m of await services.sendReminder(req.school, id, req.user.id, res.locals.baseUrl)) {
      if (m.status === 'a_envoyer') manual++; else if (m.status === 'echec') failed++; else sent++;
    }
  }
  audit(req.school.id, req.user.id, 'rappels.envoi', { count: ids.length });
  auth.flash(req, failed ? 'error' : 'success', `${sent} rappel(s) envoyé(s)` + (manual ? `, ${manual} à envoyer via WhatsApp depuis l'historique` : '') + (failed ? `, ${failed} échec(s)` : '') + '.');
  res.redirect(manual ? '/communication?statut=a_envoyer' : '/impayes');
}));

r.post('/inscriptions/:eid/rappel', cash, act(async (req, res) => {
  const out = await services.sendReminder(req.school, Number(req.params.eid), req.user.id, res.locals.baseUrl);
  const m = out[0];
  if (!m) auth.flash(req, 'error', 'Aucun rappel : pas de solde dû ou pas de parent enregistré.');
  else if (m.status === 'a_envoyer') return res.redirect(m.wa);
  else auth.flash(req, m.status === 'echec' ? 'error' : 'success', m.status === 'echec' ? `Échec de l'envoi : ${m.error}` : 'Rappel envoyé au parent.');
  res.redirect(req.get('referer') || '/impayes');
}));

// Rapport de caisse
r.get('/caisse', fin, act((req, res) => {
  const { from, to } = period(req);
  const payments = q.all(`SELECT p.*, s.first_name, s.last_name, c.name AS class_name, u.name AS cashier FROM payments p
    JOIN enrollments e ON e.id = p.enrollment_id JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id
    LEFT JOIN users u ON u.id = p.received_by WHERE p.school_id = ? AND p.paid_at BETWEEN ? AND ? ORDER BY p.paid_at, p.id`, req.school.id, from, to);
  const valid = payments.filter((p) => p.status === 'valide');
  const group = (key, label) => Object.values(valid.reduce((m, p) => {
    const k = p[key] ?? '—';
    m[k] = m[k] || { label: label(p), count: 0, total: 0 };
    m[k].count++; m[k].total += p.amount;
    return m;
  }, {}));
  const expenses = q.all('SELECT e.*, u.name AS recorder FROM expenses e LEFT JOIN users u ON u.id = e.recorded_by WHERE e.school_id = ? AND e.spent_at BETWEEN ? AND ? ORDER BY e.spent_at', req.school.id, from, to);
  const income = valid.reduce((a, p) => a + p.amount, 0);
  const spent = expenses.reduce((a, e) => a + e.amount, 0);
  const cashIn = valid.filter((p) => p.method === 'especes').reduce((a, p) => a + p.amount, 0);
  res.render('school/finance/cash', {
    title: 'Rapport de caisse', from, to, payments, valid, cancelled: payments.filter((p) => p.status === 'annule'),
    byMethod: group('method', (p) => fmt.METHODS[p.method]), byCashier: group('received_by', (p) => p.cashier || '—'),
    byClass: group('class_name', (p) => p.class_name), expenses, income, spent, cashIn,
    cashExpenses: spent, print: req.query.imprimer === '1',
  });
}));

// Dépenses
r.get('/depenses', fin, act((req, res) => {
  const { from, to } = req.query.du || req.query.au ? period(req) : { from: fmt.today().slice(0, 7) + '-01', to: fmt.today() };
  const list = q.all('SELECT e.*, u.name AS recorder FROM expenses e LEFT JOIN users u ON u.id = e.recorded_by WHERE e.school_id = ? AND e.spent_at BETWEEN ? AND ? ORDER BY e.spent_at DESC, e.id DESC', req.school.id, from, to);
  const byCat = q.all('SELECT category, SUM(amount) AS total FROM expenses WHERE school_id = ? AND spent_at BETWEEN ? AND ? GROUP BY category ORDER BY total DESC', req.school.id, from, to);
  res.render('school/finance/expenses', { title: 'Dépenses', list, byCat, from, to, categories: EXPENSE_CATEGORIES, total: list.reduce((a, e) => a + e.amount, 0) });
}));

r.post('/depenses', fin, act((req, res) => {
  const b = req.body;
  const amount = fmt.int(b.amount);
  if (amount <= 0 || !b.category) throw new services.UserError('Catégorie et montant obligatoires.');
  const id = q.insert('INSERT INTO expenses (school_id, category, amount, spent_at, beneficiary, description, recorded_by) VALUES (?,?,?,?,?,?,?)',
    req.school.id, b.category, amount, b.spent_at || fmt.today(), b.beneficiary || null, b.description || null, req.user.id);
  audit(req.school.id, req.user.id, 'depense.creation', { id, amount, category: b.category });
  auth.flash(req, 'success', 'Dépense enregistrée.');
  res.redirect('/depenses');
}));

r.post('/depenses/:id/supprimer', director, act((req, res) => {
  const e = q.get('SELECT * FROM expenses WHERE id = ? AND school_id = ?', req.params.id, req.school.id);
  if (!e) throw notFound();
  q.run('DELETE FROM expenses WHERE id = ?', e.id);
  audit(req.school.id, req.user.id, 'depense.suppression', e);
  auth.flash(req, 'success', 'Dépense supprimée.');
  res.redirect('/depenses');
}));

module.exports = r;
