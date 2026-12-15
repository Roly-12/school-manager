'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { db, services, startServer, client, makeSchool } = require('./helpers');
const auth = require('../src/lib/auth');
const totp = require('../src/lib/totp');
const notify = require('../src/lib/notify');
const backup = require('../src/lib/backup');
const bootstrap = require('../src/lib/bootstrap');

let server, base;
test.before(async () => { ({ server, base } = await startServer()); });
test.after(() => server.close());

const quiet = { log() {}, warn() {}, error() {} };

test('TOTP : vecteurs officiels RFC 6238 et refus de la réutilisation', () => {
  const secret = totp.base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(totp.hotp(Buffer.from('12345678901234567890'), 1, 8), '94287082');
  assert.equal(totp.codeAt(secret, 59000), '287082');
  const step = totp.verify(secret, '287082', { timeMs: 59000 });
  assert.equal(step, 1);
  assert.equal(totp.verify(secret, '287082', { timeMs: 59000, lastStep: 1 }), null, 'un code déjà utilisé est refusé');
  assert.equal(totp.verify(secret, '000000', { timeMs: 59000 }), null);
  assert.deepEqual(totp.base32Decode(secret), Buffer.from('12345678901234567890'));
});

test('signature S3 v4 : exemple officiel AWS', () => {
  const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
  const { signature } = backup.signV4({
    method: 'GET', path: '/test.txt', payloadHash: empty, region: 'us-east-1', amzDate: '20130524T000000Z',
    headers: { host: 'examplebucket.s3.amazonaws.com', range: 'bytes=0-9', 'x-amz-content-sha256': empty, 'x-amz-date': '20130524T000000Z' },
    accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  });
  assert.equal(signature, 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

test('sessions : seule l\'empreinte du jeton est stockée en base', async () => {
  const ctx = makeSchool();
  const r = await fetch(base + '/connexion', { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ login: ctx.login, password: ctx.password }) });
  const token = r.headers.get('set-cookie').split(';')[0].split('=')[1];
  assert.ok(token.length >= 64);
  assert.equal(db.q.get('SELECT 1 AS x FROM sessions WHERE id = ?', token), undefined);
  assert.ok(db.q.get('SELECT 1 AS x FROM sessions WHERE id = ?', auth.hashToken(token)));
});

test('connexion : compte bloqué après 8 mots de passe erronés, même depuis d\'autres adresses', async () => {
  const ctx = makeSchool();
  for (let i = 0; i < 8; i++) {
    const r = await client(base).post('/connexion', { login: ctx.login, password: 'faux' + i });
    assert.equal(r.status, 401);
  }
  const blocked = await client(base).post('/connexion', { login: ctx.login, password: ctx.password });
  assert.equal(blocked.status, 429, 'même le bon mot de passe est refusé pendant le blocage');
  assert.ok(db.q.get("SELECT 1 AS x FROM audit_log WHERE action = 'connexion.blocage' AND school_id = ?", ctx.school.id));
  db.q.run('DELETE FROM throttle');
});

test('double authentification : activation, connexion en deux étapes, code de secours', async () => {
  const ctx = makeSchool();
  const c = client(base);
  await c.login(ctx.login, ctx.password);
  const page = await c.get('/securite');
  assert.equal(page.status, 200);
  assert.match(page.text, /<svg/);
  const u = db.q.get('SELECT * FROM users WHERE login = ?', ctx.login);
  assert.ok(u.totp_secret);
  const bad = await c.post('/securite/2fa/activer', { code: '000000' });
  assert.equal(bad.status, 302);
  assert.equal(db.q.get('SELECT totp_enabled FROM users WHERE id = ?', u.id).totp_enabled, 0);
  const on = await c.post('/securite/2fa/activer', { code: totp.codeAt(u.totp_secret) });
  assert.equal(on.status, 200);
  const codes = [...on.text.matchAll(/<code>([A-Z0-9]{5}-[A-Z0-9]{5})<\/code>/g)].map((m) => m[1]);
  assert.equal(codes.length, 8);

  // Mot de passe seul : la session reste en attente, aucune page de l'école n'est accessible.
  const c2 = client(base);
  const r = await c2.post('/connexion', { login: ctx.login, password: ctx.password });
  assert.match(r.location, /^\/connexion\/verification/);
  assert.equal((await c2.get('/tableau-de-bord')).status, 302);
  await c2.get('/connexion/verification');
  assert.equal((await c2.post('/connexion/verification', { code: '123456' })).status, 401);
  const ok = await c2.post('/connexion/verification', { code: codes[0] });
  assert.equal(ok.status, 302);
  assert.equal((await c2.get('/tableau-de-bord')).status, 200);

  // Un code de secours ne sert qu'une fois
  const c3 = client(base);
  await c3.post('/connexion', { login: ctx.login, password: ctx.password });
  await c3.get('/connexion/verification');
  assert.equal((await c3.post('/connexion/verification', { code: codes[0] })).status, 401);
  db.q.run('DELETE FROM throttle');
});

test('super-administrateur : créé depuis les variables, 2FA obligatoire', async () => {
  process.env.SUPERADMIN_LOGIN = 'root@kelasi.test';
  process.env.SUPERADMIN_PASSWORD = 'court';
  assert.equal(bootstrap.ensureSuperadmin(quiet), null, 'mot de passe trop court refusé');
  process.env.SUPERADMIN_PASSWORD = 'un-mot-de-passe-long-2026';
  const id = bootstrap.ensureSuperadmin(quiet);
  assert.ok(id);
  assert.equal(bootstrap.ensureSuperadmin(quiet), id, 'pas de doublon au redémarrage');
  const c = client(base);
  const r = await c.post('/connexion', { login: 'root@kelasi.test', password: 'un-mot-de-passe-long-2026' });
  assert.equal(r.location, '/securite');
  const admin = await c.get('/admin');
  assert.equal(admin.status, 302);
  assert.equal(admin.location, '/securite');
  await c.get('/securite');
  const secret = db.q.get('SELECT totp_secret FROM users WHERE id = ?', id).totp_secret;
  await c.post('/securite/2fa/activer', { code: totp.codeAt(secret) });
  assert.equal((await c.get('/admin')).status, 200);
  const off = await c.post('/securite/2fa/desactiver', { password: 'un-mot-de-passe-long-2026', code: '000000' });
  assert.equal(off.status, 302);
  assert.equal(db.q.get('SELECT totp_enabled FROM users WHERE id = ?', id).totp_enabled, 1);
  delete process.env.SUPERADMIN_LOGIN; delete process.env.SUPERADMIN_PASSWORD;
});

test('mot de passe oublié : code SMS, réponse identique si le compte n\'existe pas', async () => {
  const ctx = makeSchool();
  db.q.run('UPDATE users SET phone = ? WHERE login = ?', '+242061112233', ctx.login);
  const sent = [];
  const orig = notify.sendSms;
  const origLog = console.log;
  notify.sendSms = async (to, body) => { sent.push({ to, body }); return { status: 'envoye' }; };
  console.log = () => {};
  try {
    const unknown = await client(base).post('/mot-de-passe-oublie', { login: 'personne@nulle.part' });
    const known = await client(base).post('/mot-de-passe-oublie', { login: ctx.login });
    assert.equal(unknown.status, known.status);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, '+242061112233');
    const code = /(\d{6})/.exec(sent[0].body)[1];
    // Une session ouverte avant la réinitialisation est fermée ensuite
    const before = client(base);
    await before.login(ctx.login, ctx.password);
    const c = client(base);
    const wrong = await c.post('/mot-de-passe-oublie/code', { login: ctx.login, code: code === '000000' ? '111111' : '000000', password: 'nouveaumdp1', password2: 'nouveaumdp1' });
    assert.equal(wrong.status, 401);
    const ok = await c.post('/mot-de-passe-oublie/code', { login: ctx.login, code, password: 'nouveaumdp1', password2: 'nouveaumdp1' });
    assert.equal(ok.status, 302);
    assert.equal((await before.get('/tableau-de-bord')).status, 302);
    const again = await c.post('/mot-de-passe-oublie/code', { login: ctx.login, code, password: 'autre-mdp-2', password2: 'autre-mdp-2' });
    assert.equal(again.status, 401, 'un code ne sert qu\'une fois');
    assert.equal((await client(base).post('/connexion', { login: ctx.login, password: 'nouveaumdp1' })).status, 302);
  } finally {
    notify.sendSms = orig;
    console.log = origLog;
    db.q.run('DELETE FROM throttle');
  }
});

