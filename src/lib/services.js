'use strict';
/** Opérations métier partagées par les routes, le jeu de démonstration et les tests. */
const { q, audit } = require('../db');
const auth = require('./auth');
const fmt = require('./format');
const finance = require('./finance');
const notify = require('./notify');
const plans = require('./plans');

class UserError extends Error {
  constructor(msg, status = 400) { super(msg); this.status = status; this.expose = true; }
}

function slugify(s) {
  return String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'ecole';
}

function defaultYear(todayStr = fmt.today()) {
  const [y, m] = todayStr.split('-').map(Number);
  const start = m >= 8 ? y : y - 1;
  return { label: `${start}-${start + 1}`, start_date: `${start}-09-01`, first_month: `${start}-09`, months_count: 10, due_day: 5 };
}

function createSchool({ name, city, phone, email, adminName, login, password, plan = 'essentiel' }) {
  if (!name || !adminName || !login || !password) throw new UserError('Tous les champs obligatoires doivent être remplis.');
  if (String(password).length < 8) throw new UserError('Le mot de passe doit contenir au moins 8 caractères.');
  const normLogin = String(login).includes('@') ? String(login).trim().toLowerCase() : fmt.phone(login);
  if (!normLogin) throw new UserError('Identifiant invalide (e-mail ou numéro de téléphone).');
  if (q.get('SELECT 1 FROM users WHERE login = ?', normLogin)) throw new UserError('Cet identifiant est déjà utilisé.');
  return q.tx(() => {
    let slug = slugify(name);
    if (q.get('SELECT 1 FROM schools WHERE slug = ?', slug)) slug = `${slug}-${auth.randomCode(4).toLowerCase()}`;
    const ends = new Date(Date.now() + plans.TRIAL_DAYS * 86400000).toISOString().slice(0, 10);
    const prefix = slug.replace(/-/g, '').slice(0, 4).toUpperCase() || 'REC';
    const schoolId = q.insert(`INSERT INTO schools (name, slug, city, phone, email, plan, subscription_status, subscription_ends_at, receipt_prefix)
      VALUES (?,?,?,?,?,?,'essai',?,?)`, name.trim(), slug, city || null, fmt.phone(phone) || null, email || null, plan, ends, prefix);
    const y = defaultYear();
    q.insert('INSERT INTO school_years (school_id, label, start_date, first_month, months_count, due_day, is_current) VALUES (?,?,?,?,?,?,1)',
      schoolId, y.label, y.start_date, y.first_month, y.months_count, y.due_day);
    // Téléphone du directeur (mot de passe oublié) : celui de l'identifiant, sinon celui de l'école
    const userPhone = normLogin.startsWith('+') ? normLogin : fmt.phone(phone) || null;
    const userId = q.insert("INSERT INTO users (school_id, name, login, password_hash, role, phone) VALUES (?,?,?,?, 'directeur', ?)",
      schoolId, adminName.trim(), normLogin, auth.hashPassword(password), userPhone);
    audit(schoolId, userId, 'ecole.creation', { name });
    return { schoolId, userId };
  });
}

function nextMatricule(schoolId, year) {
  const prefix = year.label.slice(2, 4);
  const n = q.get('SELECT COUNT(*) AS n FROM students WHERE school_id = ?', schoolId).n;
  for (let i = n + 1; ; i++) {
    const m = `${prefix}${String(i).padStart(4, '0')}`;
    if (!q.get('SELECT 1 FROM students WHERE school_id = ? AND matricule = ?', schoolId, m)) return m;
  }
}

function activeCount(schoolId, yearId) {
  return q.get("SELECT COUNT(*) AS n FROM enrollments WHERE school_id = ? AND school_year_id = ? AND status = 'actif'", schoolId, yearId).n;
}

function checkPlanLimit(school, yearId) {
  const p = plans.plan(school.plan);
  if (activeCount(school.id, yearId) >= p.maxStudents) {
    throw new UserError(`Votre formule ${p.name} est limitée à ${p.maxStudents} élèves. Passez à une formule supérieure pour inscrire plus d'élèves.`);
  }
}

function getClass(schoolId, classId) {
  const c = q.get('SELECT * FROM classes WHERE id = ? AND school_id = ?', classId, schoolId);
  if (!c) throw new UserError('Classe introuvable.', 404);
  return c;
}

