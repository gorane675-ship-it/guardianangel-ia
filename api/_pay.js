// Guardian Angel IA — outils serveur partagés pour CinetPay (API v1) et Supabase.
// Les secrets viennent uniquement des variables d'environnement Vercel :
//   CINETPAY_API_KEY, CINETPAY_API_PASSWORD, SUPABASE_SERVICE_ROLE_KEY
// (facultatif) CINETPAY_COUNTRY (CI par défaut), SUPABASE_URL, SUPABASE_ANON_KEY, SITE_URL
const crypto = require('crypto');

const SB_URL = process.env.SUPABASE_URL || 'https://fzgpwxaoemqaaxweqrsi.supabase.co';
const SB_ANON = process.env.SUPABASE_ANON_KEY || 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6Z3B3eGFvZW1xYWF4d2VxcnNpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwNjY0NDksImV4cCI6MjExMTY0MjQ0OX0._XS_k5f9lOLJnsfNTpHQdNXtzPt_5o1xKPTThXhTJS0';
const DAY = 86400000;

function env(name) {
  const v = (process.env[name] || '').replace(/\s+/g, '');
  if (!v) { const e = new Error('Configuration manquante sur le serveur : ' + name); e.code = 'CONFIG'; throw e; }
  return v;
}
function cpBase() {
  return env('CINETPAY_API_KEY').startsWith('sk_live_') ? 'https://api.cinetpay.co' : 'https://api.cinetpay.net';
}
function siteUrl(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  return 'https://' + host;
}

async function fetchJson(url, opts = {}, ms = 20000) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try {
    const r = await fetch(url, { ...opts, signal: ac.signal });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text.slice(0, 300) }; }
    return { status: r.status, data };
  } finally { clearTimeout(t); }
}

// ---------- CinetPay ----------
let tokenCache = null; // { token, exp } — reste en mémoire le temps de vie de la fonction
async function cpToken(force) {
  if (!force && tokenCache && tokenCache.exp > Date.now()) return tokenCache.token;
  const r = await fetchJson(cpUrl('/v1/oauth/login'), {
    method: 'POST', headers: cpHeaders(),
    body: JSON.stringify({ api_key: env('CINETPAY_API_KEY'), api_password: (process.env.CINETPAY_API_PASSWORD ? env('CINETPAY_API_PASSWORD') : env('CINETPAY_SECRET_KEY')) })
  });
  const tok = r.data && (r.data.access_token || (r.data.data && r.data.data.access_token));
  if (!tok) { const e = new Error('Connexion CinetPay refusée (clé ou mot de passe API).'); e.code = 'CP_AUTH'; e.detail = r.data; throw e; }
  tokenCache = { token: tok, exp: Date.now() + 23 * 3600000 };
  return tok;
}
// Si CINETPAY_RELAY_URL est défini, les appels passent par le relais Render (adresse IP fixe autorisée chez CinetPay).
function cpUrl(path) { const r = (process.env.CINETPAY_RELAY_URL || '').trim().replace(/\/$/, ''); return (r || cpBase()) + path; }
function cpHeaders(extra) {
  const h = { Accept: 'application/json', 'Content-Type': 'application/json', ...extra };
  if ((process.env.CINETPAY_RELAY_URL || '').trim()) { h['x-relay-token'] = env('CINETPAY_RELAY_TOKEN'); h['x-cinetpay-base'] = cpBase(); }
  return h;
}
async function cpCall(method, path, body) {
  for (let i = 0; i < 2; i++) {
    const tok = await cpToken(i > 0);
    const r = await fetchJson(cpUrl(path), {
      method, headers: cpHeaders({ Authorization: 'Bearer ' + tok }),
      body: body ? JSON.stringify(body) : undefined
    });
    const code = r.data && r.data.code;
    if ((r.status === 401 || code === 1003) && i === 0) continue; // jeton expiré : on recommence une fois
    return r;
  }
}
async function cpStatus(merchantTx) {
  const r = await cpCall('GET', '/v1/payment/' + encodeURIComponent(merchantTx));
  const d = (r && r.data) || {};
  return { status: String(d.status || (d.data && d.data.status) || 'UNKNOWN').toUpperCase(), raw: d };
}

