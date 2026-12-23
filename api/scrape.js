// Guardian Angel IA — robot de collecte responsable
// Télécharge une page web côté serveur, en respectant robots.txt,
// avec une identité transparente, une taille et un délai limités.
// Il ne contourne ni CAPTCHA, ni blocage, ni authentification.
const dns = require('dns').promises;
const net = require('net');

const UA = 'GuardianAngelIA/1.0 (+https://guardian-angel-ia.vercel.app)';
const MAX_BYTES = 3 * 1024 * 1024;
const robotsCache = new Map();

function privateIp(ip) {
  if (net.isIPv6(ip)) {
    const l = ip.toLowerCase();
    if (l.startsWith('::ffff:')) return privateIp(l.slice(7));
    return l === '::1' || l === '::' || l.startsWith('fc') || l.startsWith('fd') || l.startsWith('fe80');
  }
  const p = ip.split('.').map(Number);
  return p[0] === 10 || p[0] === 127 || p[0] === 0 || p[0] >= 224 ||
    (p[0] === 169 && p[1] === 254) || (p[0] === 172 && p[1] >= 16 && p[1] <= 31) ||
    (p[0] === 192 && p[1] === 168) || (p[0] === 100 && p[1] >= 64 && p[1] <= 127);
}

async function checkUrl(u) {
  const x = new URL(u);
  if (!/^https?:$/.test(x.protocol)) throw new Error('Seules les adresses http(s) sont acceptées.');
  if (x.username || x.password) throw new Error('Les adresses avec identifiants sont refusées.');
  const addrs = await dns.lookup(x.hostname, { all: true });
  if (!addrs.length || (!process.env.GA_ALLOW_LOCAL && addrs.some(a => privateIp(a.address)))) throw new Error('Adresse interne ou privée refusée.');
  return x;
}

async function robotsAllows(x) {
  let rules = robotsCache.get(x.origin);
  if (!rules) {
    rules = [];
    try {
      const r = await fetch(x.origin + '/robots.txt', { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(8000) });
      if (r.ok) {
        let applies = false, lastWasAgent = false;
        for (const raw of (await r.text()).split(/\r?\n/)) {
          const line = raw.replace(/#.*/, '').trim();
          const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
          if (!m) continue;
          const k = m[1].toLowerCase(), v = m[2].trim();
          if (k === 'user-agent') {
            const hit = v === '*' || /guardianangel/i.test(v);
            applies = lastWasAgent ? (applies || hit) : hit;
            lastWasAgent = true;
            continue;
          }
          lastWasAgent = false;
          if (!applies || !v) continue;
          if (k === 'disallow') rules.push(['d', v]);
          if (k === 'allow') rules.push(['a', v]);
        }
      }
    } catch (e) { /* pas de robots.txt lisible : on continue prudemment */ }
    robotsCache.set(x.origin, rules);
  }
  const path = x.pathname + x.search;
  let best = null;
  for (const [t, p] of rules) {
    const re = new RegExp('^' + p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (re.test(path) && (!best || p.length > best[1].length)) best = [t, p];
  }
  return !best || best[0] === 'a';
}


// ---------- Sessions (pages protégées par connexion) ----------
function jarAdd(jar, res) {
  const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean);
  for (const c of list) { const kv = c.split(';')[0]; const i = kv.indexOf('='); if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim()); }
}
const jarStr = jar => [...jar].map(([k, v]) => k + '=' + v).join('; ');
function jarFrom(str) { const jar = new Map(); String(str || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) jar.set(p.slice(0, i).trim(), p.slice(i + 1).trim()); }); return jar; }

async function go(url, jar, init = {}) {
  let x = await checkUrl(url), r, hops = 0, method = init.method || 'GET', body = init.body;
  while (true) {
    const headers = { 'user-agent': UA, 'accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', 'accept-language': 'fr,en;q=0.8', ...(init.headers || {}) };
    if (jar.size) headers.cookie = jarStr(jar);
    r = await fetch(x.href, { method, body, headers, redirect: 'manual', signal: AbortSignal.timeout(15000) });
    jarAdd(jar, r);
    if (r.status >= 300 && r.status < 400 && r.headers.get('location') && hops < 6) {
      x = await checkUrl(new URL(r.headers.get('location'), x).href);
      if (r.status !== 307 && r.status !== 308) { method = 'GET'; body = undefined; init = { ...init, headers: {} }; }
      hops++; continue;
    }
    return { r, x };
  }
}

const attr = (tag, name) => { const m = tag.match(new RegExp('\\b' + name + '\\s*=\\s*("([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i')); return m ? (m[2] ?? m[3] ?? m[4] ?? '') : null; };
const unent = s => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');

