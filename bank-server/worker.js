// Budget bank connection server (Cloudflare Worker).
// Holds the Plaid keys so they never reach the website.
// Settings it needs (Cloudflare: Worker > Settings > Variables and Secrets):
//   PLAID_CLIENT_ID   (secret)  from Plaid Dashboard > Developers > Keys
//   PLAID_SECRET      (secret)  the Production secret from the same page
//   ALLOWED_UIDS      (text)    user IDs allowed to connect banks, comma separated
//   FIREBASE_PROJECT  (text)    budgetapp-68a57
//   ALLOWED_ORIGIN    (text)    https://thissitesucks1.github.io
//   PLAID_ENV         (text, optional) production (default) or sandbox
// Binding it needs (Worker > Settings > Bindings > KV namespace): TOKENS

const JWKS = 'https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com';
let keyCache = { at: 0, keys: {} };
// Simple request limits, per running copy of the server: stops one person or script from hammering it.
const hits = new Map();
const tooMany = (key, max, ms) => {
  const now = Date.now(), h = (hits.get(key) || []).filter(t => now - t < ms);
  h.push(now); hits.set(key, h);
  if (hits.size > 5000) hits.clear();
  return h.length > max;
};

export default {
  async fetch(req, env) {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGIN || 'https://thissitesucks1.github.io').split(',').map(s => s.trim());
    const cors = {
      'Access-Control-Allow-Origin': allowed.includes(origin) ? origin : allowed[0],
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type',
      'Access-Control-Max-Age': '86400',
      'Vary': 'Origin',
    };
    const out = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    if (req.method !== 'POST') return out({ ok: true, msg: 'Budget bank server is running' });
    if (!allowed.includes(origin)) return out({ error: 'origin' }, 403);
    if (!env.PLAID_CLIENT_ID || !env.PLAID_SECRET || !env.TOKENS) return out({ error: 'setup' }, 500);

    const ip = req.headers.get('CF-Connecting-IP') || 'ip';
    if (tooMany('ip:' + ip, 120, 60e3)) return out({ error: 'busy' }, 429);
    let uid;
    try { uid = await verify((req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, ''), env.FIREBASE_PROJECT || 'budgetapp-68a57'); }
    catch (e) { return out({ error: 'signin' }, 401); }
    const list = String(env.ALLOWED_UIDS || '').split(',').map(s => s.trim()).filter(Boolean);
    if (!list.includes(uid)) return out({ error: 'notallowed', uid }, 403);
    if (tooMany('u:' + uid, 40, 600e3)) return out({ error: 'busy' }, 429);

    let body = {};
    try { body = await req.json(); } catch (e) {}
    const path = new URL(req.url).pathname.replace(/\/+$/, '');
    const base = env.PLAID_ENV === 'sandbox' ? 'https://sandbox.plaid.com' : 'https://production.plaid.com';
    const plaid = async (p, data) => {
      const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ client_id: env.PLAID_CLIENT_ID, secret: env.PLAID_SECRET, ...data }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { const e = new Error(j.error_code || 'plaid'); e.plaid = { code: j.error_code || '', type: j.error_type || '', msg: j.display_message || '' }; throw e; }
      return j;
    };
    const pre = 'tok:' + uid + ':';

    try {
      if (path === '/link-token') {
        // body.item: item id to re-connect (update mode) when a bank asks to sign in again
        const data = { client_name: 'Budget', user: { client_user_id: uid }, country_codes: ['CA', 'US'], language: 'en' };
        if (body.item) {
          const tok = await env.TOKENS.get(pre + String(body.item));
          if (!tok) return out({ error: 'noitem' }, 404);
          data.access_token = tok;
        } else {
          const have = await env.TOKENS.list({ prefix: pre });
          if (have.keys.length >= 4) return out({ error: 'toomany' }, 400);
          data.products = ['transactions'];
          data.transactions = { days_requested: 90 };
        }
        const j = await plaid('/link/token/create', data);
        return out({ link_token: j.link_token });
      }

      if (path === '/exchange') {
        const j = await plaid('/item/public_token/exchange', { public_token: String(body.public_token || '') });
        await env.TOKENS.put(pre + j.item_id, j.access_token);
        const a = await plaid('/accounts/get', { access_token: j.access_token });
        return out({ item: j.item_id, accounts: accts(a.accounts), test: env.PLAID_ENV === 'sandbox' });
      }

      if (path === '/sync') {
        // body.items: [{id, cursor}]. The website keeps the cursor so nothing is lost if it doesn't save.
        const res = [];
        for (const it of (Array.isArray(body.items) ? body.items : []).slice(0, 6)) {
          const id = String(it.id || '');
          const tok = await env.TOKENS.get(pre + id);
          if (!tok) { res.push({ id, error: 'noitem' }); continue; }
          let cursor = it.cursor || undefined, added = [], modified = [], removed = [], accounts = [], more = true, n = 0;
          try {
            while (more && n++ < 20) {
              const j = await plaid('/transactions/sync', { access_token: tok, cursor, count: 500 });
              added.push(...j.added.filter(t => !t.pending).map(tx));
              modified.push(...j.modified.filter(t => !t.pending).map(tx));
              removed.push(...j.removed.map(t => t.transaction_id));
              if (j.accounts) accounts = accts(j.accounts);
              cursor = j.next_cursor; more = j.has_more;
            }
            res.push({ id, cursor, added, modified, removed, accounts });
          } catch (e) {
            res.push({ id, error: e.plaid ? e.plaid.code : 'failed' });
          }
        }
        return out({ items: res });
      }

      if (path === '/remove') {
        const id = String(body.item || '');
        const tok = await env.TOKENS.get(pre + id);
        if (tok) { try { await plaid('/item/remove', { access_token: tok }); } catch (e) {} await env.TOKENS.delete(pre + id); }
        return out({ ok: true });
      }

      return out({ error: 'unknown' }, 404);
    } catch (e) {
      return out({ error: e.plaid ? e.plaid.code || 'plaid' : 'failed', msg: e.plaid ? e.plaid.msg : '' }, 502);
    }
  },
};

