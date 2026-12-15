'use strict';
/** Sécurité du compte (tous les utilisateurs) : téléphone de récupération et double authentification. */
const express = require('express');
const QRCode = require('qrcode');
const { q, audit } = require('../db');
const auth = require('../lib/auth');
const fmt = require('../lib/format');
const totp = require('../lib/totp');
const { isDemo } = require('../lib/bootstrap');
const { act } = require('./school/util');
const { UserError } = require('../lib/services');

const r = express.Router();
r.use(auth.requireUser());
r.use((req, res, next) => {
  if (req.method === 'POST' && isDemo() && req.user.role !== 'superadmin') {
    auth.flash(req, 'error', 'Désactivé sur le site de démonstration.');
    return res.redirect('/securite');
  }
  next();
});

const full = (req) => q.get('SELECT * FROM users WHERE id = ?', req.user.id);

async function page(req, res, extra = {}) {
  const u = full(req);
  let setup = null;
  if (!u.totp_enabled) {
    // Clé en attente d'activation : conservée tant que la 2FA n'est pas confirmée.
    let secret = u.totp_secret;
    if (!secret) { secret = totp.generateSecret(); q.run('UPDATE users SET totp_secret = ? WHERE id = ?', secret, u.id); }
    const url = totp.otpauthUrl(secret, u.login);
    setup = { secret: secret.match(/.{1,4}/g).join(' '), qr: await QRCode.toString(url, { type: 'svg', margin: 1 }) };
  }
  const recoveryLeft = u.recovery_codes ? JSON.parse(u.recovery_codes).length : 0;
  res.render('security/index', { title: 'Sécurité du compte', u, setup, recoveryLeft, recoveryCodes: null, forced: u.role === 'superadmin' && !u.totp_enabled, demo: isDemo(), ...extra });
}

const checkPassword = (u, pw) => { if (!auth.verifyPassword(pw || '', u.password_hash)) throw new UserError('Mot de passe incorrect.'); };

r.get('/', act((req, res) => page(req, res)));

r.post('/telephone', act((req, res) => {
  const u = full(req);
  checkPassword(u, req.body.password);
  const phone = req.body.phone ? fmt.phone(req.body.phone) : null;
  if (req.body.phone && !phone) throw new UserError('Numéro de téléphone invalide.');
  q.run('UPDATE users SET phone = ? WHERE id = ?', phone, u.id);
  audit(u.school_id, u.id, 'compte.telephone', { phone });
  auth.flash(req, 'success', phone ? 'Numéro enregistré : il servira à recevoir un code si vous oubliez votre mot de passe.' : 'Numéro supprimé.');
  res.redirect('/securite');
}));

r.post('/2fa/activer', act(async (req, res) => {
  const u = full(req);
  if (u.totp_enabled) return res.redirect('/securite');
  const step = totp.verify(u.totp_secret, req.body.code);
  if (step == null) throw new UserError("Code incorrect. Vérifiez l'heure de votre téléphone et saisissez le code affiché actuellement.");
  q.run('UPDATE users SET totp_enabled = 1, totp_last_step = ? WHERE id = ?', step, u.id);
  const codes = auth.generateRecoveryCodes(u.id);
  q.run('DELETE FROM sessions WHERE user_id = ? AND id <> ?', u.id, req.sessionId);
  audit(u.school_id, u.id, '2fa.activation', {});
  res.locals.flash = { type: 'success', text: 'Double authentification activée. Notez vos codes de secours maintenant.' };
  await page(req, res, { recoveryCodes: codes });
}));

r.post('/2fa/codes', act(async (req, res) => {
  const u = full(req);
  if (!u.totp_enabled) return res.redirect('/securite');
  checkPassword(u, req.body.password);
  const codes = auth.generateRecoveryCodes(u.id);
  audit(u.school_id, u.id, '2fa.nouveaux_codes', {});
  res.locals.flash = { type: 'success', text: 'Nouveaux codes de secours créés : les anciens ne fonctionnent plus.' };
  await page(req, res, { recoveryCodes: codes });
}));

r.post('/2fa/desactiver', act((req, res) => {
  const u = full(req);
  if (u.role === 'superadmin') throw new UserError('La double authentification est obligatoire pour le super-administrateur.');
  checkPassword(u, req.body.password);
  if (totp.verify(u.totp_secret, req.body.code, { lastStep: u.totp_last_step }) == null && !auth.useRecoveryCode(u, req.body.code)) throw new UserError('Code de vérification incorrect.');
  q.run('UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes = NULL WHERE id = ?', u.id);
  audit(u.school_id, u.id, '2fa.desactivation', {});
  auth.flash(req, 'success', 'Double authentification désactivée.');
  res.redirect('/securite');
}));

module.exports = r;
