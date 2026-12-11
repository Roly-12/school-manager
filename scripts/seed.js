'use strict';
/**
 * Jeu de données de démonstration.
 *   npm run seed            -> crée la base data/kelasi.db (efface l'existante)
 * Comptes créés :
 *   Super-admin : admin@kelasi.app / kelasi2026
 *   Directeur   : directeur@palmiers.cg / demo2026
 *   Comptable   : caisse@palmiers.cg / demo2026
 *   Enseignant  : enseignant@palmiers.cg / demo2026
 *   Parent      : téléphone et code affichés en fin de script
 */
const fs = require('node:fs');
const path = require('node:path');
const db = require('../src/db');

const file = process.env.DB_PATH || db.DB_PATH;
if (file !== ':memory:') for (const ext of ['', '-wal', '-shm']) fs.rmSync(file + ext, { force: true });
db.open(file);
const { q } = db;
const auth = require('../src/lib/auth');
const fmt = require('../src/lib/format');
const services = require('../src/lib/services');
const grades = require('../src/lib/grades');

let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = (a) => a[Math.floor(rnd() * a.length)];

const LAST = ['MBEMBA', 'NGOMA', 'MOUKOKO', 'MILANDOU', 'LOUBAKI', 'MASSAMBA', 'BOUESSO', 'NKOUKA', 'MAKOSSO', 'SAMBA', 'OKEMBA', 'NGOUABI', 'MPASSI', 'KIBANGOU', 'BANZOUZI', 'MOUANDA', 'ITOUA', 'OBAMBI', 'NDINGA', 'TCHICAYA', 'BIYOUDI', 'MALONGA', 'KOMBO', 'NSONDE', 'GANGA', 'MAYAMA', 'BATCHI', 'ELENGA', 'IBARA', 'MOUNGALA'];
const GIRLS = ['Grâce', 'Merveille', 'Divine', 'Exaucée', 'Bénédicte', 'Christelle', 'Prisca', 'Rachel', 'Ornella', 'Dorcas', 'Gloire', 'Princesse', 'Naomie', 'Sarah', 'Emmanuella'];
const BOYS = ['Christ', 'Destin', 'Prince', 'Exauce', 'Jordy', 'Rodrigue', 'Junior', 'Glody', 'Patrick', 'Hermann', 'Chancel', 'Fortuné', 'Dieuveil', 'Bienvenu', 'Rolly'];
const PARENT_FIRST = ['Jean', 'Albert', 'Marie', 'Pauline', 'Joseph', 'Bernadette', 'Firmin', 'Clarisse', 'Alphonse', 'Céline', 'Guy', 'Odile'];

// Super-administrateur de la plateforme
q.insert("INSERT INTO users (school_id, name, login, password_hash, role) VALUES (NULL, 'Équipe Kelasi', 'admin@kelasi.app', ?, 'superadmin')", auth.hashPassword('kelasi2026'));

const { schoolId, userId: directorId } = services.createSchool({
  name: 'Complexe scolaire Les Palmiers', city: 'Brazzaville', phone: '06 650 12 34', adminName: 'Mme Albertine OKOMBI',
  login: 'directeur@palmiers.cg', password: 'demo2026', plan: 'standard',
});
q.run(`UPDATE schools SET address = 'Avenue de la Paix, Moungali', motto = 'Discipline – Travail – Réussite', director_name = 'Albertine OKOMBI',
  receipt_prefix = 'PALM', subscription_status = 'actif', subscription_ends_at = ? WHERE id = ?`, fmt.addMonths(fmt.today().slice(0, 7), 5) + '-15', schoolId);
q.insert("INSERT INTO subscription_payments (school_id, plan, months, amount, method, reference, paid_at, new_end, recorded_by) VALUES (?, 'standard', 6, 180000, 'mtn_momo', 'MP2609.1234.A55', ?, ?, 1)",
  schoolId, fmt.addMonths(fmt.today().slice(0, 7), -1) + '-15', fmt.addMonths(fmt.today().slice(0, 7), 5) + '-15');
const school = () => ({ ...q.get('SELECT * FROM schools WHERE id = ?', schoolId), settings: {} });
const year = q.get('SELECT * FROM school_years WHERE school_id = ?', schoolId);

q.insert("INSERT INTO users (school_id, name, login, password_hash, role) VALUES (?, 'M. Rodrigue SAMBA', 'caisse@palmiers.cg', ?, 'comptable')", schoolId, auth.hashPassword('demo2026'));
const cashierId = q.get("SELECT id FROM users WHERE login = 'caisse@palmiers.cg'").id;
q.insert("INSERT INTO users (school_id, name, login, password_hash, role) VALUES (?, 'Mlle Prisca NKOUKA', 'secretariat@palmiers.cg', ?, 'secretaire')", schoolId, auth.hashPassword('demo2026'));