// ---------- Supabase (clé service, côté serveur seulement) ----------
function sbHeaders(extra) {
  const k = env('SUPABASE_SERVICE_ROLE_KEY');  // espaces et retours à la ligne collés par erreur retirés
  // Clé « service_role » (eyJ…) ou nouvelle clé secrète (sb_secret_…) : les deux sont acceptées
  const h = { apikey: k, 'Content-Type': 'application/json', ...extra };
  if (k.startsWith('eyJ')) h.Authorization = 'Bearer ' + k;
  return h;
}
async function sbGet(path) {
  const r = await fetchJson(`${SB_URL}/rest/v1/ga_docs?path=eq.${encodeURIComponent(path)}&select=data`, { headers: sbHeaders() });
  if (r.status >= 400) { const e = new Error('Base de données indisponible.'); e.detail = r.data; throw e; }
  return Array.isArray(r.data) && r.data[0] ? r.data[0].data : null;
}
async function sbSet(path, data) {
  const r = await fetchJson(`${SB_URL}/rest/v1/ga_docs?on_conflict=path`, {
    method: 'POST', headers: sbHeaders({ Prefer: 'resolution=merge-duplicates,return=minimal' }),
    body: JSON.stringify({ path, data, updated_at: new Date().toISOString() })
  });
  if (r.status >= 400) { const e = new Error('Écriture impossible en base.'); e.detail = r.data; throw e; }
}
// Vérifie le jeton de session envoyé par l'application et renvoie l'utilisateur.
async function sbUser(req) {
  const h = req.headers.authorization || '';
  const tok = h.startsWith('Bearer ') ? h.slice(7) : '';
  if (!tok) return null;
  const r = await fetchJson(`${SB_URL}/auth/v1/user`, { headers: { apikey: SB_ANON, Authorization: 'Bearer ' + tok } });
  return r.status === 200 && r.data && r.data.id ? r.data : null;
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

// Ouvre (ou prolonge) l'accès payant. Idempotent : un paiement déjà appliqué n'est jamais compté deux fois.
async function activate(pay, cpRaw) {
  if (pay.applied) return pay;
  const acct = (await sbGet('accounts/' + pay.uid)) || {};
  // Un administrateur garde toujours son rôle
  const adm = await fetchJson(`${SB_URL}/rest/v1/ga_admins?uid=eq.${encodeURIComponent(pay.uid)}&select=uid`, { headers: sbHeaders() });
  if (Array.isArray(adm.data) && adm.data.length) acct.role = 'admin';
  const now = Date.now();
  const base = acct.plan === 'payant' && acct.until && acct.until > now ? acct.until : now;
  const until = base + pay.days * DAY;
  await sbSet('accounts/' + pay.uid, {
    role: acct.role && acct.role !== 'aucun' ? acct.role : 'client',
    org: acct.org || '', freq: acct.freq || 'mensuel', at: acct.at || now,
    ...acct, plan: 'payant', until, paidPlan: pay.planId, lastPayment: pay.tx
  });
  const done = { ...pay, status: 'SUCCESS', applied: true, appliedAt: now, until, operator: (cpRaw && (cpRaw.payment_method || cpRaw.operator)) || null };
  await sbSet('payments/' + pay.tx, done);
  // La demande d'accès éventuelle n'a plus lieu d'être
  try {
    await fetchJson(`${SB_URL}/rest/v1/ga_docs?path=eq.${encodeURIComponent('requests/' + pay.uid)}`, { method: 'DELETE', headers: sbHeaders() });
  } catch {}
  return done;
}

// Interroge CinetPay et applique le résultat au paiement enregistré.
async function settle(pay) {
  if (pay.applied) return pay;
  const st = await cpStatus(pay.tx);
  if (st.status === 'SUCCESS') return activate(pay, st.raw);
  if (['FAILED', 'EXPIRED', 'INSUFFICIENT_BALANCE'].includes(st.status) && pay.status !== st.status) {
    const upd = { ...pay, status: st.status, checkedAt: Date.now() };
    await sbSet('payments/' + pay.tx, upd);
    return upd;
  }
  return { ...pay, status: st.status === 'UNKNOWN' ? pay.status : st.status };
}

function send(res, code, obj) {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(obj));
}
async function readBody(req) {
  if (req.body !== undefined) {
    if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch { return Object.fromEntries(new URLSearchParams(req.body)); } }
    return req.body || {};
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const s = Buffer.concat(chunks).toString('utf8');
  try { return JSON.parse(s); } catch { return Object.fromEntries(new URLSearchParams(s)); }
}

module.exports = { env, siteUrl, cpCall, cpStatus, sbGet, sbSet, sbUser, safeEqual, activate, settle, send, readBody, DAY };
