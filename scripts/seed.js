'use strict';
/**
 * Base de démonstration pour le développement local.
 *   npm run seed   -> recrée data/kelasi.db (EFFACE la base existante)
 * Comptes : directeur@palmiers.cg / demo2026 (et caisse@, secretariat@, enseignant@)
 *           super-admin local : admin@kelasi.app / kelasi2026 (jamais en production)
 *
 * Par sécurité, ce script refuse de s'exécuter si NODE_ENV=production
 * (il effacerait les données réelles des écoles). En ligne, utilisez DEMO_MODE=1 à la place.
 */
const fs = require('node:fs');
const db = require('../src/db');

if (process.env.NODE_ENV === 'production') {
  // En production : on n'efface rien et on ne crée aucun super-admin.
  // La démo est créée au démarrage du serveur, seulement si la base est vide (voir src/lib/bootstrap.js).
  console.warn('NODE_ENV=production : la base n\'est pas effacée et aucun super-admin de démonstration n\'est créé.');
  console.warn('Commande de démarrage recommandée : « npm start » (avec DEMO_MODE=1 pour un site de démonstration).');
  db.open();
  require('../src/lib/bootstrap').seedDemoIfEmpty().then(() => process.exit(0), (e) => { console.error(e); process.exit(1); });
  return;
}

const file = process.env.DB_PATH || db.DB_PATH;
if (file !== ':memory:') for (const ext of ['', '-wal', '-shm']) fs.rmSync(file + ext, { force: true });
db.open(file);
const auth = require('../src/lib/auth');
const fmt = require('../src/lib/format');
const { seedDemo, DEMO_ACCOUNTS } = require('../src/lib/demo');

(async () => {
  db.q.insert("INSERT INTO users (school_id, name, login, password_hash, role) VALUES (NULL, 'Équipe Kelasi', 'admin@kelasi.app', ?, 'superadmin')", auth.hashPassword('kelasi2026'));
  const r = await seedDemo();
  console.log(`Base de démonstration créée : ${file}`);
  console.log(`  ${r.counts.s} élèves, ${r.counts.p} paiements, ${r.counts.m} messages`);
  console.log('  Super-admin : admin@kelasi.app / kelasi2026 (local uniquement)');
  for (const a of DEMO_ACCOUNTS) console.log(`  ${a.role.padEnd(11)} : ${a.login} / ${a.password}`);
  console.log(`  Parent      : ${fmt.phoneDisplay(r.parentPhone)} / code ${r.parentPin} (${r.parentChildren} enfant(s))`);
})().catch((e) => { console.error(e); process.exit(1); });
