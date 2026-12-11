'use strict';
const express = require('express');
const { q, audit } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const finance = require('../../lib/finance');
const { UserError } = require('../../lib/services');
const { act, notFound, ALL } = require('./util');

const r = express.Router();
const director = auth.requireUser('directeur');
const all = auth.requireUser(...ALL);

function loadClass(req) {
  const c = q.get('SELECT * FROM classes WHERE id = ? AND school_id = ?', req.params.id, req.school.id);
  if (!c) throw notFound();
  return c;
}

function classFields(b) {
  if (!b.name?.trim()) throw new UserError('Le nom de la classe est obligatoire.');
  return [b.name.trim(), b.level || null, fmt.int(b.capacity) || null, Math.max(0, fmt.int(b.enrollment_fee)), Math.max(0, fmt.int(b.monthly_fee)),
    Math.max(0, fmt.int(b.other_fee)), b.other_fee_label || null, Number(b.head_teacher_id) || null];
}

r.get('/classes', all, act((req, res) => {
  const classes = q.all(`SELECT c.*, t.first_name AS t_first, t.last_name AS t_last,
      (SELECT COUNT(*) FROM enrollments e WHERE e.class_id = c.id AND e.status = 'actif') AS count,
      (SELECT COUNT(*) FROM enrollments e JOIN students s ON s.id = e.student_id WHERE e.class_id = c.id AND e.status = 'actif' AND s.gender = 'F') AS girls
    FROM classes c LEFT JOIN teachers t ON t.id = c.head_teacher_id WHERE c.school_id = ? AND c.school_year_id = ? ORDER BY c.name`, req.school.id, req.year.id);
  res.render('school/classes/list', { title: 'Classes', classes });
}));

r.get('/classes/nouvelle', director, act((req, res) => {
  const teachers = q.all('SELECT * FROM teachers WHERE school_id = ? AND active = 1 ORDER BY last_name', req.school.id);
  res.render('school/classes/form', { title: 'Nouvelle classe', c: {}, teachers });
}));

r.post('/classes', director, act((req, res) => {
  const id = q.insert(`INSERT INTO classes (name, level, capacity, enrollment_fee, monthly_fee, other_fee, other_fee_label, head_teacher_id, school_id, school_year_id)
    VALUES (?,?,?,?,?,?,?,?,?,?)`, ...classFields(req.body), req.school.id, req.year.id);
  if (req.body.copy_from) {
    const src = q.get('SELECT id FROM classes WHERE id = ? AND school_id = ?', req.body.copy_from, req.school.id);
    if (src) q.run('INSERT INTO subjects (school_id, class_id, name, coefficient, teacher_id) SELECT school_id, ?, name, coefficient, teacher_id FROM subjects WHERE class_id = ?', id, src.id);
  }
  audit(req.school.id, req.user.id, 'classe.creation', { id, name: req.body.name });
  auth.flash(req, 'success', 'Classe créée.');
  res.redirect(`/classes/${id}`);
}));

r.get('/classes/:id', all, act((req, res) => {
  const c = loadClass(req);
  const accs = finance.accounts(req.school.id, c.school_year_id, { classId: c.id });
  const subjects = q.all('SELECT s.*, t.first_name AS t_first, t.last_name AS t_last FROM subjects s LEFT JOIN teachers t ON t.id = s.teacher_id WHERE s.class_id = ? ORDER BY s.id', c.id);
  const teachers = q.all('SELECT * FROM teachers WHERE school_id = ? AND active = 1 ORDER BY last_name', req.school.id);
  const head = c.head_teacher_id ? q.get('SELECT * FROM teachers WHERE id = ?', c.head_teacher_id) : null;
  const otherClasses = q.all('SELECT id, name FROM classes WHERE school_id = ? AND school_year_id = ? AND id <> ? ORDER BY name', req.school.id, c.school_year_id, c.id);
  res.render('school/classes/show', { title: `Classe ${c.name}`, c, accs, subjects, teachers, head, otherClasses });
}));

