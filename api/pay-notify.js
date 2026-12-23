// Adresse appelée par CinetPay quand un paiement se termine (POST, parfois GET).
// On ne fait jamais confiance au contenu reçu : le jeton est comparé à celui gardé en base,
// puis le statut est redemandé à CinetPay avant d'ouvrir l'accès.
const P = require('./_pay');

module.exports = async (req, res) => {
  if (req.method === 'GET' && !req.query?.merchant_transaction_id) return P.send(res, 200, { ok: true });
  try {
    const b = req.method === 'GET' ? (req.query || {}) : await P.readBody(req);
    const tx = String(b.merchant_transaction_id || b.cpm_trans_id || b.transaction_id || '').slice(0, 40);
    if (!tx) return P.send(res, 200, { ok: false });
    const pay = await P.sbGet('payments/' + tx);
    if (!pay) return P.send(res, 200, { ok: false });
    if (pay.notifyToken && !P.safeEqual(pay.notifyToken, b.notify_token)) {
      console.warn('pay-notify: jeton invalide pour', tx);
      return P.send(res, 200, { ok: false });
    }
    const out = await P.settle(pay);
    return P.send(res, 200, { ok: true, status: out.status });
  } catch (e) {
    console.error('pay-notify', e.message);
    // 500 pour que CinetPay renvoie la notification plus tard
    return P.send(res, 500, { ok: false });
  }
};
