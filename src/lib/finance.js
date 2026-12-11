'use strict';
/**
 * Calcul des frais de scolarité : échéancier, répartition automatique des paiements
 * (acomptes / paiements partiels), soldes restants et retards.
 *
 * Règle : chaque paiement solde d'abord les frais d'inscription, puis les autres frais,
 * puis les mensualités dans l'ordre chronologique. Ainsi un acompte de 15 000 sur
 * une mensualité de 25 000 apparaît « partiel » avec 10 000 restants.
 */
const { q } = require('../db');
const { addMonths, monthLabel, today } = require('./format');

function schedule(enr, cls, year) {
  const items = [];
  if (cls.enrollment_fee > 0 && !enr.exempt_enrollment_fee) {
    items.push({ key: 'inscription', label: enr.kind === 'reinscription' ? 'Frais de réinscription' : "Frais d'inscription", amount: cls.enrollment_fee, due: year.start_date });
  }
  if (cls.other_fee > 0) {
    items.push({ key: 'autres', label: cls.other_fee_label || 'Autres frais', amount: cls.other_fee, due: year.start_date });
  }
  const monthly = Math.max(0, cls.monthly_fee - (enr.monthly_discount || 0));
  if (monthly > 0) {
    for (let i = 0; i < year.months_count; i++) {
      const ym = addMonths(year.first_month, i);
      items.push({ key: ym, label: monthLabel(ym), amount: monthly, due: `${ym}-${String(year.due_day).padStart(2, '0')}`, month: true });
    }
  }
  return items;
}

function allocate(items, totalPaid, asOf = today()) {
  let left = totalPaid;
  let due = 0, overdue = 0, overdueCount = 0;
  const out = items.map((it) => {
    const paid = Math.min(it.amount, Math.max(0, left));
    left -= paid;
    const rest = it.amount - paid;
    const isDue = it.due <= asOf;
    if (isDue) due += it.amount;
    const late = isDue && rest > 0;
    if (late) { overdue += rest; overdueCount++; }
    return { ...it, paid, rest, status: rest === 0 ? 'paye' : paid > 0 ? 'partiel' : 'impaye', late };
  });
  const total = items.reduce((s, i) => s + i.amount, 0);
  const next = out.find((i) => i.rest > 0) || null;
  return {
    items: out,
    total,
    paid: totalPaid,
    balance: Math.max(0, total - totalPaid),
    credit: Math.max(0, left),
    dueToDate: due,
    overdue,
    overdueCount,
    next,
    overdueLabels: out.filter((i) => i.late).map((i) => i.label),
  };
}

function account(enrollmentId, asOf) {
  const e = q.get(`SELECT e.*, c.enrollment_fee, c.monthly_fee, c.other_fee, c.other_fee_label,
      y.start_date, y.first_month, y.months_count, y.due_day
    FROM enrollments e JOIN classes c ON c.id = e.class_id JOIN school_years y ON y.id = e.school_year_id
    WHERE e.id = ?`, enrollmentId);
  if (!e) return null;
  const paid = q.get("SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE enrollment_id = ? AND status = 'valide'", enrollmentId).s;
  return allocate(schedule(e, e, e), paid, asOf);
}

/** Situation financière de tous les élèves d'une année (optionnellement d'une classe). */
function accounts(schoolId, yearId, { classId, asOf } = {}) {
  const rows = q.all(`SELECT e.id AS enrollment_id, e.student_id, e.kind, e.monthly_discount, e.exempt_enrollment_fee, e.status AS enr_status,
      s.first_name, s.last_name, s.matricule, s.gender,
      c.id AS class_id, c.name AS class_name, c.enrollment_fee, c.monthly_fee, c.other_fee, c.other_fee_label,
      y.start_date, y.first_month, y.months_count, y.due_day,
      COALESCE((SELECT SUM(p.amount) FROM payments p WHERE p.enrollment_id = e.id AND p.status = 'valide'), 0) AS paid_total
    FROM enrollments e
    JOIN students s ON s.id = e.student_id
    JOIN classes c ON c.id = e.class_id
    JOIN school_years y ON y.id = e.school_year_id
    WHERE e.school_id = ? AND e.school_year_id = ? AND e.status = 'actif' ${classId ? 'AND e.class_id = ?' : ''}
    ORDER BY c.name, s.last_name, s.first_name`, ...[schoolId, yearId, ...(classId ? [classId] : [])]);
  return rows.map((r) => ({ ...r, acc: allocate(schedule(r, r, r), r.paid_total, asOf) }));
}

module.exports = { schedule, allocate, account, accounts };
