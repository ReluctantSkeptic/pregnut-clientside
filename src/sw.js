/* PregNut service worker: app shell + offline fallback. Network-first; only same-origin GETs are handled. */
const VERSION = 'pregnut-v3';
const SHELL = ["/pwa/offline.html","/manifest.webmanifest","/pwa/icon-192.png","/pwa/icon-512.png","/pwa/pwa.js"];
const OFFLINE = '/pwa/offline.html';
const SKIP = ["/api/","/cdn-cgi/"];
const RUNTIME = ['style', 'script', 'font', 'manifest'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith('pregnut-') && k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Pages serves /offline.html via a redirect to /offline; a redirected response can't answer a navigation, so copy it.
function clean(res) {
  if (!res || !res.redirected) return res;
  return res.blob().then((body) => new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers }));
}
function cacheable(res) {
  if (!res || !res.ok || res.type !== 'basic') return false;
  const cc = res.headers.get('cache-control') || '';
  return !/no-store|private/i.test(cc);
}
// A response whose validator matches the stored copy is not written again, and the size cap is
// enforced on the first write after start-up and then every 10th write, not after every write.
const CAP = 80;
let writes = 0;
async function put(req, res) {
  try {
    const c = await caches.open(VERSION);
    const tag = res.headers.get('etag');
    if (tag) {
      const old = await c.match(req);
      if (old && old.headers.get('etag') === tag) return;
    }
    let stored = res;
    // cache.put rejects redirected responses, so keep a same-URL copy.
    if (res.redirected) {
      const headers = new Headers(res.headers);
      headers.delete('content-encoding');
      headers.delete('content-length');
      stored = new Response(await res.blob(), { status: res.status, statusText: res.statusText, headers: headers });
    }
    await c.put(req, stored);
    if (writes++ % 10) return;
    const keys = await c.keys();
    let over = keys.length - CAP;
    for (const k of keys) {
      if (over <= 0) break;
      if (!SHELL.includes(new URL(k.url).pathname)) { await c.delete(k); over--; }
    }
  } catch (e) {}
}
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || req.headers.has('range')) return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (SKIP.some((p) => url.pathname.startsWith(p))) return;
  if (req.mode === 'navigate') {
    e.respondWith(fetch(req).then((res) => {
      if (cacheable(res)) { const copy = res.clone(); e.waitUntil(put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((m) => m || caches.match(OFFLINE)).then(clean)));
    return;
  }
  if (RUNTIME.includes(req.destination) || SHELL.includes(url.pathname)) {
    e.respondWith(fetch(req).then((res) => {
      if (cacheable(res)) { const copy = res.clone(); e.waitUntil(put(req, copy)); }
      return res;
    }).catch(() => caches.match(req).then((m) => m || Response.error())));
  }
});
