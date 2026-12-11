'use strict';
const auth = require('../../lib/auth');

/** Gère les handlers async ; une erreur « utilisateur » devient un message flash + retour. */
function act(fn) {
  return async (req, res, next) => {
    try {
      await fn(req, res, next);
    } catch (e) {
      if (e.expose && req.method === 'POST') {
        auth.flash(req, 'error', e.message);
        const back = req.get('referer');
        return res.redirect(back && new URL(back).host === req.get('host') ? back : '/tableau-de-bord');
      }
      next(e);
    }
  };
}

function notFound() {
  const e = new Error('Élément introuvable.');
  e.status = 404;
  e.expose = true;
  return e;
}

const ALL = ['directeur', 'comptable', 'secretaire', 'enseignant'];
const STAFF = ['directeur', 'comptable', 'secretaire'];
const FIN = ['directeur', 'comptable'];
const CASH = ['directeur', 'comptable', 'secretaire'];

module.exports = { act, notFound, ALL, STAFF, FIN, CASH };
