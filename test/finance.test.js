'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
require('./helpers');
const finance = require('../src/lib/finance');
const fmt = require('../src/lib/format');

const year = { start_date: '2026-09-01', first_month: '2026-09', months_count: 10, due_day: 5 };
const cls = { enrollment_fee: 20000, monthly_fee: 25000, other_fee: 0 };

test('échéancier : inscription + 10 mensualités', () => {
  const items = finance.schedule({ kind: 'inscription' }, cls, year);
  assert.equal(items.length, 11);
  assert.equal(items[0].key, 'inscription');
  assert.equal(items[1].label, 'Septembre 2026');
  assert.equal(items[10].label, 'Juin 2027');
  assert.equal(items[10].due, '2027-06-05');
});

test('réduction mensuelle et dispense des frais d\'inscription', () => {
  const items = finance.schedule({ monthly_discount: 5000, exempt_enrollment_fee: 1 }, cls, year);
  assert.equal(items.length, 10);
  assert.equal(items[0].amount, 20000);
});

test('acompte : le paiement couvre l\'inscription puis les mois dans l\'ordre', () => {
  const items = finance.schedule({}, cls, year);
  const acc = finance.allocate(items, 35000, '2026-10-20');
  assert.equal(acc.items[0].status, 'paye');
  assert.equal(acc.items[1].status, 'partiel');
  assert.equal(acc.items[1].rest, 10000);
  assert.equal(acc.items[2].status, 'impaye');
  // Dû au 20 octobre : inscription + septembre + octobre = 70 000 ; payé 35 000
  assert.equal(acc.dueToDate, 70000);
  assert.equal(acc.overdue, 35000);
  assert.deepEqual(acc.overdueLabels, ['Septembre 2026', 'Octobre 2026']);
  assert.equal(acc.balance, 270000 - 35000);
  assert.equal(acc.next.key, '2026-09');
});

test('élève à jour : aucun retard avant l\'échéance', () => {
  const acc = finance.allocate(finance.schedule({}, cls, year), 45000, '2026-10-04');
  assert.equal(acc.overdue, 0);
});

test('format XAF, téléphones du Congo et montants en lettres', () => {
  assert.equal(fmt.money(125000), '125 000 FCFA');
  assert.equal(fmt.phone('06 123 45 67'), '+242061234567');
  assert.equal(fmt.phone('+242 05 500 11 22'), '+242055001122');
  assert.equal(fmt.phone('00242061234567'), '+242061234567');
  assert.equal(fmt.phoneDisplay('+242061234567'), '+242 06 123 45 67');
  assert.equal(fmt.words(25000), 'vingt-cinq mille');
  assert.equal(fmt.words(180000), 'cent quatre-vingt mille');
  assert.equal(fmt.words(1271), 'mille deux cent soixante et onze');
});
