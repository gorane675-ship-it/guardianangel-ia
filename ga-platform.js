/* Guardian Angel IA — couche plateforme autonome
   Connexion par e-mail (Supabase), données partagées, assistants IA optionnels
   (Claude / Gemini avec la clé API de chaque utilisateur, chiffrée dans son compte)
   et collecte web via /api/scrape. */
window.GA = (() => {
  const SB_URL = 'https://fzgpwxaoemqaaxweqrsi.supabase.co';
  const SB_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImZ6Z3B3eGFvZW1xYWF4d2VxcnNpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTYwNjY0NDksImV4cCI6MjExMTY0MjQ0OX0._XS_k5f9lOLJnsfNTpHQdNXtzPt_5o1xKPTThXhTJS0';
  const $ = s => document.querySelector(s);
  const sb = window.supabase ? window.supabase.createClient(SB_URL, SB_KEY, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } }) : null;
  let session = null, isAdm = false, readyResolve, aiListeners = [];
  const ready = new Promise(r => (readyResolve = r));

  /* ---------- Chiffrement des clés IA (AES-GCM, clé dérivée du mot de passe) ---------- */
  const enc = new TextEncoder(), dec = new TextDecoder();
  const b64 = a => btoa(String.fromCharCode(...new Uint8Array(a)));
  const ub64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  async function deriveRaw(password, uid) {
    const k = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', salt: enc.encode('guardian-angel-ia:' + uid), iterations: 210000, hash: 'SHA-256' }, k, 256);
    return b64(bits);
  }
  const keyRaw = () => { try { return sessionStorage.getItem('ga-k'); } catch (e) { return null; } };
  const setKeyRaw = r => { try { r ? sessionStorage.setItem('ga-k', r) : sessionStorage.removeItem('ga-k'); } catch (e) {} };
  async function aesKey() { const r = keyRaw(); return r ? crypto.subtle.importKey('raw', ub64(r), 'AES-GCM', false, ['encrypt', 'decrypt']) : null; }
  async function encrypt(text) {
    const k = await aesKey(); if (!k) throw new Error('verrouillé');
    const iv = crypto.getRandomValues(new Uint8Array(12));
    return { iv: b64(iv), ct: b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, enc.encode(text))) };
  }
  async function decrypt(o) {
    const k = await aesKey(); if (!k) throw new Error('verrouillé');
    return dec.decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: ub64(o.iv) }, k, ub64(o.ct)));
  }

  /* ---------- Données partagées (même interface que l'ancienne version) ---------- */
  const snap = (path, row) => ({ id: path.split('/').pop(), exists: !!row, data: () => (row ? row.data : undefined), metadata: { fromCache: false } });
  function poll(get, cb, err) {
    let last = null, stop = false;
    const tick = async () => {
      if (stop || document.hidden && last !== null) return;
      try { const s = await get(); const j = JSON.stringify(s.docs ? s.docs.map(d => [d.id, d.data()]) : (s.data() ?? null)); if (j !== last) { last = j; cb(s); } }
      catch (e) { err && err(e); }
    };
    tick(); const t = setInterval(tick, 6000);
    return () => { stop = true; clearInterval(t); };
  }
  const db = {
    doc(path) {
      const d = {
        async get() { const { data, error } = await sb.from('ga_docs').select('data').eq('path', path).maybeSingle(); if (error) throw error; return snap(path, data); },
        async set(v) { const { error } = await sb.from('ga_docs').upsert({ path, data: v }); if (error) throw error; },
        async update(v) { const s = await d.get(); await d.set({ ...(s.data() || {}), ...v }); },
        async delete() { const { error } = await sb.from('ga_docs').delete().eq('path', path); if (error) throw error; },
        onSnapshot(cb, err) { return poll(d.get, cb, err); }
      };
      return d;
    },
    collection(path) {
      const c = {
        async get() { const { data, error } = await sb.from('ga_docs').select('path,data').eq('coll', path); if (error) throw error; return { docs: (data || []).map(r => snap(r.path, r)) }; },
        onSnapshot(cb, err) { return poll(c.get, cb, err); }
      };
      return c;
    }
  };
  const user = {
    id: async () => session.user.id,
    isOwner: async () => isAdm,
    canEdit: async () => isAdm,
    me: async () => ({ id: session.user.id, name: session.user.user_metadata?.name || session.user.email }),
    async profiles(ids) {
      const o = {}; if (!ids.length) return o;
      const { data } = await sb.from('ga_people').select('uid,name,email').in('uid', ids);
      (data || []).forEach(p => (o[p.uid] = { name: p.name || p.email, email: p.email }));
      return o;
    },
    async search(q) {
      let r = sb.from('ga_people').select('uid,name,email').order('created_at', { ascending: false }).limit(8);
      const s = String(q || '').replace(/[%,()*]/g, '').trim();
      if (s) r = r.or(`email.ilike.%${s}%,name.ilike.%${s}%`);
      const { data } = await r;
      return (data || []).map(p => ({ id: p.uid, name: p.name, email: p.email }));
    }
  };

  /* ---------- Assistants IA optionnels ---------- */
  const AI = { doc: {}, keys: {}, locked: false };
  const aiPath = () => `data/users/${session.user.id}/ai`;
  async function loadAI() {
    AI.keys = {}; AI.locked = false;
    try { AI.doc = (await db.doc(aiPath()).get()).data() || {}; } catch (e) { AI.doc = {}; }
    for (const p of ['claude', 'gemini']) {
      const c = AI.doc[p];
      if (c && c.on && c.key) { try { AI.keys[p] = await decrypt(c.key); } catch (e) { AI.locked = true; } }
    }
    aiListeners.forEach(f => f());
  }
  const provider = () => { const pref = AI.doc.provider; if (pref && AI.keys[pref]) return pref; return ['claude', 'gemini'].find(p => AI.keys[p]) || null; };
  const aiName = () => (provider() === 'gemini' ? 'Gemini' : provider() === 'claude' ? 'Claude' : 'IA');
  async function callAI(prompt) {
    const p = provider();
    if (!p) { const e = new Error(AI.locked ? 'Clés IA verrouillées : ouvrez « Mon compte » et déverrouillez-les.' : 'Aucun assistant IA activé : cochez Claude ou Gemini dans « Mon compte ».'); e.code = 'not_granted'; throw e; }
    if (p === 'claude') {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': AI.keys.claude, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true' },
        body: JSON.stringify({ model: AI.doc.claude.model || 'claude-sonnet-5-5', max_tokens: 4096, messages: [{ role: 'user', content: prompt }] })
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error('Claude : ' + (j.error?.message || r.status));
      return (j.content || []).map(c => c.text || '').join('');
    }
    const m = AI.doc.gemini.model || 'gemini-2.5-flash';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': AI.keys.gemini },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: prompt }] }] })
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error('Gemini : ' + (j.error?.message || r.status));
    return (j.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('');
  }
  const sample = async (input, opts = {}) => {
    const prompt = typeof input === 'string' ? input : input.map(m => m.content).join('\n\n');
    opts.onText && opts.onText({ text: aiName() + ' réfléchit…' });
    const text = await callAI(prompt);
    opts.onText && opts.onText({ text });
    return { text, truncated: false };
  };
  sample.json = async input => {
    const t = (await sample(input + '\n\nRéponds uniquement avec du JSON valide, sans texte autour ni balises de code.')).text;
    const m = t.match(/\{[\s\S]*\}|\[[\s\S]*\]/);
    return JSON.parse(m ? m[0] : t);
  };
  sample.limits = async () => ({ images: false, webSearch: false });

  /* ---------- Collecte web ---------- */
  async function scrape(url, opts = {}) {
    const r = await fetch('/api/scrape', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url, cookie: opts.cookie || '', login: opts.login || null }) });
    return r.json();
  }

  /* ---------- Écran de connexion ---------- */
  let mode = 'in';
  function authUI(show, msg) {
    const w = $('#gaAuth'); if (!w) return;
    w.hidden = !show; document.documentElement.classList.toggle('ga-locked', show);
    if (msg !== undefined) $('#gaAuthMsg').textContent = msg;
  }
  function setMode(m) {
    mode = m;
    document.querySelectorAll('#gaAuth [data-m]').forEach(b => b.classList.toggle('on', b.dataset.m === m));
    $('#gaName').parentElement.hidden = m !== 'up';
    $('#gaPass').parentElement.hidden = m === 'reset';
    $('#gaPass2').parentElement.hidden = m !== 'new';
    $('#gaEmail').parentElement.hidden = m === 'new';
    $('#gaAuthGo').textContent = { in: 'Se connecter', up: 'Créer mon compte', reset: 'Recevoir le lien', new: 'Enregistrer le mot de passe' }[m];
    $('#gaAuthMsg').textContent = '';
  }
  async function submit(e) {
    e.preventDefault();
    const email = $('#gaEmail').value.trim(), pass = $('#gaPass').value, name = $('#gaName').value.trim();
    const msg = t => ($('#gaAuthMsg').textContent = t);
    $('#gaAuthGo').disabled = true;
    try {
      if (mode === 'in') {
        const { data, error } = await sb.auth.signInWithPassword({ email, password: pass });
        if (error) throw error;
        setKeyRaw(await deriveRaw(pass, data.user.id));
        if (session) await loadAI();
      } else if (mode === 'up') {
        if (pass.length < 8) throw new Error('Le mot de passe doit faire au moins 8 caractères.');
        const { data, error } = await sb.auth.signUp({ email, password: pass, options: { data: { name }, emailRedirectTo: location.origin + '/app.html' } });
        if (error) throw error;
        if (data.session) setKeyRaw(await deriveRaw(pass, data.user.id));
        else { msg('Compte créé. Ouvrez l\'e-mail de confirmation que vous venez de recevoir, puis connectez-vous.'); setMode('in'); $('#gaEmail').value = email; }
      } else if (mode === 'reset') {
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + '/app.html' });
        if (error) throw error;
        msg('Si ce compte existe, un lien de réinitialisation vient d\'être envoyé.');
      } else if (mode === 'new') {
        const p2 = $('#gaPass2').value;
        if (p2.length < 8) throw new Error('Au moins 8 caractères.');
        const { data, error } = await sb.auth.updateUser({ password: p2 });
        if (error) throw error;
        setKeyRaw(await deriveRaw(p2, data.user.id));
        msg('Mot de passe modifié. Vos clés IA éventuelles devront être saisies à nouveau.');
        start(data.user ? (await sb.auth.getSession()).data.session : session);
      }
    } catch (err) {
      const m = String(err.message || err);
      msg(/Invalid login/i.test(m) ? 'E-mail ou mot de passe incorrect.' : /not confirmed/i.test(m) ? 'Adresse e-mail non confirmée : ouvrez le lien reçu par e-mail.' : /rate limit/i.test(m) ? 'Trop d\'envois d\'e-mails, réessayez dans une heure.' : m);
    } finally { $('#gaAuthGo').disabled = false; $('#gaPass').value = ''; $('#gaPass2').value = ''; }
  }

  /* ---------- Mon compte : assistants IA ---------- */
  function renderAccount() {
    const d = AI.doc;
    $('#gaAccEmail').textContent = session ? session.user.email : '';
    for (const p of ['claude', 'gemini']) {
      $('#gaOn_' + p).checked = !!(d[p] && d[p].on);
      $('#gaBox_' + p).hidden = !(d[p] && d[p].on);
      $('#gaModel_' + p).value = (d[p] && d[p].model) || (p === 'claude' ? 'claude-sonnet-5-5' : 'gemini-2.5-flash');
      $('#gaState_' + p).textContent = d[p] && d[p].on ? (AI.keys[p] ? 'Clé enregistrée et chiffrée ✓' : d[p].key ? 'Clé verrouillée' : 'Aucune clé') : '';
    }
    $('#gaPref').value = d.provider || '';
    $('#gaUnlock').hidden = !AI.locked;
  }
  async function saveAI(patch) {
    AI.doc = { ...AI.doc, ...patch };
    await db.doc(aiPath()).set(AI.doc);
    await loadAI(); renderAccount();
  }
  function wireAccount() {
    $('#gaAccBtn') && ($('#gaAccBtn').onclick = () => { renderAccount(); $('#gaAcc').hidden = false; });
    $('#gaAccClose').onclick = () => ($('#gaAcc').hidden = true);
    $('#gaLogout').onclick = async () => { setKeyRaw(null); await sb.auth.signOut(); location.reload(); };
    for (const p of ['claude', 'gemini']) {
      const label = p === 'claude' ? 'Claude' : 'Gemini';
      $('#gaOn_' + p).onchange = async e => {
        const on = e.target.checked;
        if (on) {
          $('#gaAsk').hidden = false; $('#gaAskTxt').textContent = `Voulez-vous ajouter votre compte ${label} ? Il vous faut une clé API ${label} (${p === 'claude' ? 'console.anthropic.com' : 'aistudio.google.com'}). Elle sera chiffrée avec votre mot de passe avant d'être enregistrée.`;
          $('#gaAskYes').onclick = () => { $('#gaAsk').hidden = true; $('#gaBox_' + p).hidden = false; $('#gaKey_' + p).focus(); };
          $('#gaAskNo').onclick = () => { $('#gaAsk').hidden = true; e.target.checked = false; };
        } else {
          await saveAI({ [p]: { ...(AI.doc[p] || {}), on: false } });
        }
      };
      $('#gaSave_' + p).onclick = async () => {
        const key = $('#gaKey_' + p).value.trim(), model = $('#gaModel_' + p).value.trim();
        const st = $('#gaState_' + p);
        try {
          if (!keyRaw()) throw new Error('Déverrouillez d\'abord avec votre mot de passe.');
          const cur = AI.doc[p] || {};
          if (!key && !cur.key) throw new Error('Collez votre clé API.');
          await saveAI({ [p]: { on: true, model, key: key ? await encrypt(key) : cur.key } });
          $('#gaKey_' + p).value = '';
          st.textContent = 'Enregistré ✓ — essai en cours…';
          const old = AI.doc.provider; AI.doc.provider = p;
          try { await callAI('Réponds juste : OK'); st.textContent = `${label} connecté ✓`; } catch (err) { st.textContent = 'Clé enregistrée, mais l\'essai a échoué : ' + err.message; }
          AI.doc.provider = old;
        } catch (err) { st.textContent = err.message; }
      };
    }
    $('#gaPref').onchange = e => saveAI({ provider: e.target.value });
    $('#gaUnlockGo').onclick = async () => {
      const pw = $('#gaUnlockPw').value; $('#gaUnlockPw').value = '';
      setKeyRaw(await deriveRaw(pw, session.user.id)); await loadAI(); renderAccount();
      $('#gaUnlockMsg').textContent = AI.locked ? 'Mot de passe incorrect.' : 'Clés déverrouillées ✓';
    };
  }

  async function start(s) {
    session = s;
    if (!s) { authUI(true); return; }
    authUI(false);
    try { const { data } = await sb.rpc('ga_is_admin'); isAdm = !!data; } catch (e) { isAdm = false; }
    await loadAI();
    readyResolve({ db, user, sample, local: false });
  }

  function init() {
    if (!sb) { readyResolve({ local: true }); return; }
    document.querySelectorAll('#gaAuth [data-m]').forEach(b => (b.onclick = () => setMode(b.dataset.m)));
    $('#gaAuthForm').addEventListener('submit', submit);
    wireAccount(); setMode('in');
    sb.auth.onAuthStateChange((ev, s) => {
      if (ev === 'PASSWORD_RECOVERY') { session = s; authUI(true); setMode('new'); return; }
      if (ev === 'SIGNED_IN' && !session && s) start(s);
      if (ev === 'SIGNED_OUT') { session = null; authUI(true); }
    });
    sb.auth.getSession().then(({ data }) => { if (!session) start(data.session); });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();

  return {
    ready, scrape,
    sampleOrNull: () => (provider() ? sample : null),
    aiName, onAIChange: f => aiListeners.push(f),
    isAdmin: () => isAdm,
    token: async () => { const { data } = await sb.auth.getSession(); return data && data.session ? data.session.access_token : ''; }
  };
})();
