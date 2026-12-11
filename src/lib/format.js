'use strict';

const MONTHS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
const DAYS = ['', 'Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi'];

/** 125000 -> "125 000 FCFA" (franc CFA d'Afrique centrale, XAF, sans décimales) */
function money(n, withUnit = true) {
  const v = Math.round(Number(n) || 0);
  const s = Math.abs(v).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return (v < 0 ? '-' : '') + s + (withUnit ? ' FCFA' : '');
}

/** "2026-12-11" -> "11/12/2026" */
function date(d) {
  if (!d) return '';
  const s = String(d).slice(0, 10);
  const [y, m, j] = s.split('-');
  return j ? `${j}/${m}/${y}` : s;
}

function dateLong(d) {
  if (!d) return '';
  const [y, m, j] = String(d).slice(0, 10).split('-').map(Number);
  return `${j === 1 ? '1er' : j} ${MONTHS[m - 1]} ${y}`;
}

/** "2026-09" -> "Septembre 2026" */
function monthLabel(ym) {
  const [y, m] = ym.split('-').map(Number);
  const s = MONTHS[m - 1];
  return s.charAt(0).toUpperCase() + s.slice(1) + ' ' + y;
}

function today() {
  const d = new Date();
  const off = d.getTimezoneOffset() * 60000;
  return new Date(d - off).toISOString().slice(0, 10);
}

function addMonths(ym, k) {
  const [y, m] = ym.split('-').map(Number);
  const t = y * 12 + (m - 1) + k;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
}

/**
 * Normalise un numéro de téléphone au format international.
 * République du Congo : +242 suivi de 9 chiffres commençant par 0 (06 MTN, 05 Airtel, 04...).
 */
function phone(raw, defaultCountry = '242') {
  if (!raw) return '';
  let s = String(raw).trim();
  const plus = s.startsWith('+') || s.startsWith('00');
  s = s.replace(/\D/g, '');
  if (s.startsWith('00')) s = s.slice(2);
  if (!plus && !s.startsWith(defaultCountry)) s = defaultCountry + s;
  return s.length >= 8 ? '+' + s : '';
}

function phoneDisplay(p) {
  if (!p) return '';
  const m = /^\+242(\d{2})(\d{3})(\d{2})(\d{2})$/.exec(p);
  return m ? `+242 ${m[1]} ${m[2]} ${m[3]} ${m[4]}` : p;
}

function fullName(o) {
  return o ? `${(o.last_name || '').toUpperCase()} ${o.first_name || ''}`.trim() : '';
}

function int(v) {
  const n = parseInt(String(v ?? '').replace(/[\s .]/g, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

function num(v) {
  if (v === '' || v == null) return null;
  const n = parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function round2(x) {
  return x == null ? null : Math.round(x * 100) / 100;
}

const METHODS = {
  especes: 'Espèces',
  mtn_momo: 'MTN Mobile Money',
  airtel_money: 'Airtel Money',
  virement: 'Virement bancaire',
  cheque: 'Chèque',
};

const ROLES = {
  superadmin: 'Super-administrateur',
  directeur: 'Directeur / Fondateur',
  comptable: 'Comptable / Caissier',
  secretaire: 'Secrétaire',
  enseignant: 'Enseignant',
};

module.exports = { MONTHS, DAYS, METHODS, ROLES, money, date, dateLong, monthLabel, today, addMonths, phone, phoneDisplay, fullName, int, num, round2 };

/** Montant en toutes lettres (français), pour les reçus : 125000 -> "cent vingt-cinq mille" */
function words(n) {
  n = Math.floor(Math.abs(Number(n) || 0));
  if (n === 0) return 'zéro';
  const units = ['', 'un', 'deux', 'trois', 'quatre', 'cinq', 'six', 'sept', 'huit', 'neuf', 'dix', 'onze', 'douze', 'treize', 'quatorze', 'quinze', 'seize'];
  const tens = ['', 'dix', 'vingt', 'trente', 'quarante', 'cinquante', 'soixante'];
  function below100(x) {
    if (x <= 16) return units[x];
    if (x < 20) return 'dix-' + units[x - 10];
    if (x < 70) {
      const t = Math.floor(x / 10), u = x % 10;
      return tens[t] + (u === 0 ? '' : u === 1 ? ' et un' : '-' + units[u]);
    }
    if (x < 80) return 'soixante' + (x === 71 ? ' et onze' : '-' + below100(x - 60));
    if (x === 80) return 'quatre-vingts';
    return 'quatre-vingt-' + below100(x - 80);
  }
  function below1000(x) {
    const h = Math.floor(x / 100), r = x % 100;
    let s = '';
    if (h === 1) s = 'cent';
    else if (h > 1) s = units[h] + ' cent' + (r === 0 ? 's' : '');
    if (r) s += (s ? ' ' : '') + below100(r);
    return s;
  }
  const parts = [];
  const billions = Math.floor(n / 1e9), millions = Math.floor((n % 1e9) / 1e6), thousands = Math.floor((n % 1e6) / 1000), rest = n % 1000;
  if (billions) parts.push(below1000(billions) + ' milliard' + (billions > 1 ? 's' : ''));
  if (millions) parts.push(below1000(millions) + ' million' + (millions > 1 ? 's' : ''));
  if (thousands) parts.push(thousands === 1 ? 'mille' : below1000(thousands).replace(/(cent|vingt)s$/, '$1') + ' mille');
  if (rest) parts.push(below1000(rest));
  return parts.join(' ');
}
module.exports.words = words;
