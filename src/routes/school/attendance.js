'use strict';
const express = require('express');
const { q, audit } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const notify = require('../../lib/notify');
const { UserError } = require('../../lib/services');
const { act, notFound, ALL, STAFF } = require('./util');

const r = express.Router();
const all = auth.requireUser(...ALL);
const staff = auth.requireUser(...STAFF);

const isDate = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');

r.get('/presences', all, act((req, res) => {
  const day = isDate(req.query.date) ? req.query.date : fmt.today();
  const classes = q.all(`SELECT c.*, (SELECT COUNT(*) FROM attendance a JOIN enrollments e ON e.id = a.enrollment_id WHERE e.class_id = c.id AND a.day = ? AND a.status = 'absent') AS absents,
      (SELECT COUNT(*) FROM attendance a JOIN enrollments e ON e.id = a.enrollment_id WHERE e.class_id = c.id AND a.day = ? AND a.status = 'retard') AS retards
    FROM classes c WHERE c.school_id = ? AND c.school_year_id = ? ORDER BY c.name`, day, day, req.school.id, req.year.id);
  let c = null, students = [];
  if (req.query.classe) {
    c = q.get('SELECT * FROM classes WHERE id = ? AND school_id = ?', req.query.classe, req.school.id);
    if (!c) throw notFound();
    students = q.all(`SELECT e.id AS enrollment_id, s.id AS student_id, s.first_name, s.last_name, s.matricule, a.status, a.minutes, a.justified, a.reason, a.notified_at
      FROM enrollments e JOIN students s ON s.id = e.student_id LEFT JOIN attendance a ON a.enrollment_id = e.id AND a.day = ?
      WHERE e.class_id = ? AND e.status = 'actif' ORDER BY s.last_name, s.first_name`, day, c.id);
  }
  res.render('school/attendance/rollcall', { title: 'Appel et présences', day, classes, c, students });
}));

r.post('/presences', all, act(async (req, res) => {
  const b = req.body;
  const day = isDate(b.day) ? b.day : fmt.today();
  if (day > fmt.today()) throw new UserError("Impossible de faire l'appel pour une date future.");
  const c = q.get('SELECT * FROM classes WHERE id = ? AND school_id = ?', b.class_id, req.school.id);
  if (!c) throw notFound();
  const enrollments = q.all(`SELECT e.id, s.id AS student_id, s.first_name, s.last_name FROM enrollments e JOIN students s ON s.id = e.student_id
    WHERE e.class_id = ? AND e.status = 'actif'`, c.id);
  const toNotify = [];
  q.tx(() => {
    for (const e of enrollments) {
      const st = b[`st_${e.id}`];
      const prev = q.get('SELECT * FROM attendance WHERE enrollment_id = ? AND day = ?', e.id, day);
      if (st !== 'absent' && st !== 'retard') {
        if (prev) q.run('DELETE FROM attendance WHERE id = ?', prev.id);
        continue;
      }
      const minutes = st === 'retard' ? fmt.int(b[`min_${e.id}`]) || null : null;
      if (prev) {
        q.run('UPDATE attendance SET status = ?, minutes = ? WHERE id = ?', st, minutes, prev.id);
        if (prev.status !== st || !prev.notified_at) toNotify.push({ ...e, status: st, attId: prev.id });
      } else {
        const id = q.insert('INSERT INTO attendance (school_id, enrollment_id, day, status, minutes, recorded_by) VALUES (?,?,?,?,?,?)', req.school.id, e.id, day, st, minutes, req.user.id);
        toNotify.push({ ...e, status: st, attId: id });
      }
    }
  });
  let sent = 0;
  if (b.notify === '1') {
    for (const e of toNotify) {
      const g = notify.primaryGuardians(e.student_id)[0];
      if (!g) continue;
      const body = notify.render(notify.template(req.school, 'absence'), {
        ecole: req.school.name, parent: g.name, eleve: `${e.first_name} ${e.last_name}`, classe: c.name, date: fmt.date(day),
        statut: e.status === 'absent' ? 'absent(e)' : 'en retard',
      });
      await notify.send({ school: req.school, guardian: g, studentId: e.student_id, kind: 'absence', body, userId: req.user.id });
      q.run("UPDATE attendance SET notified_at = datetime('now') WHERE id = ?", e.attId);
      sent++;
    }
  }
  audit(req.school.id, req.user.id, 'appel', { classId: c.id, day });
  auth.flash(req, 'success', `Appel enregistré pour ${c.name} le ${fmt.date(day)}.` + (sent ? ` ${sent} parent(s) notifié(s).` : ''));
  res.redirect(`/presences?classe=${c.id}&date=${day}`);
}));