test('code parent : 5 erreurs bloquent le numéro et alertent l\'école', async () => {
  const ctx = makeSchool();
  services.createStudent(ctx.school, ctx.year, { first_name: 'A', last_name: 'B' }, { name: 'Parent', phone: '06 444 55 66' }, { classId: ctx.classId });
  const g = db.q.get("SELECT * FROM guardians WHERE school_id = ? AND phone = '+242064445566'", ctx.school.id);
  db.q.run('UPDATE guardians SET pin_hash = ? WHERE id = ?', auth.hashPassword('654321'), g.id);
  for (let i = 0; i < 5; i++) assert.equal((await client(base).post('/parent/connexion', { phone: '06 444 55 66', pin: '00000' + i })).status, 401);
  const blocked = await client(base).post('/parent/connexion', { phone: '06 444 55 66', pin: '654321' });
  assert.equal(blocked.status, 429);
  assert.ok(db.q.get("SELECT 1 AS x FROM audit_log WHERE action = 'parent.code.blocage' AND school_id = ?", ctx.school.id));
  const dir = client(base);
  await dir.login(ctx.login, ctx.password);
  assert.match((await dir.get('/tableau-de-bord')).text, /Alerte sécurité/);
  db.q.run('DELETE FROM throttle');
  assert.equal((await client(base).post('/parent/connexion', { phone: '06 444 55 66', pin: '654321' })).status, 302);
});

