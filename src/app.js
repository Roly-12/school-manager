'use strict';
const path = require('node:path');
const express = require('express');
const auth = require('./lib/auth');
const fmt = require('./lib/format');
const plans = require('./lib/plans');
const crypto = require('node:crypto');
const fs = require('node:fs');

/** Empreinte des fichiers statiques : change à chaque modification, ce qui force les navigateurs à recharger. */
const ASSET_VERSION = crypto.createHash('sha1').update(['css/app.css', 'css/site.css', 'app.js']
  .map((f) => fs.readFileSync(path.join(__dirname, '..', 'public', f))).join('')).digest('hex').slice(0, 10);

function createApp() {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, '..', 'views'));
  app.set('trust proxy', 1);
  app.disable('x-powered-by');

  app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: '1d' }));
  app.use(express.urlencoded({ extended: true, limit: '2mb' }));
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'same-origin');
    next();
  });
  app.use(auth.sessionMiddleware);
  app.use((req, res, next) => {
    Object.assign(res.locals, {
      fmt, plans, assetV: ASSET_VERSION, icon: require('./lib/icons').icon, path: req.path, query: req.query, title: '',
      baseUrl: process.env.BASE_URL || `${req.protocol}://${req.get('host')}`,
      can: (...roles) => !!req.user && (req.user.role === 'directeur' || roles.includes(req.user.role)),
    });
    next();
  });

  app.use(auth.csrfCheck);

  app.use(require('./routes/public'));
  app.use('/parent', require('./routes/parent'));
  app.use('/admin', require('./routes/admin'));
  app.use(require('./routes/school'));

  app.use((req, res) => res.status(404).render('public/error', { title: 'Page introuvable', message: "Cette page n'existe pas." }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (!err.expose) console.error(err);
    res.status(err.status || 500).render('public/error', { title: 'Erreur', message: err.expose ? err.message : 'Une erreur est survenue. Réessayez ou contactez le support.' });
  });
  return app;
}

/** Erreur affichable à l'utilisateur (message en français). */
function userError(message, status = 400) {
  const e = new Error(message);
  e.status = status;
  e.expose = true;
  return e;
}

module.exports = { createApp, userError };
