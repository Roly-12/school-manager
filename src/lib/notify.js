'use strict';
/**
 * Communication avec les parents : SMS et WhatsApp.
 *
 * Fournisseurs (variables d'environnement) :
 *   SMS_PROVIDER=log   (défaut) : les messages sont seulement enregistrés (développement)
 *   SMS_PROVIDER=http  : passerelle SMS HTTP générique (agrégateur local)
 *       SMS_HTTP_URL, SMS_HTTP_TOKEN, SMS_SENDER
 *       -> POST JSON { to, from, message } avec l'en-tête Authorization: Bearer <token>
 *   WHATSAPP_TOKEN + WHATSAPP_PHONE_NUMBER_ID : API WhatsApp Cloud (Meta)
 *
 * Sans envoi automatique (formule Essentiel ou parent sans canal), le message est
 * enregistré « à envoyer » et l'interface propose un lien WhatsApp (wa.me) pré-rempli.
 */
const { q } = require('../db');
const plans = require('./plans');

const DEFAULT_TEMPLATES = {
  paiement: "{ecole} : paiement de {montant} reçu le {date} pour {eleve} ({classe}). Reçu N° {recu}. Reste à payer pour l'année : {reste}. Vérifier le reçu : {lien}",
  rappel: "{ecole} : Bonjour {parent}, la scolarité de {eleve} ({classe}) présente un impayé de {retard} ({mois}). Reste total de l'année : {reste}. Merci de régulariser au secrétariat et d'exiger un reçu.",
  absence: '{ecole} : {eleve} ({classe}) a été noté(e) {statut} le {date}. Merci de contacter l\'école pour toute justification.',
  reunion: '{ecole} : {message}',
  acces: "{ecole} : votre code d'accès au portail parents est {code}. Connectez-vous sur {lien} avec votre numéro {telephone}.",
};

const TEMPLATE_LABELS = {
  paiement: 'Confirmation de paiement (envoyée automatiquement à chaque encaissement)',
  rappel: 'Rappel de scolarité impayée',
  absence: "Notification d'absence ou de retard",
  reunion: 'Information / réunion des parents',
  acces: "Code d'accès au portail parents",
};

const VARIABLES = '{ecole} {parent} {eleve} {classe} {montant} {reste} {retard} {mois} {date} {recu} {lien} {statut} {message} {code} {telephone}';

function template(school, kind) {
  const s = school.settings || {};
  return (s.templates && s.templates[kind]) || DEFAULT_TEMPLATES[kind];
}

function render(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : m));
}

function waLink(phone, body) {
  return `https://wa.me/${String(phone).replace(/\D/g, '')}?text=${encodeURIComponent(body)}`;
}

async function sendSms(to, body) {
  const provider = process.env.SMS_PROVIDER || 'log';
  if (provider === 'log') return { status: 'journalise' };
  if (provider === 'http') {
    const r = await fetch(process.env.SMS_HTTP_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.SMS_HTTP_TOKEN || ''}` },
      body: JSON.stringify({ to, from: process.env.SMS_SENDER || 'KELASI', message: body }),
      signal: AbortSignal.timeout(10000),
    });
    if (!r.ok) throw new Error(`Passerelle SMS : HTTP ${r.status}`);
    return { status: 'envoye' };
  }
  throw new Error(`SMS_PROVIDER inconnu : ${provider}`);
}

async function sendWhatsApp(to, body) {
  const token = process.env.WHATSAPP_TOKEN;
  const id = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !id) return null; // non configuré
  const r = await fetch(`https://graph.facebook.com/v20.0/${id}/messages`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/\D/g, ''), type: 'text', text: { body } }),
    signal: AbortSignal.timeout(10000),
  });
  if (!r.ok) throw new Error(`WhatsApp : HTTP ${r.status}`);
  return { status: 'envoye' };
}

/**
 * Envoie (ou enregistre) un message à un parent et l'archive dans l'historique.
 * Renvoie { id, status, wa } où wa est un lien WhatsApp pré-rempli.
 */
async function send({ school, guardian, studentId = null, kind, body, userId = null, phone = null }) {
  const to = phone || guardian?.phone;
  if (!to) return null;
  const channel = guardian?.channel === 'whatsapp' ? 'whatsapp' : 'sms';
  let status = 'a_envoyer';
  let error = null;
  const auto = plans.plan(school.plan).autoSms && guardian?.channel !== 'aucun';
  if (auto) {
    try {
      const r = channel === 'whatsapp' ? (await sendWhatsApp(to, body)) || (await sendSms(to, body)) : await sendSms(to, body);
      status = r.status;
    } catch (e) {
      status = 'echec';
      error = e.message;
    }
  }
  const id = q.insert('INSERT INTO messages (school_id, guardian_id, student_id, phone, channel, kind, body, status, error, sent_by) VALUES (?,?,?,?,?,?,?,?,?,?)',
    school.id, guardian?.id ?? null, studentId, to, channel, kind, body, status, error, userId);
  return { id, status, error, wa: waLink(to, body) };
}

function primaryGuardians(studentId) {
  return q.all(`SELECT g.* FROM guardians g JOIN student_guardians sg ON sg.guardian_id = g.id
    WHERE sg.student_id = ? ORDER BY sg.is_primary DESC, g.id`, studentId);
}

module.exports = { DEFAULT_TEMPLATES, TEMPLATE_LABELS, VARIABLES, template, render, waLink, send, primaryGuardians, sendSms, sendWhatsApp };