// Enseignants
const teacherData = [
  ['Firmin', 'MAKOSSO', 'M', 'Français'], ['Clarisse', 'BOUESSO', 'F', 'Mathématiques'], ['Guy', 'NDINGA', 'M', 'Sciences'],
  ['Odile', 'MALONGA', 'F', 'Histoire-Géographie'], ['Alphonse', 'ITOUA', 'M', 'Anglais'], ['Céline', 'KOMBO', 'F', 'Instituteur'],
  ['Joseph', 'GANGA', 'M', 'Instituteur'], ['Pauline', 'ELENGA', 'F', 'Instituteur'],
];
const teachers = teacherData.map(([f, l, g, sp], i) => q.insert('INSERT INTO teachers (school_id, first_name, last_name, gender, phone, specialty, hired_at) VALUES (?,?,?,?,?,?,?)',
  schoolId, f, l, g, fmt.phone(`06 ${500 + i} 00 ${10 + i}`), sp, '2022-09-01'));
q.insert("INSERT INTO users (school_id, name, login, password_hash, role, teacher_id) VALUES (?, 'Clarisse BOUESSO', 'enseignant@palmiers.cg', ?, 'enseignant', ?)", schoolId, auth.hashPassword('demo2026'), teachers[1]);

// Classes : primaire et collège
const classDefs = [
  ['CP1', 'Primaire', 15000, 15000, 0], ['CP2', 'Primaire', 15000, 15000, 5], ['CE1', 'Primaire', 15000, 17500, 6],
  ['CE2', 'Primaire', 15000, 17500, 7], ['CM1', 'Primaire', 20000, 20000, 5], ['CM2', 'Primaire', 20000, 22500, 6],
  ['6e', 'Collège', 25000, 25000, null], ['5e', 'Collège', 25000, 25000, null],
];
const classes = classDefs.map(([name, level, ins, monthly, head]) => {
  const id = q.insert(`INSERT INTO classes (school_id, school_year_id, name, level, capacity, enrollment_fee, monthly_fee, other_fee, other_fee_label, head_teacher_id)
    VALUES (?,?,?,?,45,?,?,10000,'Tenue et fournitures',?)`, schoolId, year.id, name, level, ins, monthly, head != null ? teachers[head] : teachers[0]);
  const subj = level === 'Primaire'
    ? [['Français', 3, teachers[head ?? 5]], ['Calcul', 3, teachers[head ?? 5]], ['Sciences d\'observation', 2, teachers[head ?? 5]], ['Histoire-Géographie', 1, teachers[head ?? 5]], ['Éducation civique et morale', 1, teachers[head ?? 5]]]
    : [['Français', 4, teachers[0]], ['Mathématiques', 4, teachers[1]], ['Sciences physiques', 2, teachers[2]], ['SVT', 2, teachers[2]], ['Histoire-Géographie', 2, teachers[3]], ['Anglais', 2, teachers[4]]];
  const subjectIds = subj.map(([n, c, t]) => q.insert('INSERT INTO subjects (school_id, class_id, name, coefficient, teacher_id) VALUES (?,?,?,?,?)', schoolId, id, n, c, t));
  // Emploi du temps simple
  const hours = [['07:30', '09:30'], ['09:45', '11:45'], ['12:00', '13:00']];
  let k = 0;
  for (let d = 1; d <= 5; d++) for (const [a, b] of hours) {
    if (d === 3 && a === '12:00') continue;
    q.insert('INSERT INTO timetable (school_id, class_id, day, start_time, end_time, subject_id, room) VALUES (?,?,?,?,?,?,?)', schoolId, id, d, a, b, subjectIds[k++ % subjectIds.length], `Salle ${name}`);
  }
  return { id, name, level, subjectIds };
});
// Les doubles affectations collège peuvent se chevaucher : on retire les créneaux en conflit d'enseignant
const conflicts = q.all(`SELECT t2.id FROM timetable t1 JOIN subjects s1 ON s1.id = t1.subject_id JOIN timetable t2 ON t2.id > t1.id
  JOIN subjects s2 ON s2.id = t2.subject_id WHERE s1.teacher_id = s2.teacher_id AND t1.day = t2.day AND t1.start_time = t2.start_time AND t1.class_id <> t2.class_id`);
for (const c of conflicts) q.run('DELETE FROM timetable WHERE id = ?', c.id);

