/* Off My Back push worker (Cloudflare Workers, free plan).
 *
 * It wakes each device at its check-in times with an EMPTY push message. The device's service worker then shows the
 * check-in it already worked out from its own data (the digest the page leaves in Cache Storage). So this worker never
 * sees a single number: it only stores, per device, the push address its browser gave it, a time zone, and the
 * check-in times. Empty pushes need no payload encryption, only a VAPID signature (ES256, WebCrypto).
 *
 * Routes (CORS limited to ALLOWED_ORIGIN):
 *   GET    /push/key        -> {key}  the VAPID public key the browser subscribes with
 *   PUT    /push/<id>       {endpoint, tz, slots:[{k:'am'|'pm'|'wk', t:'HH:MM', d:[0-6]}]}  (id = 32 random hex, made on the device)
 *   DELETE /push/<id>
 * Cron (every 5 minutes): sends a push to every device whose check-in time fell in the last 5 minutes, in its own time zone.
 *
 * Bindings: KV namespace SUBS. Vars: ALLOWED_ORIGIN, VAPID_PUBLIC, VAPID_SUBJECT. Secret: VAPID_PRIVATE_JWK.
 */
const MAX_SUBS = 50;          // plenty for one person's devices; the oldest are dropped past this
const KEY = 'all';            // one KV value holds every device: one read per cron run keeps it inside the free tier
const PUSH_HOSTS = /^(fcm\.googleapis\.com|updates\.push\.services\.mozilla\.com|push\.services\.mozilla\.com|web\.push\.apple\.com|[a-z0-9-]+\.notify\.windows\.com)$/;

const b64u = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const enc = s => new TextEncoder().encode(s);

function cors(env, req){
  const o = req.headers.get('Origin');
  const h = { 'Vary': 'Origin', 'Cache-Control': 'no-store' };
  if (o && o === env.ALLOWED_ORIGIN) Object.assign(h, { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Methods': 'GET, PUT, DELETE, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Max-Age': '86400' });
  return h;
}
const json = (obj, status, h) => new Response(JSON.stringify(obj), { status: status || 200, headers: Object.assign({ 'Content-Type': 'application/json' }, h) });

async function load(env){ try { return (await env.SUBS.get(KEY, 'json')) || {}; } catch (e) { return {}; } }
const save = (env, all) => env.SUBS.put(KEY, JSON.stringify(all));

function validTz(tz){ try { new Intl.DateTimeFormat('en-CA', { timeZone: tz }); return typeof tz === 'string' && tz.length < 64; } catch (e) { return false; } }
function clean(body){
  if (!body || typeof body !== 'object') return null;
  let u; try { u = new URL(body.endpoint); } catch (e) { return null; }
  if (u.protocol !== 'https:' || !PUSH_HOSTS.test(u.hostname) || body.endpoint.length > 1000) return null;
  if (!validTz(body.tz)) return null;
  if (!Array.isArray(body.slots) || body.slots.length > 6) return null;
  const slots = [];
  for (const s of body.slots){
    if (!s || !['am', 'pm', 'wk'].includes(s.k) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(s.t) || !Array.isArray(s.d)) return null;
    const d = [...new Set(s.d.filter(x => Number.isInteger(x) && x >= 0 && x <= 6))];
    if (d.length) slots.push({ k: s.k, t: s.t, d });
  }
  return { endpoint: body.endpoint, tz: body.tz, slots };
}

export default {
  async fetch(req, env){
    const url = new URL(req.url), h = cors(env, req);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: h });
    if (url.pathname === '/push/key' && req.method === 'GET') return json({ key: env.VAPID_PUBLIC || '' }, 200, h);
    const m = /^\/push\/([a-f0-9]{32})$/.exec(url.pathname);
    if (!m) return json({ error: 'not found' }, 404, h);
    if (req.headers.get('Origin') !== env.ALLOWED_ORIGIN) return json({ error: 'origin' }, 403, h);
    const id = m[1];
    if (req.method === 'PUT'){
      const text = await req.text();
      if (text.length > 4096) return json({ error: 'too big' }, 413, h);
      let body; try { body = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, 400, h); }
      const rec = clean(body); if (!rec) return json({ error: 'bad request' }, 400, h);
      const all = await load(env);
      all[id] = Object.assign(rec, { at: Date.now() });
      const ids = Object.keys(all).sort((a, b) => all[b].at - all[a].at);
      ids.slice(MAX_SUBS).forEach(k => delete all[k]);
      await save(env, all);
      return json({ ok: true }, 200, h);
    }
    if (req.method === 'DELETE'){
      const all = await load(env);
      if (all[id]){ delete all[id]; await save(env, all); }
      return json({ ok: true }, 200, h);
    }
    return json({ error: 'method' }, 405, h);
  },

  async scheduled(event, env, ctx){ ctx.waitUntil(run(env, event.scheduledTime || Date.now())); }
};

/* Which of a device's check-ins fell in the 5 minutes up to `now`, in its own time zone (handles daylight saving). */
function dueSlots(rec, now){
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: rec.tz, weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(new Date(now)).map(x => [x.type, x.value]));
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday), mins = +p.hour * 60 + +p.minute;
  return rec.slots.filter(s => { const [hh, mm] = s.t.split(':').map(Number), diff = mins - (hh * 60 + mm); return s.d.includes(dow) && diff >= 0 && diff < 5; });
}

let signKey = null;
async function vapidJwt(env, aud){
  if (!signKey) signKey = await crypto.subtle.importKey('jwk', JSON.parse(env.VAPID_PRIVATE_JWK), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env.VAPID_SUBJECT || env.ALLOWED_ORIGIN })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, signKey, enc(head + '.' + body));
  return head + '.' + body + '.' + b64u(sig);
}

/* An empty push: no body, so nothing to encrypt. Topic lets the push service replace an undelivered one. */
async function sendPush(env, endpoint){
  const aud = new URL(endpoint).origin;
  const r = await fetch(endpoint, { method: 'POST', headers: { TTL: '3600', Urgency: 'high', Topic: 'ombcheckin', Authorization: `vapid t=${await vapidJwt(env, aud)}, k=${env.VAPID_PUBLIC}` } });
  return r.status;
}

export async function run(env, now){
  const all = await load(env); let changed = false;
  for (const [id, rec] of Object.entries(all)){
    if (!dueSlots(rec, now).length) continue;
    try {
      const st = await sendPush(env, rec.endpoint);
      if (st === 404 || st === 410){ delete all[id]; changed = true; }   // the browser dropped this subscription
    } catch (e) { /* try again at the next check-in */ }
  }
  if (changed) await save(env, all);
}
export { dueSlots, clean, vapidJwt };
