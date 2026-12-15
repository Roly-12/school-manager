'use strict';
/**
 * Sauvegardes de la base de données.
 *  - Une copie cohérente (VACUUM INTO) est faite chaque jour dans BACKUP_DIR (par défaut : data/backups),
 *    les BACKUP_KEEP dernières (14 par défaut) sont conservées.
 *  - Si un stockage compatible S3 est configuré (Cloudflare R2, Backblaze B2, AWS S3…), chaque copie
 *    y est aussi envoyée : elle survit ainsi à la perte complète du serveur.
 *      BACKUP_S3_ENDPOINT   ex. https://<compte>.r2.cloudflarestorage.com
 *      BACKUP_S3_BUCKET     ex. kelasi-sauvegardes
 *      BACKUP_S3_REGION     ex. auto (R2) ou eu-west-3
 *      BACKUP_S3_ACCESS_KEY / BACKUP_S3_SECRET_KEY
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');

const dir = () => process.env.BACKUP_DIR || path.join(path.dirname(db.currentPath() === ':memory:' ? db.DB_PATH : db.currentPath()), 'backups');
const keep = () => Math.max(1, Number(process.env.BACKUP_KEEP) || 14);
const NAME = /^kelasi-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}Z\.db$/;

function list() {
  const d = dir();
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => NAME.test(f)).sort().reverse()
    .map((f) => { const st = fs.statSync(path.join(d, f)); return { name: f, size: st.size, at: st.mtime.toISOString() }; });
}

function filePath(name) {
  if (!NAME.test(name)) return null;
  const p = path.join(dir(), name);
  return fs.existsSync(p) ? p : null;
}

/** Crée une sauvegarde locale, supprime les plus anciennes et l'envoie au stockage externe si configuré. */
async function run({ log = console } = {}) {
  const d = dir();
  fs.mkdirSync(d, { recursive: true });
  const name = `kelasi-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}Z.db`;
  const target = path.join(d, name);
  db.get().exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
  for (const old of list().slice(keep())) fs.rmSync(path.join(d, old.name), { force: true });
  let remote = null;
  if (s3Config()) {
    try {
      await s3Put(name, fs.readFileSync(target));
      remote = 'ok';
    } catch (e) {
      remote = 'echec';
      log.error('Sauvegarde externe en échec :', e.message);
    }
  }
  db.audit(null, null, 'sauvegarde', { name, size: fs.statSync(target).size, remote });
  return { name, remote };
}

/** Vérifie toutes les heures si la sauvegarde du jour existe ; sinon la crée. */
function schedule({ log = console } = {}) {
  if (process.env.BACKUP_DISABLED === '1') return null;
  const tick = () => {
    const today = new Date().toISOString().slice(0, 10);
    if (list().some((b) => b.name.startsWith(`kelasi-${today}`))) return;
    run({ log }).then((r) => log.log(`Sauvegarde créée : ${r.name}${r.remote ? ` (externe : ${r.remote})` : ''}`))
      .catch((e) => log.error('Sauvegarde en échec :', e));
  };
  setTimeout(tick, 60000).unref();
  return setInterval(tick, 3600000).unref();
}

// ---------- Stockage compatible S3 (signature AWS v4, sans dépendance) ----------

function s3Config() {
  const e = process.env;
  if (!e.BACKUP_S3_ENDPOINT || !e.BACKUP_S3_BUCKET || !e.BACKUP_S3_ACCESS_KEY || !e.BACKUP_S3_SECRET_KEY) return null;
  return { endpoint: e.BACKUP_S3_ENDPOINT.replace(/\/+$/, ''), bucket: e.BACKUP_S3_BUCKET, region: e.BACKUP_S3_REGION || 'auto', accessKey: e.BACKUP_S3_ACCESS_KEY, secretKey: e.BACKUP_S3_SECRET_KEY };
}

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => crypto.createHmac('sha256', key).update(data).digest();
const enc = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

/**
 * Calcule l'en-tête Authorization AWS Signature V4.
 * headers : en-têtes à signer (noms en minuscules), dont host et x-amz-date.
 */
function signV4({ method, path: p, query = '', headers, payloadHash, region, service = 's3', accessKey, secretKey, amzDate }) {
  const date = amzDate.slice(0, 8);
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const canonicalHeaders = names.map((h) => `${h}:${lower[h]}\n`).join('');
  const signedHeaders = names.join(';');
  const canonical = [method, p, query, canonicalHeaders, signedHeaders, payloadHash].join('\n');
  const scope = `${date}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  let k = hmac('AWS4' + secretKey, date);
  for (const part of [region, service, 'aws4_request']) k = hmac(k, part);
  const signature = crypto.createHmac('sha256', k).update(toSign).digest('hex');
  return { authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`, signature };
}

async function s3Put(key, body) {
  const c = s3Config();
  const url = new URL(c.endpoint);
  const p = `${url.pathname.replace(/\/$/, '')}/${enc(c.bucket)}/${key.split('/').map(enc).join('/')}`;
  const amzDate = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const payloadHash = sha256(body);
  const headers = { host: url.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const { authorization } = signV4({ method: 'PUT', path: p, headers, payloadHash, region: c.region, accessKey: c.accessKey, secretKey: c.secretKey, amzDate });
  const r = await fetch(`${url.origin}${p}`, { method: 'PUT', headers: { ...headers, authorization, 'content-type': 'application/octet-stream' }, body });
  if (!r.ok) throw new Error(`stockage externe : HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
}

module.exports = { run, list, filePath, schedule, s3Config, signV4 };
