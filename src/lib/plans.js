'use strict';
/**
 * Formules d'abonnement (prix indicatifs en XAF, à adapter).
 * Paiement annuel = 10 mois facturés pour 12.
 */
const PLANS = {
  essentiel: {
    name: 'Essentiel',
    price: 15000,
    maxStudents: 200,
    autoSms: false,
    description: "Jusqu'à 200 élèves. Gestion complète, reçus, portail parents, rappels via WhatsApp (lien).",
  },
  standard: {
    name: 'Standard',
    price: 30000,
    maxStudents: 600,
    autoSms: true,
    description: "Jusqu'à 600 élèves. Tout l'Essentiel + SMS automatiques (paiements, rappels, absences).",
  },
  premium: {
    name: 'Premium',
    price: 50000,
    maxStudents: Infinity,
    autoSms: true,
    description: 'Élèves illimités. SMS + WhatsApp automatiques, plusieurs caisses, assistance prioritaire.',
  },
};

const TRIAL_DAYS = 30;

function plan(key) {
  return PLANS[key] || PLANS.essentiel;
}

function priceFor(key, months) {
  const p = plan(key).price;
  return months >= 12 ? p * (months - 2 * Math.floor(months / 12)) : p * months;
}

/** État réel d'un abonnement : essai | actif | expire | suspendu */
function status(school, todayStr) {
  if (school.subscription_status === 'suspendu') return 'suspendu';
  if (school.subscription_ends_at < todayStr) return 'expire';
  return school.subscription_status === 'essai' ? 'essai' : 'actif';
}

function daysLeft(school, todayStr) {
  return Math.round((Date.parse(school.subscription_ends_at) - Date.parse(todayStr)) / 86400000);
}

module.exports = { PLANS, TRIAL_DAYS, plan, priceFor, status, daysLeft };
