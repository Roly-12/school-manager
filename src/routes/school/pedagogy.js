'use strict';
const express = require('express');
const { q, audit } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const grades = require('../../lib/grades');
const { UserError } = require('../../lib/services');
const { act, notFound, ALL, STAFF } = require('./util');

const r = express.Router();
const all = auth.requireUser(...ALL);
const staff = auth.requireUser(...STAFF);
const director = auth.requireUser('directeur');

function term(req) {
  const t = Number(req.query.trimestre || req.body?.term || 1);
  return [1, 2, 3].includes(t) ? t : 1;
}

function loadClass(req, id) {
  const c = q.get('SELECT * FROM classes WHERE id = ? AND school_id = ?', id, req.school.id);
  if (!c) throw notFound();
  return c;
}

/** Un enseignant ne saisit que les notes de ses matières ; direction et secrétariat : toutes. */
function canGrade(req, subject) {
  if (['directeur', 'secretaire'].includes(req.user.role)) return true;
  return req.user.role === 'enseignant' && req.user.teacher_id && subject.teacher_id === req.user.teacher_id;
}

// ---------- Enseignants ----------
r.get('/enseignants', staff, act((req, res) => {
  const list = q.all(`SELECT t.*, (SELECT GROUP_CONCAT(c.name || ' : ' || s.name, ', ') FROM subjects s JOIN classes c ON c.id = s.class_id
      WHERE s.teacher_id = t.id AND c.school_year_id = ?) AS teaching,
      (SELECT COUNT(*) FROM teacher_absences a WHERE a.teacher_id = t.id AND a.status = 'absent') AS absences,
      (SELECT login FROM users u WHERE u.teacher_id = t.id) AS login
    FROM teachers t WHERE t.school_id = ? ORDER BY t.active DESC, t.last_name`, req.year.id, req.school.id);
  res.render('school/teachers/list', { title: 'Enseignants', list });
}));

r.get('/enseignants/nouveau', director, (req, res) => res.render('school/teachers/form', { title: 'Nouvel enseignant', t: {} }));
r.get('/enseignants/:id/modifier', director, act((req, res) => {
  const t = q.get('SELECT * FROM teachers WHERE id = ? AND school_id = ?', req.params.id, req.school.id);
  if (!t) throw notFound();
  res.render('school/teachers/form', { title: 'Modifier enseignant', t });
}));

function teacherFields(b) {
  if (!b.first_name || !b.last_name) throw new UserError('Nom et prénom obligatoires.');
  return [b.first_name.trim(), b.last_name.trim(), b.gender || null, fmt.phone(b.phone) || null, b.email || null, b.specialty || null, b.hired_at || null];
}

function createTeacherAccount(req, teacherId, b) {
  if (!b.password) return;
  if (b.password.length < 8) throw new UserError('Mot de passe : 8 caractères minimum.');
  const login = String(b.login || b.phone || '').includes('@') ? String(b.login).trim().toLowerCase() : fmt.phone(b.login || b.phone);
  if (!login) throw new UserError('Identifiant de connexion invalide.');
  const existing = q.get('SELECT * FROM users WHERE teacher_id = ?', teacherId);
  if (existing) {
    q.run('UPDATE users SET password_hash = ?, login = ? WHERE id = ?', require('../../lib/auth').hashPassword(b.password), login, existing.id);
  } else {
    if (q.get('SELECT 1 FROM users WHERE login = ?', login)) throw new UserError('Cet identifiant est déjà utilisé.');
    q.insert("INSERT INTO users (school_id, name, login, password_hash, role, teacher_id) VALUES (?,?,?,?, 'enseignant', ?)",
      req.school.id, `${b.first_name} ${b.last_name}`, login, auth.hashPassword(b.password), teacherId);
  }
}

r.post('/enseignants', director, act((req, res) => {
  const id = q.tx(() => {
    const tid = q.insert('INSERT INTO teachers (first_name, last_name, gender, phone, email, specialty, hired_at, school_id) VALUES (?,?,?,?,?,?,?,?)', ...teacherFields(req.body), req.school.id);
    createTeacherAccount(req, tid, req.body);
    return tid;
  });
  audit(req.school.id, req.user.id, 'enseignant.creation', { id });
  auth.flash(req, 'success', 'Enseignant ajouté.');
  res.redirect('/enseignants');
}));