r.get('/presences/rapport', staff, act((req, res) => {
  const from = isDate(req.query.du) ? req.query.du : fmt.today().slice(0, 7) + '-01';
  const to = isDate(req.query.au) ? req.query.au : fmt.today();
  const params = [req.school.id, from, to];
  let extra = '';
  if (req.query.classe) { extra += ' AND e.class_id = ?'; params.push(Number(req.query.classe)); }
  if (req.query.justifie === '0') extra += ' AND a.justified = 0';
  const list = q.all(`SELECT a.*, s.id AS student_id, s.first_name, s.last_name, c.name AS class_name FROM attendance a
    JOIN enrollments e ON e.id = a.enrollment_id JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id
    WHERE a.school_id = ? AND a.day BETWEEN ? AND ? ${extra} ORDER BY a.day DESC, c.name, s.last_name`, ...params);
  const top = Object.values(list.filter((a) => a.status === 'absent').reduce((m, a) => {
    m[a.student_id] = m[a.student_id] || { student_id: a.student_id, name: `${a.last_name} ${a.first_name}`, class_name: a.class_name, count: 0, unjustified: 0 };
    m[a.student_id].count++;
    if (!a.justified) m[a.student_id].unjustified++;
    return m;
  }, {})).sort((x, y) => y.count - x.count).slice(0, 10);
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  res.render('school/attendance/report', { title: 'Suivi des absences', list, top, from, to, classes });
}));

r.post('/presences/:id/justifier', staff, act((req, res) => {
  const a = q.get('SELECT * FROM attendance WHERE id = ? AND school_id = ?', req.params.id, req.school.id);
  if (!a) throw notFound();
  q.run('UPDATE attendance SET justified = ?, reason = ? WHERE id = ?', req.body.justified === '0' ? 0 : 1, req.body.reason || null, a.id);
  auth.flash(req, 'success', 'Justificatif enregistré.');
  res.redirect(req.get('referer') || '/presences/rapport');
}));

// Absences et retards des enseignants
r.get('/presences/enseignants', staff, act((req, res) => {
  const teachers = q.all('SELECT * FROM teachers WHERE school_id = ? AND active = 1 ORDER BY last_name', req.school.id);
  const list = q.all(`SELECT a.*, t.first_name, t.last_name FROM teacher_absences a JOIN teachers t ON t.id = a.teacher_id
    WHERE a.school_id = ? ORDER BY a.day DESC LIMIT 200`, req.school.id);
  const summary = q.all(`SELECT t.id, t.first_name, t.last_name, SUM(a.status = 'absent') AS absences, SUM(a.status = 'retard') AS retards,
      SUM(a.justified = 0 AND a.status = 'absent') AS unjustified FROM teachers t JOIN teacher_absences a ON a.teacher_id = t.id
    WHERE t.school_id = ? GROUP BY t.id ORDER BY absences DESC`, req.school.id);
  res.render('school/attendance/teachers', { title: 'Absences des enseignants', teachers, list, summary });
}));

r.post('/presences/enseignants', staff, act((req, res) => {
  const b = req.body;
  if (b.delete_id) {
    q.run('DELETE FROM teacher_absences WHERE id = ? AND school_id = ?', Number(b.delete_id), req.school.id);
    return res.redirect('/presences/enseignants');
  }
  const t = q.get('SELECT * FROM teachers WHERE id = ? AND school_id = ?', b.teacher_id, req.school.id);
  if (!t || !isDate(b.day)) throw new UserError('Enseignant et date obligatoires.');
  q.insert('INSERT INTO teacher_absences (school_id, teacher_id, day, status, minutes, justified, reason, recorded_by) VALUES (?,?,?,?,?,?,?,?)',
    req.school.id, t.id, b.day, b.status === 'retard' ? 'retard' : 'absent', fmt.int(b.minutes) || null, b.justified === '1' ? 1 : 0, b.reason || null, req.user.id);
  auth.flash(req, 'success', 'Enregistré.');
  res.redirect('/presences/enseignants');
}));

module.exports = r;