function enroll(school, { studentId, classId, yearId, kind = 'inscription', monthlyDiscount = 0, discountReason = null, exemptFee = 0 }) {
  const cls = getClass(school.id, classId);
  if (cls.school_year_id !== yearId) throw new UserError("La classe choisie n'appartient pas à cette année scolaire.");
  if (q.get('SELECT 1 FROM enrollments WHERE student_id = ? AND school_year_id = ?', studentId, yearId)) {
    throw new UserError('Cet élève est déjà inscrit pour cette année scolaire.');
  }
  checkPlanLimit(school, yearId);
  if (cls.capacity) {
    const n = q.get("SELECT COUNT(*) AS n FROM enrollments WHERE class_id = ? AND status = 'actif'", classId).n;
    if (n >= cls.capacity) throw new UserError(`La classe ${cls.name} est complète (${cls.capacity} places).`);
  }
  return q.insert(`INSERT INTO enrollments (school_id, student_id, class_id, school_year_id, kind, monthly_discount, discount_reason, exempt_enrollment_fee)
    VALUES (?,?,?,?,?,?,?,?)`, school.id, studentId, classId, yearId, kind, Math.max(0, monthlyDiscount | 0), discountReason || null, exemptFee ? 1 : 0);
}

/** Retrouve ou crée un parent (même téléphone dans le même établissement = même parent). */
function upsertGuardian(schoolId, g) {
  const phone = fmt.phone(g.phone);
  if (!g.name || !phone) throw new UserError('Nom et téléphone du parent obligatoires (le téléphone sert aux rappels).');
  const existing = q.get('SELECT * FROM guardians WHERE school_id = ? AND phone = ?', schoolId, phone);
  if (existing) return { id: existing.id, created: false };
  const id = q.insert('INSERT INTO guardians (school_id, name, relation, phone, phone2, email, profession, channel) VALUES (?,?,?,?,?,?,?,?)',
    schoolId, g.name.trim(), g.relation || null, phone, fmt.phone(g.phone2) || null, g.email || null, g.profession || null,
    ['sms', 'whatsapp', 'aucun'].includes(g.channel) ? g.channel : 'sms');
  return { id, created: true };
}

function createStudent(school, year, s, guardian, enrollment) {
  if (!s.first_name || !s.last_name) throw new UserError("Nom et prénom de l'élève obligatoires.");
  return q.tx(() => {
    const matricule = s.matricule?.trim() || nextMatricule(school.id, year);
    if (q.get('SELECT 1 FROM students WHERE school_id = ? AND matricule = ?', school.id, matricule)) throw new UserError('Ce matricule existe déjà.');
    const studentId = q.insert(`INSERT INTO students (school_id, matricule, first_name, last_name, gender, birth_date, birth_place, address, previous_school, medical_notes, notes)
      VALUES (?,?,?,?,?,?,?,?,?,?,?)`, school.id, matricule, s.first_name.trim(), s.last_name.trim(), s.gender || null, s.birth_date || null,
      s.birth_place || null, s.address || null, s.previous_school || null, s.medical_notes || null, s.notes || null);
    let guardianId = null;
    if (guardian) {
      guardianId = upsertGuardian(school.id, guardian).id;
      q.run('INSERT INTO student_guardians (student_id, guardian_id, is_primary) VALUES (?,?,1)', studentId, guardianId);
    }
    const enrollmentId = enroll(school, { ...enrollment, studentId, yearId: year.id });
    return { studentId, guardianId, enrollmentId, matricule };
  });
}

function receiptNo(school, seq, paidAt) {
  return `${school.receipt_prefix}-${paidAt.slice(2, 4)}-${String(seq).padStart(5, '0')}`;
}

/** Enregistre un paiement (acompte ou solde), génère le reçu et prévient le parent. */
async function recordPayment(school, { enrollmentId, amount, method, reference, payerName, payerPhone, paidAt, note, userId }, { notifyParent = true, baseUrl = '' } = {}) {
  amount = fmt.int(amount);
  if (amount <= 0) throw new UserError('Montant invalide.');
  if (!fmt.METHODS[method]) throw new UserError('Mode de paiement invalide.');
  if (method !== 'especes' && !reference) throw new UserError('La référence de transaction est obligatoire pour un paiement Mobile Money, virement ou chèque.');
  const enr = q.get(`SELECT e.*, s.first_name, s.last_name, c.name AS class_name FROM enrollments e
    JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id WHERE e.id = ? AND e.school_id = ?`, enrollmentId, school.id);
  if (!enr) throw new UserError('Inscription introuvable.', 404);
  const date = paidAt || fmt.today();
  if (date > fmt.today()) throw new UserError('La date de paiement ne peut pas être dans le futur.');
  if (reference && q.get("SELECT 1 FROM payments WHERE school_id = ? AND method = ? AND reference = ? AND status = 'valide'", school.id, method, reference.trim())) {
    throw new UserError('Cette référence de transaction a déjà été enregistrée (doublon).');
  }
  const payment = q.tx(() => {
    const before = finance.account(enrollmentId);
    if (amount > before.balance) throw new UserError(`Le montant dépasse le reste à payer (${fmt.money(before.balance)}).`);
    q.run('UPDATE schools SET receipt_seq = receipt_seq + 1 WHERE id = ?', school.id);
    const seq = q.get('SELECT receipt_seq FROM schools WHERE id = ?', school.id).receipt_seq;
    const rno = receiptNo(school, seq, date);
    let code;
    do { code = auth.randomCode(8); } while (q.get('SELECT 1 FROM payments WHERE verify_code = ?', code));
    const id = q.insert(`INSERT INTO payments (school_id, enrollment_id, amount, method, reference, payer_name, payer_phone, paid_at, receipt_no, verify_code, received_by, note)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`, school.id, enrollmentId, amount, method, reference?.trim() || null, payerName || null,
      fmt.phone(payerPhone) || null, date, rno, code, userId || null, note || null);
    audit(school.id, userId, 'paiement.creation', { id, receipt: rno, amount, enrollmentId });
    return q.get('SELECT * FROM payments WHERE id = ?', id);
  });
  const after = finance.account(enrollmentId);
  const notifications = [];
  if (notifyParent) {
    for (const g of notify.primaryGuardians(enr.student_id).slice(0, 1)) {
      const body = notify.render(notify.template(school, 'paiement'), {
        ecole: school.name, parent: g.name, eleve: `${enr.first_name} ${enr.last_name}`, classe: enr.class_name,
        montant: fmt.money(amount), date: fmt.date(date), recu: payment.receipt_no, reste: fmt.money(after.balance),
        lien: `${baseUrl}/v/${payment.verify_code}`,
      });
      notifications.push(await notify.send({ school, guardian: g, studentId: enr.student_id, kind: 'paiement', body, userId }));
    }
  }
  return { payment, account: after, notifications };
}