r.post('/enseignants/:id', director, act((req, res) => {
  const t = q.get('SELECT * FROM teachers WHERE id = ? AND school_id = ?', req.params.id, req.school.id);
  if (!t) throw notFound();
  q.tx(() => {
    q.run('UPDATE teachers SET first_name=?, last_name=?, gender=?, phone=?, email=?, specialty=?, hired_at=?, active=? WHERE id=?', ...teacherFields(req.body), req.body.active === '0' ? 0 : 1, t.id);
    q.run('UPDATE users SET active = ? WHERE teacher_id = ?', req.body.active === '0' ? 0 : 1, t.id);
    createTeacherAccount(req, t.id, req.body);
  });
  auth.flash(req, 'success', 'Enseignant mis à jour.');
  res.redirect('/enseignants');
}));

// ---------- Emplois du temps ----------
r.get('/emploi-du-temps', all, act((req, res) => {
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  const teachers = q.all('SELECT * FROM teachers WHERE school_id = ? AND active = 1 ORDER BY last_name', req.school.id);
  let slots = [], target = null, mode = null;
  const tid = req.query.enseignant || (req.user.role === 'enseignant' && !req.query.classe ? req.user.teacher_id : null);
  if (req.query.classe) {
    target = loadClass(req, req.query.classe);
    mode = 'classe';
    slots = q.all(`SELECT tt.*, s.name AS subject, t.first_name AS t_first, t.last_name AS t_last FROM timetable tt LEFT JOIN subjects s ON s.id = tt.subject_id
      LEFT JOIN teachers t ON t.id = s.teacher_id WHERE tt.class_id = ? ORDER BY tt.day, tt.start_time`, target.id);
  } else if (tid) {
    target = q.get('SELECT * FROM teachers WHERE id = ? AND school_id = ?', tid, req.school.id);
    mode = 'enseignant';
    if (target) {
      slots = q.all(`SELECT tt.*, s.name AS subject, c.name AS class_name FROM timetable tt JOIN subjects s ON s.id = tt.subject_id
        JOIN classes c ON c.id = tt.class_id WHERE s.teacher_id = ? AND c.school_year_id = ? ORDER BY tt.day, tt.start_time`, target.id, req.year.id);
    }
  }
  const subjects = mode === 'classe' ? q.all('SELECT * FROM subjects WHERE class_id = ? ORDER BY name', target.id) : [];
  res.render('school/timetable', { title: 'Emplois du temps', classes, teachers, slots, target, mode, subjects });
}));

r.post('/emploi-du-temps', director, act((req, res) => {
  const b = req.body;
  const c = loadClass(req, b.class_id);
  if (b.delete_id) {
    q.run('DELETE FROM timetable WHERE id = ? AND class_id = ?', Number(b.delete_id), c.id);
  } else {
    const day = Number(b.day);
    if (!(day >= 1 && day <= 6) || !/^\d{2}:\d{2}$/.test(b.start_time || '') || !/^\d{2}:\d{2}$/.test(b.end_time || '') || b.end_time <= b.start_time) {
      throw new UserError('Jour ou horaires invalides.');
    }
    const subject = q.get('SELECT * FROM subjects WHERE id = ? AND class_id = ?', b.subject_id, c.id);
    if (!subject) throw new UserError('Choisissez une matière de la classe.');
    const clash = q.get('SELECT 1 FROM timetable WHERE class_id = ? AND day = ? AND start_time < ? AND end_time > ?', c.id, day, b.end_time, b.start_time);
    if (clash) throw new UserError('Ce créneau chevauche un cours existant de la classe.');
    if (subject.teacher_id) {
      const busy = q.get(`SELECT c.name FROM timetable tt JOIN subjects s ON s.id = tt.subject_id JOIN classes c ON c.id = tt.class_id
        WHERE s.teacher_id = ? AND tt.day = ? AND tt.start_time < ? AND tt.end_time > ? AND c.school_year_id = ?`, subject.teacher_id, day, b.end_time, b.start_time, c.school_year_id);
      if (busy) throw new UserError(`L'enseignant a déjà cours en ${busy.name} sur ce créneau.`);
    }
    q.insert('INSERT INTO timetable (school_id, class_id, day, start_time, end_time, subject_id, room) VALUES (?,?,?,?,?,?,?)', req.school.id, c.id, day, b.start_time, b.end_time, subject.id, b.room || null);
  }
  res.redirect(`/emploi-du-temps?classe=${c.id}`);
}));

