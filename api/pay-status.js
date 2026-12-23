// GET /api/pay-status?tx=...  — appelé par l'application au retour de CinetPay.
// Vérifie le paiement auprès de CinetPay et ouvre l'accès si besoin (au cas où la notification tarde).
const P = require('./_pay');

module.exports = async (req, res) => {
  try {
    const user = await P.sbUser(req);
    if (!user) return P.send(res, 401, { ok: false, message: 'Connectez-vous.' });
    const tx = String((req.query && req.query.tx) || '').slice(0, 40);
    const pay = tx && await P.sbGet('payments/' + tx);
    if (!pay || pay.uid !== user.id) return P.send(res, 404, { ok: false, message: 'Paiement introuvable.' });
    const out = await P.settle(pay);
    return P.send(res, 200, { ok: true, status: out.status, applied: !!out.applied, until: out.until || null, label: out.label, amount: out.amount });
  } catch (e) {
    console.error('pay-status', e.message);
    return P.send(res, 500, { ok: false, message: 'Vérification impossible pour le moment.' });
  }
};