test('assistance : le super-admin attribue un mot de passe provisoire et retire la 2FA', async () => {
  const ctx = makeSchool();
  const uid = db.q.get('SELECT id FROM users WHERE login = ?', ctx.login).id;
  db.q.run("UPDATE users SET totp_enabled = 1, totp_secret = 'JBSWY3DPEHPK3PXP' WHERE id = ?", uid);
  const secret = totp.generateSecret();
  const said = db.q.insert("INSERT INTO users (school_id, name, login, password_hash, role, totp_enabled, totp_secret) VALUES (NULL, 'SA', 'sa2@kelasi.test', ?, 'superadmin', 1, ?)", auth.hashPassword('mot-de-passe-sa-1'), secret);
  const c = client(base);
  await c.post('/connexion', { login: 'sa2@kelasi.test', password: 'mot-de-passe-sa-1' });
  await c.get('/connexion/verification');
  await c.post('/connexion/verification', { code: totp.codeAt(secret) });
  await c.get('/admin');
  const r = await c.post(`/admin/ecoles/${ctx.school.id}/utilisateurs/${uid}/reinitialiser`);
  assert.equal(r.status, 200);
  const temp = /<code style="font-size:1.1em">([^<]+)<\/code>/.exec(r.text)[1];
  assert.equal(db.q.get('SELECT totp_enabled FROM users WHERE id = ?', uid).totp_enabled, 0);
  assert.equal((await client(base).post('/connexion', { login: ctx.login, password: temp })).status, 302);
  assert.ok(db.q.get("SELECT 1 AS x FROM audit_log WHERE action = 'assistance.reinitialisation' AND user_id = ?", said));
});

test('en-têtes de sécurité et aucun script en ligne', async () => {
  const r = await fetch(base + '/connexion');
  assert.match(r.headers.get('content-security-policy'), /script-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
  const ctx = makeSchool();
  const c = client(base);
  await c.login(ctx.login, ctx.password);
  for (const p of ['/tableau-de-bord', '/emploi-du-temps', '/communication', '/securite', '/']) {
    const t = (await c.get(p)).text;
    assert.doesNotMatch(t, /\son[a-z]+="|javascript:|<script>/i, p);
  }
});

test('export CSV : les formules sont neutralisées', async () => {
  const ctx = makeSchool();
  services.createStudent(ctx.school, ctx.year, { first_name: '=HYPERLINK("http://x")', last_name: '@SUM(1)' }, { name: '+cmd', phone: '06 555 66 77' }, { classId: ctx.classId });
  const c = client(base);
  await c.login(ctx.login, ctx.password);
  const csv = (await c.get('/eleves/export.csv')).text;
  assert.match(csv, /"'=HYPERLINK/);
  assert.match(csv, /"'@SUM\(1\)"/);
  assert.match(csv, /"'\+cmd"/);
  assert.doesNotMatch(csv, /;"=/);
});

test('sauvegarde : copie cohérente et lisible de la base', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kelasi-bk-'));
  process.env.BACKUP_DIR = dir;
  try {
    makeSchool('École Sauvegardée');
    const r = await backup.run({ log: quiet });
    assert.equal(backup.list().length, 1);
    const { DatabaseSync } = require('node:sqlite');
    const copy = new DatabaseSync(path.join(dir, r.name));
    assert.ok(copy.prepare("SELECT 1 AS x FROM schools WHERE name = 'École Sauvegardée'").get());
    copy.close();
    assert.equal(backup.filePath('../../etc/passwd'), null);
  } finally {
    delete process.env.BACKUP_DIR;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('mode démonstration : école créée seulement si la base est vide, jamais de super-admin', async () => {
  // La base de test contient déjà des écoles : rien n'est ajouté.
  const n = db.q.get('SELECT COUNT(*) AS n FROM schools').n;
  assert.equal(await bootstrap.seedDemoIfEmpty(quiet), false);
  assert.equal(db.q.get('SELECT COUNT(*) AS n FROM schools').n, n);
  assert.equal(db.q.get("SELECT COUNT(*) AS n FROM users WHERE login = 'admin@kelasi.app'").n, 0);
});