// ---------- Notes ----------
r.get('/notes', all, act((req, res) => {
  let classes;
  if (req.user.role === 'enseignant') {
    classes = q.all(`SELECT DISTINCT c.* FROM classes c JOIN subjects s ON s.class_id = c.id WHERE c.school_id = ? AND c.school_year_id = ? AND s.teacher_id = ? ORDER BY c.name`,
      req.school.id, req.year.id, req.user.teacher_id || -1);
  } else {
    classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  }
  res.render('school/grades/index', { title: 'Notes', classes });
}));

r.get('/notes/classe/:id', all, act((req, res) => {
  const c = loadClass(req, req.params.id);
  const t = term(req);
  const subjects = q.all('SELECT s.*, t.first_name AS t_first, t.last_name AS t_last FROM subjects s LEFT JOIN teachers t ON t.id = s.teacher_id WHERE s.class_id = ? ORDER BY s.id', c.id)
    .filter((s) => canGrade(req, s) || req.user.role === 'comptable');
  const evals = q.all(`SELECT ev.*, (SELECT COUNT(*) FROM grades g WHERE g.evaluation_id = ev.id AND (g.score IS NOT NULL OR g.absent = 1)) AS filled
    FROM evaluations ev WHERE ev.class_id = ? AND ev.term = ? ORDER BY ev.held_on, ev.id`, c.id, t);
  const count = q.get("SELECT COUNT(*) AS n FROM enrollments WHERE class_id = ? AND status = 'actif'", c.id).n;
  res.render('school/grades/class', { title: `Notes — ${c.name}`, c, t, subjects, evals, count, KIND_LABELS: grades.KIND_LABELS });
}));

r.post('/notes/classe/:id/evaluations', all, act((req, res) => {
  const c = loadClass(req, req.params.id);
  const b = req.body;
  const subject = q.get('SELECT * FROM subjects WHERE id = ? AND class_id = ?', b.subject_id, c.id);
  if (!subject || !canGrade(req, subject)) throw new UserError("Vous ne pouvez pas créer d'évaluation pour cette matière.", 403);
  const kind = grades.KIND_WEIGHTS[b.kind] ? b.kind : 'devoir';
  const t = [1, 2, 3].includes(Number(b.term)) ? Number(b.term) : 1;
  const id = q.insert('INSERT INTO evaluations (school_id, class_id, subject_id, term, title, kind, weight, max_score, held_on) VALUES (?,?,?,?,?,?,?,?,?)',
    req.school.id, c.id, subject.id, t, b.title?.trim() || grades.KIND_LABELS[kind], kind, fmt.num(b.weight) || grades.KIND_WEIGHTS[kind], fmt.num(b.max_score) || 20, b.held_on || fmt.today());
  res.redirect(`/notes/evaluation/${id}`);
}));

function loadEval(req) {
  const ev = q.get(`SELECT ev.*, s.name AS subject_name, s.teacher_id, c.name AS class_name FROM evaluations ev JOIN subjects s ON s.id = ev.subject_id
    JOIN classes c ON c.id = ev.class_id WHERE ev.id = ? AND ev.school_id = ?`, req.params.id, req.school.id);
  if (!ev) throw notFound();
  return ev;
}

r.get('/notes/evaluation/:id', all, act((req, res) => {
  const ev = loadEval(req);
  const editable = canGrade(req, ev);
  const students = q.all(`SELECT e.id AS enrollment_id, s.first_name, s.last_name, s.matricule, g.score, g.absent FROM enrollments e
    JOIN students s ON s.id = e.student_id LEFT JOIN grades g ON g.enrollment_id = e.id AND g.evaluation_id = ?
    WHERE e.class_id = ? AND e.status = 'actif' ORDER BY s.last_name, s.first_name`, ev.id, ev.class_id);
  const scores = students.map((s) => s.score).filter((v) => v != null);
  const stats = scores.length ? { avg: fmt.round2(scores.reduce((a, b) => a + b, 0) / scores.length), min: Math.min(...scores), max: Math.max(...scores), above: scores.filter((v) => v >= ev.max_score / 2).length } : null;
  res.render('school/grades/evaluation', { title: `${ev.title} — ${ev.subject_name}`, ev, students, editable, stats, KIND_LABELS: grades.KIND_LABELS });
}));

