// Offline checks for the push worker: node push/test.mjs
import worker, { run, dueSlots, clean } from './worker.js';
import assert from 'node:assert/strict';
const { subtle } = globalThis.crypto;
const kp = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const pub = Buffer.from(await subtle.exportKey('raw', kp.publicKey)).toString('base64url');
const jwk = await subtle.exportKey('jwk', kp.privateKey);
const kv = new Map();
const env = { ALLOWED_ORIGIN: 'https://areasmina.github.io', VAPID_PUBLIC: pub, VAPID_PRIVATE_JWK: JSON.stringify(jwk),
  SUBS: { get: async (k) => kv.has(k) ? JSON.parse(kv.get(k)) : null, put: async (k, v) => { kv.set(k, v); } } };
const O = { Origin: env.ALLOWED_ORIGIN };
const id = 'a'.repeat(32), ep = 'https://fcm.googleapis.com/fcm/send/abc123';
const req = (m, path, body, h) => new Request('https://omb-push.example' + path, { method: m, headers: Object.assign({ 'Content-Type': 'application/json' }, h || O), body: body ? JSON.stringify(body) : undefined });

// key
let r = await worker.fetch(req('GET', '/push/key'), env); assert.equal((await r.json()).key, pub);
assert.equal(r.headers.get('Access-Control-Allow-Origin'), env.ALLOWED_ORIGIN);
// validation
assert.equal(clean({ endpoint: 'https://evil.example/x', tz: 'UTC', slots: [] }), null, 'only known push services');
assert.equal(clean({ endpoint: 'http://fcm.googleapis.com/x', tz: 'UTC', slots: [] }), null, 'https only');
assert.equal(clean({ endpoint: ep, tz: 'Not/AZone', slots: [] }), null, 'real time zone');
assert.equal(clean({ endpoint: ep, tz: 'UTC', slots: [{ k: 'am', t: '25:00', d: [1] }] }), null, 'valid time');
r = await worker.fetch(req('PUT', '/push/' + id, { endpoint: ep, tz: 'UTC', slots: [] }, { Origin: 'https://evil.example' }), env); assert.equal(r.status, 403, 'other sites refused');
r = await worker.fetch(req('PUT', '/push/short', { endpoint: ep, tz: 'UTC', slots: [] }), env); assert.equal(r.status, 404, 'bad id');
// register
const slots = [{ k: 'am', t: '08:00', d: [0, 1, 2, 3, 4, 5, 6] }, { k: 'wk', t: '18:00', d: [0] }];
r = await worker.fetch(req('PUT', '/push/' + id, { endpoint: ep, tz: 'America/Toronto', slots }), env); assert.equal(r.status, 200);
assert.ok(JSON.parse(kv.get('all'))[id]);
// time zones and DST: 08:00 in Toronto is 13:00 UTC in winter, 12:00 UTC in summer
const rec = JSON.parse(kv.get('all'))[id];
assert.equal(dueSlots(rec, Date.parse('2027-01-12T13:00:00Z')).length, 1, 'winter 8:00');
assert.equal(dueSlots(rec, Date.parse('2027-01-12T13:04:59Z')).length, 1, 'inside the 5-minute window');
assert.equal(dueSlots(rec, Date.parse('2027-01-12T13:05:00Z')).length, 0, 'next window');
assert.equal(dueSlots(rec, Date.parse('2027-01-12T12:59:00Z')).length, 0, 'not early');
assert.equal(dueSlots(rec, Date.parse('2027-07-12T12:00:00Z')).length, 1, 'summer 8:00 (EDT)');
assert.equal(dueSlots(rec, Date.parse('2027-01-17T23:00:00Z')).map(s => s.k).join(), 'wk', 'Sunday 18:00');
assert.equal(dueSlots(rec, Date.parse('2027-01-16T23:00:00Z')).length, 0, 'not Saturday');
// cron sends a signed, empty push
const sent = [];
globalThis.fetch = async (url, o) => { sent.push({ url, o }); return new Response(null, { status: 201 }); };
await run(env, Date.parse('2027-01-12T13:01:00Z'));
assert.equal(sent.length, 1); assert.equal(sent[0].url, ep); assert.equal(sent[0].o.body, undefined, 'no payload');
const m = /^vapid t=([^,]+), k=(.+)$/.exec(sent[0].o.headers.Authorization); assert.ok(m); assert.equal(m[2], pub);
const [h, p, s] = m[1].split('.');
const claims = JSON.parse(Buffer.from(p, 'base64url')); assert.equal(claims.aud, 'https://fcm.googleapis.com'); assert.ok(claims.exp > Date.now() / 1000);
const pubKey = await subtle.importKey('raw', Buffer.from(pub, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
assert.ok(await subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pubKey, Buffer.from(s, 'base64url'), new TextEncoder().encode(h + '.' + p)), 'JWT signature verifies');
await run(env, Date.parse('2027-01-12T14:01:00Z')); assert.equal(sent.length, 1, 'nothing outside check-in times');
// a dropped subscription is removed
globalThis.fetch = async () => new Response(null, { status: 410 });
await run(env, Date.parse('2027-01-13T13:00:00Z')); assert.equal(JSON.parse(kv.get('all'))[id], undefined, 'gone subscription removed');
// delete
await worker.fetch(req('PUT', '/push/' + id, { endpoint: ep, tz: 'UTC', slots }), env);
r = await worker.fetch(req('DELETE', '/push/' + id), env); assert.equal(r.status, 200); assert.equal(JSON.parse(kv.get('all'))[id], undefined);
// cap
for (let i = 0; i < 55; i++) await worker.fetch(req('PUT', '/push/' + i.toString(16).padStart(32, '0'), { endpoint: ep, tz: 'UTC', slots }), env);
assert.equal(Object.keys(JSON.parse(kv.get('all'))).length, 50, 'capped at 50');
console.log('push worker: all checks passed');