const tx = t => ({
  id: t.transaction_id,
  a: t.account_id,
  date: t.date,
  amt: t.amount,
  cur: t.iso_currency_code || '',
  desc: t.name || t.merchant_name || '',
  m: t.merchant_name || '',
  pc: (t.personal_finance_category && t.personal_finance_category.primary) || '',
  pd: (t.personal_finance_category && t.personal_finance_category.detailed) || '',
});
const accts = a => (a || []).map(x => ({ id: x.account_id, name: x.official_name || x.name || '', mask: x.mask || '', type: x.type || '', sub: x.subtype || '' }));

// Checks the Google sign-in token from Firebase and returns the user's ID.
async function verify(token, project) {
  const [h, p, s] = token.split('.');
  if (!h || !p || !s) throw new Error('bad');
  const dec = x => JSON.parse(new TextDecoder().decode(b64(x)));
  const head = dec(h), pay = dec(p), now = Math.floor(Date.now() / 1000);
  if (head.alg !== 'RS256') throw new Error('alg');
  if (pay.aud !== project || pay.iss !== 'https://securetoken.google.com/' + project) throw new Error('aud');
  if (!(pay.exp > now) || !(pay.iat <= now + 300) || !pay.sub) throw new Error('time');
  if (Date.now() - keyCache.at > 3600e3 || !keyCache.keys[head.kid]) {
    const r = await fetch(JWKS);
    const j = await r.json();
    keyCache = { at: Date.now(), keys: Object.fromEntries((j.keys || []).map(k => [k.kid, k])) };
  }
  const jwk = keyCache.keys[head.kid];
  if (!jwk) throw new Error('kid');
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64(s), new TextEncoder().encode(h + '.' + p));
  if (!ok) throw new Error('sig');
  return pay.sub;
}
function b64(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s), u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  return u;
}
