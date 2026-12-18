// Off My Back service worker: lets the app install and open offline. Pages are always fetched fresh from the
// network so the installed app gets updates right away; the saved copy is only used when there's no connection.
// It also shows the daily check-in notifications. The page leaves a ready-made digest in the 'omb-data' cache
// (the worker can't read localStorage). With push on, an empty push from the push worker wakes it on time;
// the push carries no data, and nothing about your money is sent anywhere.
const CACHE = 'offmyback-v12';
const DATA = 'omb-data';
const SHELL = ['./', 'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'fonts/bricolage-latin.woff2', 'fonts/bricolage-latin-ext.woff2'];
self.addEventListener('install', e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' }))))); self.skipWaiting(); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== DATA).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return; // fonts and sync go straight to the network
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then(r => { if (r.ok) { const c = r.clone(); caches.open(CACHE).then(x => x.put(key, c)); } return r; })
    .catch(() => caches.match(key)));
});

/* ---------- daily check-in ---------- */
const readJSON = async url => { try { const r = await (await caches.open(DATA)).match(new Request(url)); return r ? await r.json() : null; } catch (e) { return null; } };
const writeJSON = async (url, o) => { try { await (await caches.open(DATA)).put(new Request(url), new Response(JSON.stringify(o), { headers: { 'Content-Type': 'application/json' } })); } catch (e) {} };
async function checkIn() {
  const d = await readJSON('omb-digest.json');
  if (!d || d.off || !Array.isArray(d.slots)) return;
  // If the app is open and on screen, the card on Home already shows it.
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  if (wins.some(w => w.visibilityState === 'visible')) return;
  const now = Date.now(), shown = (await readJSON('omb-shown.json')) || {}, keys = Array.isArray(shown.keys) ? shown.keys : [];
  const acked = Array.isArray(d.acked) ? d.acked : [];
  const due = d.slots.filter(s => s.at <= now && now - s.at < 8 * 36e5 && !keys.includes(s.key) && !acked.includes(s.key)).pop();
  if (!due) return;
  // A digest older than a day and a half could show old numbers, so fall back to a plain nudge.
  const stale = !d.generated || now - d.generated > 36 * 36e5;
  await self.registration.showNotification(stale ? 'Your check-in is ready' : due.title, {
    body: stale ? 'Open Off My Back to see where you stand today.' : due.body,
    tag: 'omb-checkin', renotify: true, icon: 'icons/icon-192.png', badge: 'icons/icon-192.png', data: { url: d.url || './#checkin', key: due.key }
  });
  await writeJSON('omb-shown.json', { keys: [...keys, due.key].slice(-30) });
}
self.addEventListener('periodicsync', e => { if (e.tag === 'omb-checkin') e.waitUntil(checkIn()); });

/* Real push: the Off My Back push worker sends an EMPTY message at each check-in time (it never has your numbers).
   Browsers require a notification for every push, so one is always shown: the due check-in from the digest when it's
   fresh, otherwise a plain "ready" nudge. If this check-in was already shown (by the page or periodic sync), the same
   notification is replaced quietly instead of ringing twice. */
async function onPush() {
  const d = await readJSON('omb-digest.json'), now = Date.now();
  const plain = { title: 'Your check-in is ready', body: 'Open Off My Back to see where you stand today.' };
  const base = { tag: 'omb-checkin', icon: 'icons/icon-192.png', badge: 'icons/icon-192.png' };
  const due = d && !d.off && Array.isArray(d.slots) ? d.slots.filter(s => s.at <= now + 5 * 6e4 && now - s.at < 8 * 36e5).pop() : null;
  if (!due) return self.registration.showNotification(plain.title, Object.assign(base, { body: plain.body, data: { url: (d && d.url) || './#checkin' } }));
  const shown = (await readJSON('omb-shown.json')) || {}, keys = Array.isArray(shown.keys) ? shown.keys : [];
  const seen = keys.includes(due.key) || (Array.isArray(d.acked) && d.acked.includes(due.key));
  const stale = !d.generated || now - d.generated > 36 * 36e5;
  await self.registration.showNotification(stale ? plain.title : due.title, Object.assign(base, {
    body: stale ? plain.body : due.body, renotify: !seen, silent: seen, data: { url: d.url || './#checkin', key: due.key }
  }));
  if (!seen) await writeJSON('omb-shown.json', { keys: [...keys, due.key].slice(-30) });
}
self.addEventListener('push', e => e.waitUntil(onPush()));
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = new URL((e.notification.data && e.notification.data.url) || './#checkin', self.registration.scope).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const w = wins.find(c => c.url.startsWith(self.registration.scope));
    if (w) { await w.focus(); w.postMessage({ type: 'omb-checkin' }); return; }
    await self.clients.openWindow(url);
  })());
});
