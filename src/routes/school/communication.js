'use strict';
const express = require('express');
const { q, audit } = require('../../db');
const auth = require('../../lib/auth');
const fmt = require('../../lib/format');
const notify = require('../../lib/notify');
const finance = require('../../lib/finance');
const { UserError } = require('../../lib/services');
const { act, STAFF } = require('./util');

const r = express.Router();
const staff = auth.requireUser(...STAFF);

r.get('/communication', staff, act((req, res) => {
  const where = ['m.school_id = ?'];
  const params = [req.school.id];
  if (req.query.statut) { where.push('m.status = ?'); params.push(req.query.statut); }
  if (req.query.type) { where.push('m.kind = ?'); params.push(req.query.type); }
  const list = q.all(`SELECT m.*, g.name AS guardian_name, s.first_name, s.last_name FROM messages m LEFT JOIN guardians g ON g.id = m.guardian_id
    LEFT JOIN students s ON s.id = m.student_id WHERE ${where.join(' AND ')} ORDER BY m.id DESC LIMIT 300`, ...params);
  const classes = q.all('SELECT * FROM classes WHERE school_id = ? AND school_year_id = ? ORDER BY name', req.school.id, req.year.id);
  const counts = q.get(`SELECT SUM(status IN ('envoye','journalise')) AS sent, SUM(status = 'a_envoyer') AS pending, SUM(status = 'echec') AS failed,
    SUM(substr(created_at,1,7) = ?) AS month FROM messages WHERE school_id = ?`, fmt.today().slice(0, 7), req.school.id);
  res.render('school/communication', { title: 'Communication avec les parents', list, classes, counts, waLink: notify.waLink });
}));

/** Destinataires : tous les parents, une classe ou les parents ayant des impayés. Un message par parent. */
function recipients(req, target) {
  let studentIds;
  if (target === 'impayes') {
    studentIds = finance.accounts(req.school.id, req.year.id).filter((a) => a.acc.overdue > 0).map((a) => a.student_id);
  } else {
    const cls = target.startsWith('classe:') ? Number(target.slice(7)) : null;
    studentIds = q.all(`SELECT student_id FROM enrollments WHERE school_id = ? AND school_year_id = ? AND status = 'actif' ${cls ? 'AND class_id = ?' : ''}`,
      ...[req.school.id, req.year.id, ...(cls ? [cls] : [])]).map((x) => x.student_id);
  }
  if (!studentIds.length) return [];
  const rows = q.all(`SELECT g.*, sg.student_id FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id
    WHERE sg.is_primary = 1 AND sg.student_id IN (${studentIds.map(() => '?').join(',')})`, ...studentIds);
  const seen = new Map();
  for (const g of rows) if (!seen.has(g.id)) seen.set(g.id, g);
  return [...seen.values()];
}

r.post('/communication', staff, act(async (req, res) => {
  const text = String(req.body.message || '').trim();
  if (text.length < 5) throw new UserError('Le message est trop court.');
  if (text.length > 600) throw new UserError('Message trop long (600 caractères maximum).');
  const list = recipients(req, String(req.body.target || 'tous'));
  if (!list.length) throw new UserError('Aucun parent destinataire.');
  const kind = req.body.kind === 'reunion' ? 'reunion' : 'info';
  let sent = 0, pending = 0, failed = 0;
  for (const g of list) {
    const body = notify.render(notify.template(req.school, 'reunion'), { ecole: req.school.name, message: text, parent: g.name });
    const m = await notify.send({ school: req.school, guardian: g, studentId: g.student_id, kind, body, userId: req.user.id });
    if (m.status === 'a_envoyer') pending++; else if (m.status === 'echec') failed++; else sent++;
  }
  audit(req.school.id, req.user.id, 'communication.envoi', { target: req.body.target, count: list.length });
  auth.flash(req, failed ? 'error' : 'success', `${list.length} parent(s) : ${sent} envoyé(s)` + (pending ? `, ${pending} à envoyer via WhatsApp` : '') + (failed ? `, ${failed} échec(s)` : '') + '.');
  res.redirect(pending ? '/communication?statut=a_envoyer' : '/communication');
}));

r.post('/communication/:id/envoye', staff, act((req, res) => {
  q.run("UPDATE messages SET status = 'envoye' WHERE id = ? AND school_id = ? AND status = 'a_envoyer'", req.params.id, req.school.id);
  res.redirect(req.get('referer') || '/communication');
}));

module.exports = r;