function cancelPayment(school, paymentId, reason, userId) {
  if (!reason || reason.trim().length < 5) throw new UserError("Indiquez le motif de l'annulation (5 caractères minimum).");
  const p = q.get('SELECT * FROM payments WHERE id = ? AND school_id = ?', paymentId, school.id);
  if (!p) throw new UserError('Paiement introuvable.', 404);
  if (p.status === 'annule') throw new UserError('Ce paiement est déjà annulé.');
  q.run("UPDATE payments SET status = 'annule', cancel_reason = ?, cancelled_by = ?, cancelled_at = datetime('now') WHERE id = ?", reason.trim(), userId, paymentId);
  audit(school.id, userId, 'paiement.annulation', { id: paymentId, receipt: p.receipt_no, amount: p.amount, reason });
}

/** Rappel de scolarité personnalisé pour un élève. */
async function sendReminder(school, enrollmentId, userId, baseUrl = '') {
  const enr = q.get(`SELECT e.*, s.first_name, s.last_name, c.name AS class_name FROM enrollments e
    JOIN students s ON s.id = e.student_id JOIN classes c ON c.id = e.class_id WHERE e.id = ? AND e.school_id = ?`, enrollmentId, school.id);
  if (!enr) throw new UserError('Inscription introuvable.', 404);
  const acc = finance.account(enrollmentId);
  if (acc.balance <= 0) return [];
  const out = [];
  for (const g of notify.primaryGuardians(enr.student_id).slice(0, 1)) {
    const body = notify.render(notify.template(school, 'rappel'), {
      ecole: school.name, parent: g.name, eleve: `${enr.first_name} ${enr.last_name}`, classe: enr.class_name,
      retard: fmt.money(acc.overdue), mois: acc.overdueLabels.join(', ') || 'à venir', reste: fmt.money(acc.balance),
      date: fmt.date(fmt.today()), lien: `${baseUrl}/parent`,
    });
    out.push(await notify.send({ school, guardian: g, studentId: enr.student_id, kind: 'rappel', body, userId }));
  }
  return out;
}

/** Génère un nouveau code d'accès au portail parents et l'envoie au parent. */
async function issueParentPin(school, guardianId, userId, baseUrl = '') {
  const g = q.get('SELECT * FROM guardians WHERE id = ? AND school_id = ?', guardianId, school.id);
  if (!g) throw new UserError('Parent introuvable.', 404);
  const pin = auth.randomPin();
  q.run('UPDATE guardians SET pin_hash = ? WHERE id = ?', auth.hashPassword(pin), g.id);
  audit(school.id, userId, 'parent.code', { guardianId });
  const body = notify.render(notify.template(school, 'acces'), {
    ecole: school.name, code: pin, lien: `${baseUrl}/parent`, telephone: fmt.phoneDisplay(g.phone), parent: g.name,
  });
  const msg = await notify.send({ school, guardian: { ...g, channel: g.channel === 'aucun' ? 'sms' : g.channel }, kind: 'acces', body, userId });
  return { pin, msg };
}

module.exports = {
  UserError, slugify, defaultYear, createSchool, nextMatricule, activeCount, enroll, upsertGuardian, createStudent,
  recordPayment, cancelPayment, sendReminder, issueParentPin, getClass,
};
