'use strict';
/** Portail parents : le parent voit lui-même ce qui a été payé, ce qui reste, les notes et les absences. */
const express = require('express');
const { q } = require('../db');
const auth = require('../lib/auth');
const fmt = require('../lib/format');
const finance = require('../lib/finance');
const grades = require('../lib/grades');

const r = express.Router();
const attempts = new Map();

r.get('/connexion', (req, res) => res.render('parent/login', { title: 'Espace parents', error: null, phone: '' }));

r.post('/connexion', (req, res) => {
  const phone = fmt.phone(req.body.phone);
  const key = req.ip + ':' + phone;
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60000);
  if (list.length >= 5) return res.status(429).render('parent/login', { title: 'Espace parents', error: 'Trop de tentatives. Réessayez dans 15 minutes.', phone: req.body.phone });
  const g = q.all('SELECT * FROM guardians WHERE phone = ? AND pin_hash IS NOT NULL', phone).find((x) => auth.verifyPassword(String(req.body.pin || '').trim(), x.pin_hash));
  if (!g) {
    list.push(now); attempts.set(key, list);
    return res.status(401).render('parent/login', { title: 'Espace parents', error: "Numéro ou code incorrect. Le code d'accès vous est remis par l'école.", phone: req.body.phone });
  }
  attempts.delete(key);
  auth.createSession(res, { guardianId: g.id });
  res.redirect('/parent');
});

r.post('/deconnexion', (req, res) => { auth.destroySession(req, res); res.redirect('/parent/connexion'); });

r.use(auth.requireGuardian);

function children(req) {
  return q.all(`SELECT s.*, e.id AS enrollment_id, c.name AS class_name, c.id AS class_id FROM students s JOIN student_guardians sg ON sg.student_id = s.id
    LEFT JOIN enrollments e ON e.student_id = s.id AND e.school_year_id = ? LEFT JOIN classes c ON c.id = e.class_id
    WHERE sg.guardian_id = ? ORDER BY s.first_name`, req.year?.id ?? -1, req.guardian.id);
}

r.get('/', (req, res) => {
  const kids = children(req).map((k) => ({ ...k, acc: k.enrollment_id ? finance.account(k.enrollment_id) : null }));
  res.render('parent/home', { title: 'Espace parents', kids });
});

r.get('/eleve/:id', (req, res) => {
  const k = children(req).find((x) => x.id === Number(req.params.id));
  if (!k) return res.status(404).render('public/error', { title: 'Page introuvable', message: 'Cet élève n\'est pas rattaché à votre compte.' });
  const acc = k.enrollment_id ? finance.account(k.enrollment_id) : null;
  const payments = q.all(`SELECT p.*, y.label AS year_label FROM payments p JOIN enrollments e ON e.id = p.enrollment_id JOIN school_years y ON y.id = e.school_year_id
    WHERE e.student_id = ? ORDER BY p.paid_at DESC, p.id DESC`, k.id);
  const absences = k.enrollment_id ? q.all('SELECT * FROM attendance WHERE enrollment_id = ? ORDER BY day DESC', k.enrollment_id) : [];
  const terms = [];
  if (k.class_id) {
    for (const t of [1, 2, 3]) {
      const res3 = grades.termResults(k.class_id, t);
      const row = res3.rows.find((x) => x.enrollment_id === k.enrollment_id);
      if (row && row.average != null) terms.push({ t, row, subjects: res3.subjects, count: res3.ranked.length, classAverage: res3.stats.classAverage });
    }
  }
  const slots = k.class_id ? q.all(`SELECT tt.*, s.name AS subject FROM timetable tt LEFT JOIN subjects s ON s.id = tt.subject_id WHERE tt.class_id = ? ORDER BY day, start_time`, k.class_id) : [];
  res.render('parent/child', { title: `${k.first_name} ${k.last_name}`, k, acc, payments, absences, terms, slots, rankLabel: grades.rankLabel });
});

module.exports = r;
