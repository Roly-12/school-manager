'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { db, services, startServer, client, makeSchool } = require('./helpers');
const auth = require('../src/lib/auth');

let server, base;
test.before(async () => { ({ server, base } = await startServer()); });
test.after(() => server.close());

test('pages publiques et vérification de reçu', async () => {
  const c = client(base);
  assert.equal((await c.get('/')).status, 200);
  assert.equal((await c.get('/connexion')).status, 200);
  const r = await c.get('/v/INEXIST');
  assert.match(r.text, /Reçu inconnu/);
});

test('création d\'établissement en libre-service avec période d\'essai', async () => {
  const c = client(base);
  const r = await c.post('/inscription', { name: 'Collège Espoir', adminName: 'M. X', login: 'espoir@test.cg', password: 'motdepasse1', password2: 'motdepasse1', plan: 'standard' });
  assert.equal(r.status, 302);
  const dash = await c.get('/tableau-de-bord?bienvenue=1');
  assert.equal(dash.status, 200);
  assert.match(dash.text, /Bienvenue sur Kelasi/);
  const s = db.q.get("SELECT * FROM schools WHERE name = 'Collège Espoir'");
  assert.equal(s.subscription_status, 'essai');
});

test('parcours complet : inscription, paiement, reçu, vérification publique', async () => {
  const ctx = makeSchool('École Parcours');
  const c = client(base);
  await c.login(ctx.login, ctx.password);
  const r = await c.post('/eleves', { first_name: 'Destin', last_name: 'NGOMA', g_name: 'Albert NGOMA', g_phone: '06 777 88 99', class_id: String(ctx.classId), then_pay: '1' });
  assert.equal(r.status, 302);
  assert.match(r.location, /\/paiements\/nouveau\?inscription=\d+/);
  const eid = r.location.split('=')[1];
  const pay = await c.post('/paiements', { enrollment_id: eid, amount: '20000', method: 'especes', notify: '1' });
  assert.match(pay.location, /\/paiements\/\d+\/recu/);
  const receipt = await c.get(pay.location);
  assert.match(receipt.text, /vingt mille francs CFA/);
  const code = db.q.get('SELECT verify_code FROM payments WHERE enrollment_id = ?', eid).verify_code;
  const v = await client(base).get('/v/' + code);
  assert.match(v.text, /Reçu authentique/);
});

test('CSRF : un formulaire sans jeton est refusé', async () => {
  const ctx = makeSchool();
  const c = client(base);
  await c.login(ctx.login, ctx.password);
  c.setCsrf('mauvais');
  const r = await c.post('/depenses', { category: 'Loyer', amount: '1000' });
  assert.equal(r.status, 403);
});

test('isolement : un directeur ne voit pas les élèves d\'une autre école', async () => {
  const a = makeSchool('École A2');
  const b = makeSchool('École B2');
  const s = services.createStudent(b.school, b.year, { first_name: 'X', last_name: 'Y' }, { name: 'P', phone: '06 222 33 44' }, { classId: b.classId });
  const c = client(base);
  await c.login(a.login, a.password);
  assert.equal((await c.get(`/eleves/${s.studentId}`)).status, 404);
  assert.equal((await c.get(`/paiements/nouveau?inscription=${s.enrollmentId}`)).status, 404);
  assert.equal((await c.get(`/classes/${b.classId}`)).status, 404);
});

test('rôles : un enseignant n\'accède pas aux finances, seul le directeur annule', async () => {
  const ctx = makeSchool();
  const tid = db.q.insert("INSERT INTO teachers (school_id, first_name, last_name) VALUES (?, 'T', 'T')", ctx.school.id);
  db.q.insert("INSERT INTO users (school_id, name, login, password_hash, role, teacher_id) VALUES (?, 'Prof', 'prof@t.cg', ?, 'enseignant', ?)", ctx.school.id, auth.hashPassword('motdepasse1'), tid);
  db.q.insert("INSERT INTO users (school_id, name, login, password_hash, role) VALUES (?, 'Caisse', 'caisse@t.cg', ?, 'secretaire')", ctx.school.id, auth.hashPassword('motdepasse1'));
  const t = client(base);
  await t.login('prof@t.cg', 'motdepasse1');
  assert.equal((await t.get('/paiements')).status, 403);
  assert.equal((await t.get('/caisse')).status, 403);
  assert.equal((await t.get('/presences')).status, 200);
  const s = services.createStudent(ctx.school, ctx.year, { first_name: 'X', last_name: 'Y' }, { name: 'P', phone: '06 333 44 55' }, { classId: ctx.classId });
  const { payment } = await services.recordPayment(ctx.school, { enrollmentId: s.enrollmentId, amount: 5000, method: 'especes' });
  const sec = client(base);
  await sec.login('caisse@t.cg', 'motdepasse1');
  assert.equal((await sec.post(`/paiements/${payment.id}/annuler`, { reason: 'je veux annuler' })).status, 403);
  assert.equal(db.q.get('SELECT status FROM payments WHERE id = ?', payment.id).status, 'valide');
});

test('abonnement expiré : consultation possible, modifications bloquées', async () => {
  const ctx = makeSchool();
  db.q.run("UPDATE schools SET subscription_ends_at = '2000-01-01' WHERE id = ?", ctx.school.id);
  const c = client(base);
  await c.login(ctx.login, ctx.password);
  assert.equal((await c.get('/eleves')).status, 200);
  const r = await c.post('/depenses', { category: 'Loyer', amount: '1000' });
  assert.equal(r.status, 302);
  assert.equal(r.location, '/abonnement');
  assert.equal(db.q.get('SELECT COUNT(*) AS n FROM expenses WHERE school_id = ?', ctx.school.id).n, 0);
});

test('portail parents : connexion par téléphone + code, accès limité à ses enfants', async () => {
  const ctx = makeSchool();
  const mine = services.createStudent(ctx.school, ctx.year, { first_name: 'Merveille', last_name: 'SAMBA' }, { name: 'Mme SAMBA', phone: '05 444 55 66' }, { classId: ctx.classId });
  const other = services.createStudent(ctx.school, ctx.year, { first_name: 'Autre', last_name: 'ENFANT' }, { name: 'Autre', phone: '05 999 99 99' }, { classId: ctx.classId });
  await services.recordPayment(ctx.school, { enrollmentId: mine.enrollmentId, amount: 20000, method: 'especes' });
  const { pin } = await services.issueParentPin(ctx.school, mine.guardianId, null, base);
  const p = client(base);
  assert.equal((await p.post('/parent/connexion', { phone: '05 444 55 66', pin: '000000' === pin ? '111111' : '000000' })).status, 401);
  const ok = await p.post('/parent/connexion', { phone: '05 444 55 66', pin });
  assert.equal(ok.status, 302);
  const home = await p.get('/parent');
  assert.match(home.text, /Merveille/);
  assert.match(home.text, /20 000 FCFA/);
  assert.equal((await p.get(`/parent/eleve/${mine.studentId}`)).status, 200);
  assert.equal((await p.get(`/parent/eleve/${other.studentId}`)).status, 404);
  assert.equal((await p.get('/eleves')).status, 302); // pas d'accès à l'espace école
});
