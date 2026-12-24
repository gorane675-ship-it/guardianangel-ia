// GET /api/pay-health — vérifie la configuration du paiement sans rien révéler des clés.
const P = require('./_pay');
module.exports = async (req, res) => {
  const out = { cinetpay: 'non vérifié', supabase: 'non vérifié', mode: (process.env.CINETPAY_API_KEY || '').startsWith('sk_live_') ? 'production' : 'test', offres: 0 };
  try { await P.cpCall('GET', '/v1/payment/GA-HEALTH-CHECK'); out.cinetpay = 'ok'; }
  catch (e) { out.cinetpay = e.code === 'CP_AUTH' ? 'clé ou mot de passe API refusé' : e.code === 'CONFIG' ? e.message : 'injoignable'; }
  try { const c = await P.sbGet('config/plans'); out.supabase = 'ok'; out.offres = ((c && c.items) || []).filter(p => p.active !== false).length; }
  catch (e) { out.supabase = e.code === 'CONFIG' ? e.message : 'clé refusée ou base injoignable'; }
  P.send(res, 200, out);
};