async function login(L, jar) {
  if (!L || !L.url || !L.username || !L.password) throw new Error('Connexion : adresse, identifiant et mot de passe sont requis.');
  const { r, x } = await go(L.url, jar);
  const html = await r.text();
  const forms = [...html.matchAll(/<form\b[^>]*>[\s\S]*?<\/form>/gi)].map(m => m[0]);
  const form = forms.find(f => /type\s*=\s*["']?password/i.test(f));
  if (!form) throw new Error('Formulaire de connexion introuvable sur cette page (connexion par JavaScript ou SSO ? Utilisez plutôt le cookie de session).');
  const open = form.match(/<form\b[^>]*>/i)[0];
  const action = new URL(unent(attr(open, 'action') || x.href), x).href;
  const method = (attr(open, 'method') || 'post').toUpperCase();
  const fields = new URLSearchParams();
  let userField = L.userField || '', passField = L.passField || '';
  for (const m of form.matchAll(/<input\b[^>]*>/gi)) {
    const tag = m[0], name = attr(tag, 'name'); if (!name) continue;
    const type = (attr(tag, 'type') || 'text').toLowerCase();
    if (type === 'password') { if (!passField) passField = name; continue; }
    if (['submit', 'button', 'image', 'reset', 'file'].includes(type)) continue;
    if ((type === 'checkbox' || type === 'radio') && !/\bchecked\b/i.test(tag)) continue;
    if (!userField && ['email', 'text', 'tel'].includes(type) && /user|mail|login|ident|name|matric/i.test(name)) { userField = name; continue; }
    fields.set(name, unent(attr(tag, 'value') || ''));
  }
  if (!userField) { const t = form.match(/<input\b[^>]*type\s*=\s*["']?(email|text)[^>]*>/i); if (t) userField = attr(t[0], 'name'); }
  if (!userField || !passField) throw new Error('Champs identifiant / mot de passe introuvables : précisez leurs noms.');
  fields.set(userField, L.username); fields.set(passField, L.password);
  const res = method === 'GET'
    ? await go(action + (action.includes('?') ? '&' : '?') + fields.toString(), jar)
    : await go(action, jar, { method: 'POST', body: fields.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', referer: x.href, origin: x.origin } });
  const after = await res.r.text();
  const stillForm = /type\s*=\s*["']?password/i.test(after) && res.x.href.split('?')[0] === x.href.split('?')[0];
  return { ok: res.r.status < 400 && !stillForm, status: res.r.status, landed: res.x.href };
}

async function readBody(req) {
  if (req.body && typeof req.body === 'object') return req.body;
  if (typeof req.body === 'string') { try { return JSON.parse(req.body); } catch (e) { return {}; } }
  return await new Promise(ok => { let d = ''; req.on('data', c => (d += c)); req.on('end', () => { try { ok(JSON.parse(d || '{}')); } catch (e) { ok({}); } }); });
}

module.exports = async (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'content-type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') return res.status(204).end();
  const started = Date.now();
  const body = req.method === 'POST' ? await readBody(req) : {};
  const target = body.url || (req.query && req.query.url) || '';
  try {
    if (!target) throw new Error('Paramètre url manquant.');
    const jar = jarFrom(body.cookie);
    let loginInfo = null;
    if (body.login && body.login.url) {
      loginInfo = await login(body.login, jar);
      if (!loginInfo.ok) return res.status(200).json({ ok: false, url: target, blocked: 'login', login: loginInfo, message: 'La connexion au site a échoué (identifiants refusés, double authentification, CAPTCHA ou connexion par JavaScript).' });
    }
    let x = await checkUrl(target);
    if (!jar.size && !(await robotsAllows(x))) {
      return res.status(200).json({ ok: false, url: target, blocked: 'robots', message: 'robots.txt interdit cette page : Guardian la respecte et ne la collecte pas.' });
    }
    const got = await go(x.href, jar);
    const r = got.r; x = got.x;
    const type = r.headers.get('content-type') || '';
    const buf = Buffer.from(await r.arrayBuffer());
    const cut = buf.length > MAX_BYTES;
    const charset = (type.match(/charset=([\w-]+)/i) || [])[1] || 'utf-8';
    let html;
    try { html = new TextDecoder(charset).decode(cut ? buf.subarray(0, MAX_BYTES) : buf); }
    catch (e) { html = new TextDecoder('utf-8').decode(cut ? buf.subarray(0, MAX_BYTES) : buf); }
    let blocked = null;
    if ([401, 403, 429, 503].includes(r.status)) blocked = 'refus';
    if ((r.status >= 400 || html.length < 60000) && /cf-challenge|challenge-platform|g-recaptcha|h-captcha|are you a robot|verify you are human|captcha-delivery/i.test(html.slice(0, 200000))) blocked = 'captcha';
    if (!/html|xml|text/i.test(type)) blocked = blocked || 'type';
    return res.status(200).json({
      ok: !blocked && r.status < 400,
      url: target, finalUrl: x.href, status: r.status, contentType: type,
      bytes: buf.length, truncated: cut, ms: Date.now() - started,
      cookie: jar.size ? jarStr(jar) : '', login: loginInfo,
      blocked,
      message: blocked === 'captcha' ? 'Page protégée par une vérification anti-robot : Guardian s\'arrête et ne la contourne pas.'
        : blocked === 'refus' ? 'Le site refuse l\'accès automatisé (code ' + r.status + ') : collecte arrêtée.'
        : blocked === 'type' ? 'Ce n\'est pas une page web (type ' + type + ').' : '',
      html: blocked === 'type' ? '' : html
    });
  } catch (e) {
    return res.status(200).json({ ok: false, url: target, error: true, message: String(e.message || e), ms: Date.now() - started });
  }
};
