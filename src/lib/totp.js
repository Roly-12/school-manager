'use strict';
/**
 * Double authentification par application (Google Authenticator, Microsoft Authenticator, Authy…).
 * Codes TOTP à 6 chiffres renouvelés toutes les 30 secondes (RFC 6238), sans dépendance externe.
 */
const crypto = require('node:crypto');

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP = 30;

function base32Encode(buf) {
  let bits = 0; let value = 0; let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte; bits += 8;
    while (bits >= 5) { out += B32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[^A-Z2-7]/g, '');
  let bits = 0; let value = 0; const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch); bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

function generateSecret() {
  return base32Encode(crypto.randomBytes(20));
}

/** Code HOTP (RFC 4226) pour un compteur donné. */
function hotp(secretBuf, counter, digits = 6) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac('sha1', secretBuf).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 127) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 10 ** digits).padStart(digits, '0');
}

function codeAt(secretB32, timeMs = Date.now(), digits = 6) {
  return hotp(base32Decode(secretB32), Math.floor(timeMs / 1000 / STEP), digits);
}

/**
 * Vérifie un code (tolérance d'un intervalle avant/après pour le décalage d'horloge du téléphone).
 * Renvoie le numéro d'intervalle accepté, ou null. Un intervalle déjà utilisé (lastStep) est refusé.
 */
function verify(secretB32, code, { lastStep = null, timeMs = Date.now(), window = 1 } = {}) {
  const c = String(code || '').replace(/\s/g, '');
  if (!/^\d{6}$/.test(c)) return null;
  const key = base32Decode(secretB32);
  const now = Math.floor(timeMs / 1000 / STEP);
  for (let i = -window; i <= window; i++) {
    const step = now + i;
    if (lastStep != null && step <= lastStep) continue;
    const expected = hotp(key, step);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return step;
  }
  return null;
}

function otpauthUrl(secretB32, account, issuer = 'Kelasi') {
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=${STEP}`;
}

module.exports = { base32Encode, base32Decode, generateSecret, hotp, codeAt, verify, otpauthUrl };
