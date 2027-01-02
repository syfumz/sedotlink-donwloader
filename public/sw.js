// Service worker SedotLink: cache halaman utama + ikon saja.
// API dan unduhan TIDAK pernah dicache.
// v7.9.1: perbaikan pesan error privat palsu + retry; v7.9.0: stiker WA + pas foto + scan + undangan digital; paksa update — klien lama pernah bertahan di versi rusak
// (hapus latar proses di HP) karena tidak pernah memeriksa SW baru.
const CACHE = 'sedotlink-v7-9-1';
const CORE = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png', '/tools.js', '/kompres-dokumen.js', '/fitur-baru.js', '/style.css', '/app.js'];

self.addEventListener('install', (e) => {
  // cache:'reload' melewati HTTP cache agar isi cache selalu versi terbaru.
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => Promise.all(CORE.map((u) => fetch(u, { cache: 'reload' }).then((r) => { if (r.ok) return c.put(u, r); }).catch(() => {}))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Halaman bisa meminta SW baru langsung aktif.
self.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/s/') || url.pathname.startsWith('/u/')) return; // selalu jaringan
  if (e.request.mode === 'navigate' || url.pathname === '/tools.js' || url.pathname === '/kompres-dokumen.js' || url.pathname === '/fitur-baru.js' || url.pathname === '/style.css' || url.pathname === '/app.js' || url.pathname === '/sw.js') {
    // Halaman + tools.js: jaringan dulu agar perbaikan langsung terpakai,
    // cache hanya cadangan offline (cache lama pernah menahan versi rusak).
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(
    caches.match(e.request).then((hit) => hit || fetch(e.request).then((res) => {
      const copy = res.clone();
      caches.open(CACHE).then((c) => c.put(e.request, copy));
      return res;
    }))
  );
});
