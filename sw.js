/* Service worker : le site reste consultable en mode avion et s'affiche vite sur une connexion lente.
   Les appels /api/ ne sont JAMAIS mis en cache (données personnelles). */
const CACHE = 'rey-v1';
const SHELL = ['/', '/coiffures', '/soins', '/forfaits', '/rendez-vous', '/confidentialite', '/hors-ligne',
  '/css/style.css', '/js/theme.js', '/js/i18n.js', '/js/app.js', '/js/booking.js', '/salon-data.json',
  '/img/salon-placeholder.svg', '/img/favicon.svg', '/fonts/inter-latin.woff2', '/fonts/cormorant-500.woff2',
  '/fonts/cormorant-600.woff2', '/fonts/cormorant-500i.woff2'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const keyFor = (url) => new Request(url.origin + url.pathname);

function networkFirst(req, url) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (res) => { if (!done) { done = true; resolve(res); } };
    const timer = setTimeout(async () => {
      const hit = await caches.match(keyFor(url));
      if (hit) finish(hit);
    }, 3500); // connexion lente : on sert la copie locale si le réseau tarde
    fetch(req).then((res) => {
      clearTimeout(timer);
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(keyFor(url), copy)); }
      finish(res);
    }).catch(async () => {
      clearTimeout(timer);
      finish((await caches.match(keyFor(url))) || (await caches.match('/hors-ligne')) || Response.error());
    });
  });
}

function staleWhileRevalidate(req, url) {
  return caches.match(keyFor(url)).then((hit) => {
    const net = fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(keyFor(url), copy)); }
      return res;
    }).catch(() => hit || Response.error());
    return hit || net;
  });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/') || url.pathname === '/sw.js') return;
  if (req.mode === 'navigate') e.respondWith(networkFirst(req, url));
  else e.respondWith(staleWhileRevalidate(req, url));
});
