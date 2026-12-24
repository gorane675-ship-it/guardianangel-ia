// POST /api/pay-init  { plan }  — en-tête Authorization: Bearer <jeton Supabase>
// Le prix vient de config/plans (fixé par l'administrateur), jamais du navigateur.
const P = require('./_pay');

module.exports = async (req, res) => {
  if (req.method !== 'POST') return P.send(res, 405, { ok: false, message: 'Méthode non autorisée.' });
  try {
    const user = await P.sbUser(req);
    if (!user) return P.send(res, 401, { ok: false, message: 'Connectez-vous pour vous abonner.' });
    const body = await P.readBody(req);
    const cfg = (await P.sbGet('config/plans')) || {};
    if (cfg.mode === 'direct') return P.send(res, 400, { ok: false, message: "Le paiement CinetPay est désactivé : utilisez les numéros de paiement direct affichés." });
    const plan = (cfg.items || []).find(p => p && p.id === body.plan && p.active !== false);
    if (!plan) return P.send(res, 400, { ok: false, message: "Cette offre n'est pas disponible. L'administrateur doit d'abord fixer les prix." });
    const amount = Math.round(Number(plan.price));
    const days = Math.round(Number(plan.days));
    if (!(amount >= 100 && amount <= 2500000) || !(days >= 1 && days <= 3660))
      return P.send(res, 400, { ok: false, message: 'Offre mal configurée (prix entre 100 et 2 500 000 FCFA).' });

    const tx = ('GA' + Date.now().toString(36) + require('crypto').randomBytes(4).toString('hex')).toUpperCase().slice(0, 30);
    const site = P.siteUrl(req);
    const meta = user.user_metadata || {};
    const full = String(meta.name || meta.full_name || (user.email || '').split('@')[0] || 'Client').trim();
    const parts = full.split(/\s+/);
    const pad = s => (s && s.length >= 2 ? s : (s || '') + 'GA').slice(0, 60);
    const first = pad(parts[0]);
    const last = pad(parts.slice(1).join(' ') || 'Client');

    const r = await P.cpCall('POST', '/v1/payment', {
      currency: 'XOF',
      merchant_transaction_id: tx,
      amount,
      lang: body.lang === 'en' ? 'en' : 'fr',
      designation: ('Guardian Angel IA — ' + (plan.label || plan.id)).slice(0, 255),
      client_email: user.email,
      client_first_name: first,
      client_last_name: last,
      success_url: `${site}/app.html?pay=ok&tx=${tx}`,
      failed_url: `${site}/app.html?pay=ko&tx=${tx}`,
      notify_url: `${site}/api/pay-notify`,
      channel: 'PUSH'
    });
    const d = (r && r.data) || {};
    const url = d.payment_url || (d.data && d.data.payment_url);
    if (!url) {
      console.error('CinetPay init', r && r.status, JSON.stringify(d).slice(0, 500));
      return P.send(res, 502, { ok: false, message: 'CinetPay n\'a pas pu créer le paiement' + (d.description || d.message ? ' : ' + (d.description || d.message) : '.') });
    }
    await P.sbSet('payments/' + tx, {
      tx, uid: user.id, email: user.email, planId: plan.id, label: plan.label || plan.id, amount, currency: 'XOF', days,
      status: 'INITIATED', createdAt: Date.now(),
      notifyToken: d.notify_token || (d.data && d.data.notify_token) || null,
      cpTransactionId: d.transaction_id || (d.data && d.data.transaction_id) || null
    });
    return P.send(res, 200, { ok: true, tx, url });
  } catch (e) {
    console.error('pay-init', e.message, e.detail ? JSON.stringify(e.detail).slice(0, 300) : '');
    return P.send(res, e.code === 'CONFIG' ? 503 : 500, { ok: false, message: e.code === 'CONFIG' ? 'Paiement pas encore configuré sur le serveur.' : e.message });
  }
};