// Élèves, parents, paiements
const today = fmt.today();
let parentPin = null, parentPhone = null, parentChildren = 0;
let guardianSeq = 0;
const enrollments = [];
for (const c of classes) {
  const n = 12 + Math.floor(rnd() * 8);
  for (let i = 0; i < n; i++) {
    const girl = rnd() < 0.5;
    const last = pick(LAST);
    const age = 6 + classes.indexOf(c);
    const guardianIdx = guardianSeq++ % 95; // quelques fratries (même parent)
    const g = { name: `${pick(PARENT_FIRST)} ${last}`, relation: rnd() < 0.5 ? 'Père' : 'Mère', phone: `0${rnd() < 0.6 ? 6 : 5} ${String(100 + guardianIdx).padStart(3, '0')} ${String(10 + (guardianIdx % 90)).padStart(2, '0')} ${String(20 + (guardianIdx % 70)).padStart(2, '0')}`, channel: rnd() < 0.3 ? 'whatsapp' : 'sms' };
    const discount = rnd() < 0.06 ? 2500 : 0;
    const out = services.createStudent(school(), year, {
      first_name: girl ? pick(GIRLS) : pick(BOYS), last_name: last, gender: girl ? 'F' : 'M',
      birth_date: `${2026 - age - (rnd() < 0.2 ? 1 : 0)}-${String(1 + Math.floor(rnd() * 12)).padStart(2, '0')}-${String(1 + Math.floor(rnd() * 28)).padStart(2, '0')}`,
      birth_place: pick(['Brazzaville', 'Brazzaville', 'Pointe-Noire', 'Dolisie', 'Nkayi', 'Owando']), address: pick(['Moungali', 'Poto-Poto', 'Bacongo', 'Makélékélé', 'Talangaï', 'Ouenzé']),
    }, g, { classId: c.id, kind: rnd() < 0.7 ? 'reinscription' : 'inscription', monthlyDiscount: discount, discountReason: discount ? 'Fratrie' : null });
    enrollments.push({ ...out, classId: c.id });
    if (!parentPin && out.guardianId) {
      parentPin = '123456';
      q.run('UPDATE guardians SET pin_hash = ? WHERE id = ?', auth.hashPassword(parentPin), out.guardianId);
      parentPhone = q.get('SELECT phone FROM guardians WHERE id = ?', out.guardianId).phone;
    }
  }
}
parentChildren = q.get('SELECT COUNT(*) AS n FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id WHERE g.phone = ?', parentPhone).n;

