// Petites aides d'interface (sans dépendance)
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-confirm]');
  if (c && !confirm(c.dataset.confirm)) e.preventDefault();
});
// Cases « tout sélectionner »
document.querySelectorAll('[data-check-all]').forEach((box) => {
  box.addEventListener('change', () => {
    document.querySelectorAll(box.dataset.checkAll).forEach((x) => { x.checked = box.checked; });
  });
});
// Montant : boutons de remplissage rapide
document.querySelectorAll('[data-fill]').forEach((b) => {
  b.addEventListener('click', (e) => {
    e.preventDefault();
    const input = document.querySelector(b.dataset.target);
    input.value = b.dataset.fill;
    input.dispatchEvent(new Event('input'));
  });
});
// Affichage du montant en toutes lettres (aperçu) et du reste après paiement
const amt = document.querySelector('#amount');
if (amt && amt.dataset.balance) {
  const out = document.querySelector('#after');
  const fmt = (n) => n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ') + ' FCFA';
  const upd = () => {
    const v = parseInt(amt.value.replace(/\D/g, ''), 10) || 0;
    const rest = Number(amt.dataset.balance) - v;
    out.textContent = rest < 0 ? 'Montant supérieur au reste à payer !' : 'Reste après ce paiement : ' + fmt(rest);
    out.style.color = rest < 0 ? '#b42318' : '';
  };
  amt.addEventListener('input', upd); upd();
}
// Mode de paiement : référence obligatoire hors espèces
const method = document.querySelector('#method');
if (method) {
  const ref = document.querySelector('#reference-field');
  const upd = () => { ref.style.display = method.value === 'especes' ? 'none' : ''; ref.querySelector('input').required = method.value !== 'especes'; };
  method.addEventListener('change', upd); upd();
}
// Appel : bouton « tous présents »
const allPresent = document.querySelector('#all-present');
if (allPresent) allPresent.addEventListener('click', (e) => {
  e.preventDefault();
  document.querySelectorAll('input[type=radio][value=present]').forEach((r) => { r.checked = true; });
});
// Compteur de caractères SMS
document.querySelectorAll('textarea[data-count]').forEach((t) => {
  const out = document.querySelector(t.dataset.count);
  const upd = () => { const n = t.value.length; out.textContent = n + ' caractères · ' + Math.max(1, Math.ceil(n / 160)) + ' SMS'; };
  t.addEventListener('input', upd); upd();
});
