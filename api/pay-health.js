// GET /api/pay-health — vérifie la configuration du paiement sans rien révéler des clés.
const P = require('./_pay');
module.exports = async (req, res) => {
  const out = { relais: (process.env.CINETPAY_RELAY_URL || '').trim() ? 'oui' : 'non', cinetpay: 'non vérifié', supabase: 'non vérifié', mode: (process.env.CINETPAY_API_KEY || '').startsWith('sk_live_') ? 'production' : 'test', offres: 0 };
  try { await P.cpCall('GET', '/v1/payment/GA-HEALTH-CHECK'); out.cinetpay = 'ok'; }
  catch (e) { out.cinetpay = e.code === 'CP_AUTH' ? 'clé ou mot de passe API refusé' : e.code === 'CONFIG' ? e.message : 'injoignable'; out.cinetpayDetail = e.detail ? { code: e.detail.code, status: e.detail.status, message: e.detail.message || e.detail.description } : 'erreur'; }
  try { const c = await P.sbGet('config/plans'); out.supabase = 'ok'; out.offres = ((c && c.items) || []).filter(p => p.active !== false).length; }
  catch (e) { out.supabase = e.code === 'CONFIG' ? e.message : 'clé refusée ou base injoignable'; out.supabaseDetail = e.detail ? { code: e.detail.code, message: e.detail.message || e.detail.hint } : 'erreur'; }
  const k = process.env.SUPABASE_SERVICE_ROLE_KEY || '', a = process.env.CINETPAY_API_KEY || '';
  out.formats = { supabase: k.startsWith('eyJ') ? 'jwt' : k.startsWith('sb_secret_') ? 'sb_secret' : k.startsWith('sb_publishable_') ? 'publishable (mauvaise clé)' : 'inconnu', supabaseHasSpaces: /\s/.test(k), cinetpay: a.startsWith('sk_live_') ? 'live' : a.startsWith('sk_test_') ? 'test' : 'inconnu', password: !!(process.env.CINETPAY_API_PASSWORD || process.env.CINETPAY_SECRET_KEY) };
  P.send(res, 200, out);
};
