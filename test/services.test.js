'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { db, services, makeSchool } = require('./helpers');
const finance = require('../src/lib/finance');
const grades = require('../src/lib/grades');
const plans = require('../src/lib/plans');

function addStudent(ctx, name = 'Grâce', phone = '06 111 22 33') {
  return services.createStudent(ctx.school, ctx.year, { first_name: name, last_name: 'MBEMBA', gender: 'F' },
    { name: 'Jean MBEMBA', phone }, { classId: ctx.classId });
}

test('inscription : matricule automatique et parent partagé entre frères et sœurs', () => {
  const ctx = makeSchool();
  const a = addStudent(ctx, 'Grâce');
  const b = addStudent(ctx, 'Christ');
  assert.match(a.matricule, /^\d{6}$/);
  assert.notEqual(a.matricule, b.matricule);
  assert.equal(a.guardianId, b.guardianId);
  assert.throws(() => services.enroll(ctx.school, { studentId: a.studentId, classId: ctx.classId, yearId: ctx.year.id }), /déjà inscrit/);
});

test('paiement : reçus numérotés, solde, confirmation au parent', async () => {
  const ctx = makeSchool();
  const s = addStudent(ctx);
  const r1 = await services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: '30 000', method: 'especes' }, { baseUrl: 'http://x' });
  const r2 = await services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: 15000, method: 'mtn_momo', reference: 'MP1' });
  assert.match(r1.payment.receipt_no, /-\d{2}-00001$/);
  assert.match(r2.payment.receipt_no, /-\d{2}-00002$/);
  assert.equal(r2.account.paid, 45000);
  assert.equal(r2.account.balance, 20000 + 25000 * 10 - 45000);
  const msg = r1.notifications[0];
  assert.ok(msg, 'le parent est notifié');
  const body = db.q.get('SELECT body FROM messages WHERE id = ?', msg.id).body;
  assert.match(body, /30 000 FCFA/);
  assert.match(body, /Reste à payer/);
  assert.match(body, new RegExp(r1.payment.verify_code));
});

test('paiement : refus des montants excessifs, des doublons de référence et sans référence Mobile Money', async () => {
  const ctx = makeSchool();
  const s = addStudent(ctx);
  await assert.rejects(services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: 999999, method: 'especes' }), /dépasse le reste/);
  await assert.rejects(services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: 1000, method: 'airtel_money' }), /référence/);
  await services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: 1000, method: 'airtel_money', reference: 'AM-77' });
  await assert.rejects(services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: 1000, method: 'airtel_money', reference: 'AM-77' }), /doublon/);
});

test('annulation : motif obligatoire, le paiement ne compte plus mais reste visible', async () => {
  const ctx = makeSchool();
  const s = addStudent(ctx);
  const { payment } = await services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: 20000, method: 'especes' });
  assert.throws(() => services.cancelPayment(ctx.school, payment.id, '', 1), /motif/);
  services.cancelPayment(ctx.school, payment.id, 'Erreur de saisie', 1);
  assert.equal(finance.account(s.enrollmentId).paid, 0);
  assert.equal(db.q.get('SELECT status FROM payments WHERE id = ?', payment.id).status, 'annule');
  assert.ok(db.q.get("SELECT 1 FROM audit_log WHERE action = 'paiement.annulation'"));
});

test('un établissement ne peut pas encaisser pour l\'élève d\'un autre', async () => {
  const a = makeSchool('École A');
  const b = makeSchool('École B');
  const s = addStudent(a);
  await assert.rejects(services.recordPayment(b.school, { enrollmentId: s.enrollmentId, amount: 1000, method: 'especes' }), /introuvable/);
});

test('limite d\'élèves de la formule', () => {
  const ctx = makeSchool();
  const saved = plans.PLANS.essentiel.maxStudents;
  plans.PLANS.essentiel.maxStudents = 1;
  try {
    addStudent(ctx, 'Un', '06 000 00 01');
    assert.throws(() => addStudent(ctx, 'Deux', '06 000 00 02'), /limitée à 1 élèves/);
  } finally {
    plans.PLANS.essentiel.maxStudents = saved;
  }
});

test('rappel personnalisé : mois en retard et reste à payer', async () => {
  const ctx = makeSchool();
  db.q.run("UPDATE school_years SET start_date = '2025-09-01', first_month = '2025-09' WHERE id = ?", ctx.year.id);
  const s = addStudent(ctx);
  const [m] = await services.sendReminder(ctx.school, s.enrollmentId, 1);
  const body = db.q.get('SELECT body FROM messages WHERE id = ?', m.id).body;
  assert.match(body, /Septembre 2025/);
  assert.match(body, /270 000 FCFA/);
});

test('moyennes pondérées, coefficients et rangs', () => {
  const ctx = makeSchool();
  const s1 = addStudent(ctx, 'A', '06 000 00 11');
  const s2 = addStudent(ctx, 'B', '06 000 00 12');
  const fr = db.q.insert('INSERT INTO subjects (school_id, class_id, name, coefficient) VALUES (?,?,?,3)', ctx.school.id, ctx.classId, 'Français');
  const ma = db.q.insert('INSERT INTO subjects (school_id, class_id, name, coefficient) VALUES (?,?,?,1)', ctx.school.id, ctx.classId, 'Maths');
  const ev = (sub, weight, max) => db.q.insert('INSERT INTO evaluations (school_id, class_id, subject_id, term, title, weight, max_score) VALUES (?,?,?,1,?,?,?)', ctx.school.id, ctx.classId, sub, 'x', weight, max);
  const d1 = ev(fr, 1, 20), c1 = ev(fr, 2, 20), m1 = ev(ma, 1, 10);
  const g = (e, en, v) => db.q.run('INSERT INTO grades (evaluation_id, enrollment_id, score) VALUES (?,?,?)', e, en, v);
  g(d1, s1.enrollmentId, 10); g(c1, s1.enrollmentId, 16); g(m1, s1.enrollmentId, 5); // FR = (10+32)/3 = 14 ; MA = 10
  g(d1, s2.enrollmentId, 8); g(c1, s2.enrollmentId, 8); g(m1, s2.enrollmentId, 10); // FR = 8 ; MA = 20
  const r = grades.termResults(ctx.classId, 1);
  const a = r.rows.find((x) => x.enrollment_id === s1.enrollmentId);
  const b = r.rows.find((x) => x.enrollment_id === s2.enrollmentId);
  assert.equal(a.subjects[fr], 14);
  assert.equal(a.average, 13); // (14*3 + 10) / 4
  assert.equal(b.average, 11); // (8*3 + 20) / 4
  assert.equal(a.rank, 1);
  assert.equal(b.rank, 2);
});
