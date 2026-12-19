// Keeps the app and visited satellite tiles available when the signal on the course is weak.
const APP = 'bf-app-v4', TILES = 'bf-tiles';
const SHELL = ['./', 'index.html', 'app.js', 'video.js', 'worker.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.css',
  'https://cdnjs.cloudflare.com/ajax/libs/leaflet/1.9.4/leaflet.min.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== APP && k !== TILES).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

async function trim(c) {
  const keys = await c.keys();
  if (keys.length > 4000) for (const k of keys.slice(0, 500)) await c.delete(k);
}

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const u = new URL(req.url);
  if (u.host === 'server.arcgisonline.com' || u.host === 'tile.openstreetmap.org') {
    // map tiles: cache first
    e.respondWith(caches.open(TILES).then(async c => {
      const hit = await c.match(req.url);
      if (hit) return hit;
      const r = await fetch(req);
      if (r.ok) { await c.put(req.url, r.clone()); trim(c); }
      return r;
    }));
    return;
  }
  // app files: network first so updates arrive, cache when offline
  e.respondWith(fetch(req).then(r => {
    if (r.ok && (u.origin === location.origin || u.host === 'cdnjs.cloudflare.com' || u.host.endsWith('gstatic.com') || u.host === 'fonts.googleapis.com')) {
      const copy = r.clone(); caches.open(APP).then(c => c.put(req, copy));
    }
    return r;
  }).catch(() => caches.match(req, { ignoreSearch: true })));
});
