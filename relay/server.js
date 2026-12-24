// Relais CinetPay — tourne sur Render (adresses de sortie fixes, à mettre dans « IP autorisées » de CinetPay).
// Il ne fait que transmettre les appels /v1/... du site Guardian Angel IA vers CinetPay.
// Variables Render : RELAY_TOKEN (secret partagé avec Vercel), CINETPAY_BASE (facultatif).
const http = require('http');
const crypto = require('crypto');
const TOKEN = process.env.RELAY_TOKEN || '';
const ALLOWED = /^\/v1\/(oauth\/login|payment(\/[A-Za-z0-9_-]{1,60})?)$/;

http.createServer(async (req, res) => {
  const send = (c, o) => { res.writeHead(c, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url === '/' || req.url === '/health') return send(200, { ok: true });
  const got = Buffer.from(String(req.headers['x-relay-token'] || ''));
  const exp = Buffer.from(TOKEN);
  if (!TOKEN || got.length !== exp.length || !crypto.timingSafeEqual(got, exp)) return send(401, { ok: false });
  const base = req.headers['x-cinetpay-base'] === 'https://api.cinetpay.co' ? 'https://api.cinetpay.co' : (process.env.CINETPAY_BASE || 'https://api.cinetpay.net');
  const path = req.url.split('?')[0];
  if (!ALLOWED.test(path) || !['GET', 'POST'].includes(req.method)) return send(404, { ok: false });
  const chunks = []; for await (const c of req) chunks.push(c);
  try {
    const r = await fetch(base + path, {
      method: req.method,
      headers: { Accept: 'application/json', 'Content-Type': 'application/json', ...(req.headers.authorization ? { Authorization: req.headers.authorization } : {}) },
      body: req.method === 'POST' ? Buffer.concat(chunks) : undefined
    });
    res.writeHead(r.status, { 'Content-Type': 'application/json' });
    res.end(await r.text());
  } catch (e) { send(502, { ok: false, message: 'CinetPay injoignable' }); }
}).listen(process.env.PORT || 10000);