r.get('/classes/:id/modifier', director, act((req, res) => {
  const c = loadClass(req);
  const teachers = q.all('SELECT * FROM teachers WHERE school_id = ? AND active = 1 ORDER BY last_name', req.school.id);
  res.render('school/classes/form', { title: `Modifier ${c.name}`, c, teachers });
}));

r.post('/classes/:id', director, act((req, res) => {
  const c = loadClass(req);
  q.run('UPDATE classes SET name=?, level=?, capacity=?, enrollment_fee=?, monthly_fee=?, other_fee=?, other_fee_label=?, head_teacher_id=? WHERE id=?', ...classFields(req.body), c.id);
  audit(req.school.id, req.user.id, 'classe.modification', { id: c.id, monthly_fee: req.body.monthly_fee, before: c.monthly_fee });
  auth.flash(req, 'success', 'Classe mise à jour.');
  res.redirect(`/classes/${c.id}`);
}));

r.post('/classes/:id/supprimer', director, act((req, res) => {
  const c = loadClass(req);
  if (q.get('SELECT 1 FROM enrollments WHERE class_id = ?', c.id)) throw new UserError('Impossible : des élèves sont inscrits dans cette classe.');
  q.tx(() => {
    q.run('DELETE FROM timetable WHERE class_id = ?', c.id);
    q.run('DELETE FROM grades WHERE evaluation_id IN (SELECT id FROM evaluations WHERE class_id = ?)', c.id);
    q.run('DELETE FROM evaluations WHERE class_id = ?', c.id);
    q.run('DELETE FROM subjects WHERE class_id = ?', c.id);
    q.run('DELETE FROM classes WHERE id = ?', c.id);
  });
  audit(req.school.id, req.user.id, 'classe.suppression', { id: c.id, name: c.name });
  auth.flash(req, 'success', 'Classe supprimée.');
  res.redirect('/classes');
}));

// Matières (avec coefficient et enseignant)
r.post('/classes/:id/matieres', director, act((req, res) => {
  const c = loadClass(req);
  const b = req.body;
  if (b.copy_from) {
    const src = q.get('SELECT id FROM classes WHERE id = ? AND school_id = ?', b.copy_from, req.school.id);
    if (src) q.run('INSERT INTO subjects (school_id, class_id, name, coefficient, teacher_id) SELECT school_id, ?, name, coefficient, teacher_id FROM subjects WHERE class_id = ?', c.id, src.id);
  } else {
    if (!b.name?.trim()) throw new UserError('Nom de la matière obligatoire.');
    q.insert('INSERT INTO subjects (school_id, class_id, name, coefficient, teacher_id) VALUES (?,?,?,?,?)', req.school.id, c.id, b.name.trim(), fmt.num(b.coefficient) || 1, Number(b.teacher_id) || null);
  }
  res.redirect(`/classes/${c.id}#matieres`);
}));

r.post('/matieres/:sid', director, act((req, res) => {
  const s = q.get('SELECT * FROM subjects WHERE id = ? AND school_id = ?', req.params.sid, req.school.id);
  if (!s) throw notFound();
  if (req.body.action === 'supprimer') {
    if (q.get('SELECT 1 FROM evaluations WHERE subject_id = ?', s.id)) throw new UserError('Impossible : des notes existent pour cette matière.');
    q.run('DELETE FROM timetable WHERE subject_id = ?', s.id);
    q.run('DELETE FROM subjects WHERE id = ?', s.id);
  } else {
    q.run('UPDATE subjects SET name=?, coefficient=?, teacher_id=? WHERE id=?', req.body.name || s.name, fmt.num(req.body.coefficient) || 1, Number(req.body.teacher_id) || null, s.id);
  }
  res.redirect(`/classes/${s.class_id}#matieres`);
}));

module.exports = r;
