// POST /api/admin-redeploy — relance le déploiement Vercel (Deploy Hook) ; réservé aux administrateurs connectés.
// Variable à créer dans Vercel : VERCEL_DEPLOY_HOOK (Settings › Git › Deploy Hooks).
const P = require('./_pay');
const SB_URL = process.env.SUPABASE_URL || 'https://fzgpwxaoemqaaxweqrsi.supabase.co';
module.exports = async (req, res) => {
  if (req.method !== 'POST') return P.send(res, 405, { ok: false, message: 'Méthode non autorisée.' });
  try {
    const user = await P.sbUser(req);
    if (!user) return P.send(res, 401, { ok: false, message: 'Connectez-vous.' });
    const k = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\s+/g, '');
    const h = { apikey: k }; if (k.startsWith('eyJ')) h.Authorization = 'Bearer ' + k;
    const r = await fetch(`${SB_URL}/rest/v1/ga_admins?uid=eq.${encodeURIComponent(user.id)}&select=uid`, { headers: h });
    const a = await r.json().catch(() => []);
    if (!Array.isArray(a) || !a.length) return P.send(res, 403, { ok: false, message: 'Réservé à l’administrateur.' });
    const hook = (process.env.VERCEL_DEPLOY_HOOK || '').trim();
    if (!hook) return P.send(res, 503, { ok: false, message: 'Variable VERCEL_DEPLOY_HOOK absente : créez un Deploy Hook dans Vercel (Settings › Git) et collez son adresse dans cette variable.' });
    const d = await fetch(hook, { method: 'POST' }).catch(() => null);
    return P.send(res, d && d.ok ? 200 : 502, { ok: !!(d && d.ok), message: d && d.ok ? 'Déploiement lancé. Une fois terminé, utilisez « Push-Update » pour mettre à jour tous les appareils.' : 'Le déploiement n’a pas démarré.' });
  } catch (e) { return P.send(res, 500, { ok: false, message: 'Erreur serveur.' }); }
};