// Paiements : profils variés (à jour, en retard, acomptes)
const finance = require('../src/lib/finance');
(async () => {
  const methods = ['especes', 'especes', 'especes', 'mtn_momo', 'airtel_money'];
  let refN = 1000;
  for (const e of enrollments) {
    const acc = finance.account(e.enrollmentId, '2099-12-31');
    const profile = rnd();
    const monthsElapsed = acc.items.filter((it) => it.due <= today).length;
    let target = profile < 0.45 ? monthsElapsed : profile < 0.75 ? Math.max(1, monthsElapsed - 1) : profile < 0.92 ? Math.max(1, monthsElapsed - 2) : 0;
    let paidSoFar = 0;
    const totalTarget = acc.items.slice(0, target).reduce((s, it) => s + it.amount, 0) - (rnd() < 0.2 ? 5000 : 0);
    let d = new Date(year.start_date + 'T00:00:00Z');
    while (paidSoFar < totalTarget) {
      const chunk = Math.min(totalTarget - paidSoFar, pick([15000, 20000, 25000, 30000, 50000, 45000]));
      if (chunk <= 0) break;
      d = new Date(d.getTime() + (5 + Math.floor(rnd() * 25)) * 86400000);
      let paidAt = d.toISOString().slice(0, 10);
      if (paidAt > today) paidAt = today;
      const method = pick(methods);
      await services.recordPayment(school(), {
        enrollmentId: e.enrollmentId, amount: chunk, method, reference: method === 'especes' ? null : `MP${++refN}.${Math.floor(rnd() * 9000 + 1000)}`,
        payerName: 'Parent', paidAt, userId: rnd() < 0.7 ? cashierId : directorId,
      }, { notifyParent: paidAt === today || rnd() < 0.1, baseUrl: 'http://localhost:3000' });
      paidSoFar += chunk;
    }
  }
  // Un paiement annulé (erreur de saisie)
  const p = q.get("SELECT id FROM payments WHERE school_id = ? ORDER BY id DESC LIMIT 1", schoolId);
  services.cancelPayment(school(), p.id, 'Erreur de saisie : montant enregistré deux fois', directorId);

  // Dépenses
  const cats = [['Salaires', 450000, 'Personnel enseignant'], ['Loyer', 150000, 'Propriétaire'], ['Électricité / eau', 35000, 'E2C / LCDE'], ['Fournitures', 42000, 'Librairie'], ['Entretien / réparations', 25000, 'Menuisier']];
  for (let m = 0; m < 4; m++) {
    const ym = fmt.addMonths(year.first_month, m);
    if (`${ym}-28` > today && m > 0) break;
    for (const [cat, amount, who] of cats) {
      const day = `${ym}-${String(5 + Math.floor(rnd() * 20)).padStart(2, '0')}`;
      if (day <= today) q.insert('INSERT INTO expenses (school_id, category, amount, spent_at, beneficiary, recorded_by) VALUES (?,?,?,?,?,?)', schoolId, cat, amount, day, who, cashierId);
    }
  }

  // Notes : 1er trimestre (devoir + composition) pour toutes les matières
  for (const c of classes) {
    const studentsIn = q.all("SELECT id FROM enrollments WHERE class_id = ? AND status = 'actif'", c.id);
    for (const sid of c.subjectIds) {
      for (const [title, kind, weight, date] of [['Devoir 1', 'devoir', 1, `${year.first_month.slice(0, 4)}-10-15`], ['Composition 1', 'composition', 2, `${year.first_month.slice(0, 4)}-11-28`]]) {
        if (date > today) continue;
        const ev = q.insert('INSERT INTO evaluations (school_id, class_id, subject_id, term, title, kind, weight, max_score, held_on) VALUES (?,?,?,1,?,?,?,20,?)', schoolId, c.id, sid, title, kind, weight, date);
        for (const s of studentsIn) {
          const base = 6 + ((s.id * 7) % 11) + rnd() * 4;
          q.run('INSERT INTO grades (evaluation_id, enrollment_id, score, absent) VALUES (?,?,?,0)', ev, s.id, Math.min(20, Math.round(base * 4) / 4));
        }
      }
    }
  }
  void grades;

  // Absences et retards sur les derniers jours ouvrés
  const allEnr = q.all("SELECT id FROM enrollments WHERE school_id = ? AND status = 'actif'", schoolId);
  for (let back = 1; back <= 20; back++) {
    const d = new Date(Date.now() - back * 86400000);
    if (d.getDay() === 0 || d.getDay() === 6) continue;
    const day = d.toISOString().slice(0, 10);
    for (const e of allEnr) {
      const x = rnd();
      if (x < 0.025) q.run("INSERT OR IGNORE INTO attendance (school_id, enrollment_id, day, status, justified, reason, recorded_by) VALUES (?,?,?, 'absent', ?, ?, ?)", schoolId, e.id, day, rnd() < 0.4 ? 1 : 0, rnd() < 0.4 ? 'Maladie' : null, directorId);
      else if (x < 0.04) q.run("INSERT OR IGNORE INTO attendance (school_id, enrollment_id, day, status, minutes, recorded_by) VALUES (?,?,?, 'retard', ?, ?)", schoolId, e.id, day, 10 + Math.floor(rnd() * 30), directorId);
    }
    if (rnd() < 0.2) q.run("INSERT INTO teacher_absences (school_id, teacher_id, day, status, justified, reason, recorded_by) VALUES (?,?,?, 'absent', ?, ?, ?)", schoolId, pick(teachers), day, rnd() < 0.5 ? 1 : 0, 'Raison familiale', directorId);
  }

  // Deuxième école en essai (pour la super-administration)
  services.createSchool({ name: 'École primaire La Référence', city: 'Pointe-Noire', phone: '05 500 11 22', adminName: 'M. Hervé TCHICAYA', login: 'contact@lareference.cg', password: 'demo2026' });

  const counts = q.get("SELECT (SELECT COUNT(*) FROM students) AS s, (SELECT COUNT(*) FROM payments) AS p, (SELECT COUNT(*) FROM messages) AS m");
  console.log(`Base de démonstration créée : ${file}`);
  console.log(`  ${counts.s} élèves, ${counts.p} paiements, ${counts.m} messages`);
  console.log('  Super-admin : admin@kelasi.app / kelasi2026');
  console.log('  Directeur   : directeur@palmiers.cg / demo2026');
  console.log('  Comptable   : caisse@palmiers.cg / demo2026');
  console.log('  Secrétaire  : secretariat@palmiers.cg / demo2026');
  console.log('  Enseignant  : enseignant@palmiers.cg / demo2026');
  console.log(`  Parent      : ${fmt.phoneDisplay(parentPhone)} / code ${parentPin} (${parentChildren} enfant(s))`);
})().catch((e) => { console.error(e); process.exit(1); });
