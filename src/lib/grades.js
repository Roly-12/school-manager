'use strict';
/**
 * Notes, moyennes et classements.
 * - Toutes les notes sont ramenées sur 20.
 * - Moyenne d'une matière = moyenne pondérée des évaluations (poids de l'évaluation ;
 *   par défaut interrogation 1, devoir 1, composition 2).
 * - Moyenne générale = moyenne des matières pondérée par les coefficients.
 */
const { q } = require('../db');
const { round2 } = require('./format');

const KIND_WEIGHTS = { interrogation: 1, devoir: 1, composition: 2 };
const KIND_LABELS = { interrogation: 'Interrogation', devoir: 'Devoir', composition: 'Composition' };

function mention(avg) {
  if (avg == null) return '';
  if (avg >= 16) return 'Très bien — Félicitations';
  if (avg >= 14) return "Bien — Tableau d'honneur";
  if (avg >= 12) return 'Assez bien — Encouragements';
  if (avg >= 10) return 'Passable';
  return 'Insuffisant';
}

function rankLabel(r, gender) {
  if (!r) return '';
  return r === 1 ? (gender === 'F' ? '1ère' : '1er') : `${r}e`;
}

/** Résultats de la classe pour un trimestre : moyennes par matière, générale, rang. */
function termResults(classId, term) {
  const subjects = q.all('SELECT s.*, t.first_name AS t_first, t.last_name AS t_last FROM subjects s LEFT JOIN teachers t ON t.id = s.teacher_id WHERE s.class_id = ? ORDER BY s.id', classId);
  const students = q.all(`SELECT e.id AS enrollment_id, s.id AS student_id, s.first_name, s.last_name, s.gender, s.matricule, s.birth_date
    FROM enrollments e JOIN students s ON s.id = e.student_id WHERE e.class_id = ? AND e.status = 'actif' ORDER BY s.last_name, s.first_name`, classId);
  const evals = q.all('SELECT * FROM evaluations WHERE class_id = ? AND term = ?', classId, term);
  const grades = evals.length
    ? q.all(`SELECT g.* FROM grades g WHERE g.evaluation_id IN (${evals.map(() => '?').join(',')})`, ...evals.map((e) => e.id))
    : [];
  const byEval = new Map(evals.map((e) => [e.id, e]));
  const acc = new Map(); // enrollment -> subject -> {sum, w}
  for (const g of grades) {
    if (g.score == null || g.absent) continue;
    const ev = byEval.get(g.evaluation_id);
    const k = `${g.enrollment_id}:${ev.subject_id}`;
    const a = acc.get(k) || { sum: 0, w: 0 };
    a.sum += (g.score / ev.max_score) * 20 * ev.weight;
    a.w += ev.weight;
    acc.set(k, a);
  }
  const rows = students.map((st) => {
    let sum = 0, coefs = 0;
    const subj = {};
    for (const s of subjects) {
      const a = acc.get(`${st.enrollment_id}:${s.id}`);
      const avg = a && a.w ? a.sum / a.w : null;
      subj[s.id] = avg == null ? null : round2(avg);
      if (avg != null) { sum += avg * s.coefficient; coefs += s.coefficient; }
    }
    return { ...st, subjects: subj, average: coefs ? round2(sum / coefs) : null, totalPoints: round2(sum), totalCoef: coefs };
  });
  const ranked = rows.filter((r) => r.average != null).sort((a, b) => b.average - a.average);
  ranked.forEach((r, i) => { r.rank = i > 0 && ranked[i - 1].average === r.average ? ranked[i - 1].rank : i + 1; });
  // Rang par matière + stats de classe
  const subjectStats = {};
  for (const s of subjects) {
    const vals = rows.map((r) => r.subjects[s.id]).filter((v) => v != null);
    subjectStats[s.id] = vals.length ? { avg: round2(vals.reduce((x, y) => x + y, 0) / vals.length), min: Math.min(...vals), max: Math.max(...vals) } : null;
  }
  const avgs = ranked.map((r) => r.average);
  const stats = {
    classAverage: avgs.length ? round2(avgs.reduce((x, y) => x + y, 0) / avgs.length) : null,
    best: avgs.length ? avgs[0] : null,
    worst: avgs.length ? avgs[avgs.length - 1] : null,
    passed: avgs.filter((a) => a >= 10).length,
    graded: avgs.length,
  };
  for (const r of rows) r.mention = mention(r.average);
  return { subjects, rows, ranked, subjectStats, stats, evaluations: evals };
}

module.exports = { KIND_WEIGHTS, KIND_LABELS, mention, rankLabel, termResults };