r.post('/notes/evaluation/:id', all, act((req, res) => {
  const ev = loadEval(req);
  if (!canGrade(req, ev)) throw new UserError('Vous ne pouvez pas modifier ces notes.', 403);
  if (req.body.action === 'supprimer') {
    if (req.user.role !== 'directeur' && !canGrade(req, ev)) throw new UserError('Action non autorisée.', 403);
    q.tx(() => { q.run('DELETE FROM grades WHERE evaluation_id = ?', ev.id); q.run('DELETE FROM evaluations WHERE id = ?', ev.id); });
    audit(req.school.id, req.user.id, 'evaluation.suppression', { id: ev.id, title: ev.title });
    auth.flash(req, 'success', 'Évaluation supprimée.');
    return res.redirect(`/notes/classe/${ev.class_id}?trimestre=${ev.term}`);
  }
  const ids = new Set(q.all("SELECT id FROM enrollments WHERE class_id = ? AND status = 'actif'", ev.class_id).map((x) => x.id));
  const errors = [];
  q.tx(() => {
    for (const [k, v] of Object.entries(req.body)) {
      const m = /^score_(\d+)$/.exec(k);
      if (!m || !ids.has(Number(m[1]))) continue;
      const eid = Number(m[1]);
      const absent = req.body[`absent_${eid}`] === '1' ? 1 : 0;
      const score = absent ? null : fmt.num(v);
      if (score != null && (score < 0 || score > ev.max_score)) { errors.push(eid); continue; }
      q.run(`INSERT INTO grades (evaluation_id, enrollment_id, score, absent) VALUES (?,?,?,?)
        ON CONFLICT (evaluation_id, enrollment_id) DO UPDATE SET score = excluded.score, absent = excluded.absent`, ev.id, eid, score, absent);
    }
    q.run('UPDATE evaluations SET title = COALESCE(NULLIF(?, \'\'), title), held_on = COALESCE(NULLIF(?, \'\'), held_on) WHERE id = ?', req.body.title || '', req.body.held_on || '', ev.id);
  });
  audit(req.school.id, req.user.id, 'notes.saisie', { evaluationId: ev.id });
  auth.flash(req, errors.length ? 'error' : 'success', errors.length ? `${errors.length} note(s) hors barème ignorée(s) (0 à ${ev.max_score}).` : 'Notes enregistrées.');
  res.redirect(`/notes/evaluation/${ev.id}`);
}));

// ---------- Bulletins et résultats ----------
r.get('/bulletins/classe/:id', all, act((req, res) => {
  const c = loadClass(req, req.params.id);
  const t = term(req);
  const results = grades.termResults(c.id, t);
  res.render('school/grades/results', { title: `Résultats — ${c.name} — Trimestre ${t}`, c, t, results, rankLabel: grades.rankLabel });
}));

function bulletinData(req, c, t, enrollmentIds) {
  const results = grades.termResults(c.id, t);
  const yearRows = [1, 2, 3].filter((x) => x <= t).map((x) => (x === t ? results : grades.termResults(c.id, x)));
  const head = c.head_teacher_id ? q.get('SELECT * FROM teachers WHERE id = ?', c.head_teacher_id) : null;
  const rows = results.rows.filter((r) => !enrollmentIds || enrollmentIds.includes(r.enrollment_id)).map((row) => {
    const termAvgs = yearRows.map((res) => res.rows.find((x) => x.enrollment_id === row.enrollment_id)?.average ?? null);
    const valid = termAvgs.filter((v) => v != null);
    const absences = q.get("SELECT SUM(status = 'absent') AS abs, SUM(status = 'absent' AND justified = 1) AS just, SUM(status = 'retard') AS late FROM attendance WHERE enrollment_id = ?", row.enrollment_id);
    return { ...row, termAvgs, annual: t === 3 && valid.length ? fmt.round2(valid.reduce((a, b) => a + b, 0) / valid.length) : null, absences };
  });
  return { results, rows, head };
}

r.get('/bulletins/classe/:id/imprimer', all, act((req, res) => {
  const c = loadClass(req, req.params.id);
  const t = term(req);
  const only = req.query.inscription ? [Number(req.query.inscription)] : null;
  const data = bulletinData(req, c, t, only);
  if (!data.rows.length) throw notFound();
  res.render('print/bulletin', { title: `Bulletins ${c.name} T${t}`, c, t, ...data, mention: grades.mention, rankLabel: grades.rankLabel });
}));

module.exports = r;
