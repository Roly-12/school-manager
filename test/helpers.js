'use strict';
process.env.DB_PATH = ':memory:';
process.env.SMS_PROVIDER = 'log';
const db = require('../src/db');
db.open(':memory:');
const { createApp } = require('../src/app');
const services = require('../src/lib/services');

async function startServer() {
  const server = createApp().listen(0);
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { server, base };
}

/** Petit client HTTP qui garde le cookie de session et le jeton CSRF. */
function client(base) {
  let cookie = '';
  let csrf = '';
  async function req(method, path, form) {
    const headers = { cookie };
    let body;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams({ _csrf: csrf, ...form });
    }
    const r = await fetch(base + path, { method, headers, body, redirect: 'manual' });
    const set = r.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const text = await r.text();
    const m = /name="_csrf" value="([a-f0-9]+)"/.exec(text);
    if (m) csrf = m[1];
    return { status: r.status, location: r.headers.get('location'), text };
  }
  return {
    get: (p) => req('GET', p),
    post: (p, f = {}) => req('POST', p, f),
    async login(login, password) {
      const r = await req('POST', '/connexion', { login, password });
      await req('GET', '/compte'); // récupère le jeton CSRF
      return r;
    },
    setCsrf(v) { csrf = v; },
  };
}

function makeSchool(name = 'École Test', login = `dir-${Math.random().toString(36).slice(2)}@test.cg`) {
  const { schoolId } = services.createSchool({ name, adminName: 'Directeur', login, password: 'motdepasse1' });
  const school = db.q.get('SELECT * FROM schools WHERE id = ?', schoolId);
  school.settings = {};
  const year = db.q.get('SELECT * FROM school_years WHERE school_id = ?', schoolId);
  const classId = db.q.insert('INSERT INTO classes (school_id, school_year_id, name, enrollment_fee, monthly_fee) VALUES (?,?,?,?,?)', schoolId, year.id, 'CM2', 20000, 25000);
  return { school, year, classId, login, password: 'motdepasse1' };
}

module.exports = { db, services, startServer, client, makeSchool };
