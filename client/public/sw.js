/* Service worker de Sentryx: notificaciones push + carga rápida del shell. */
// Cambiar la versión borra el caché anterior del dispositivo (archivos de versiones viejas de la app).
const CACHE = 'sentryx-v2';
/** Tope de archivos de la app guardados: al pasarlo se borran los más viejos, para no ocupar espacio del celular. */
const MAX_ASSETS = 220;

const isAsset = (url) => new URL(url).pathname.startsWith('/assets/');
const trimAssets = (cache) =>
  cache.keys().then((keys) => {
    const assets = keys.filter((k) => isAsset(k.url));
    return Promise.all(assets.slice(0, Math.max(0, assets.length - MAX_ASSETS)).map((k) => cache.delete(k)));
  });
/** Solo se guarda un archivo real: si el servidor ya no lo tiene y devuelve la página, guardarlo rompería la app. */
const cacheable = (res) => res.ok && !(res.headers.get('content-type') || '').includes('text/html');

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(['/', '/icon.svg', '/manifest.webmanifest'])).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // La API nunca se cachea: datos siempre frescos.

  // Navegación: red primero, y si no hay conexión el shell cacheado.
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/', copy));
          }
          return res;
        })
        .catch(() => caches.match('/'))
    );
    return;
  }
  // Assets con hash de Vite: inmutables → caché primero.
  if (url.pathname.startsWith('/assets/')) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (cacheable(res)) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy).then(() => trimAssets(c)));
            }
            return res;
          })
      )
    );
  }
});

self.addEventListener('push', (e) => {
  let data = {};
  try {
    data = e.data ? e.data.json() : {};
  } catch {
    data = { title: 'Sentryx', body: e.data ? e.data.text() : '' };
  }
  e.waitUntil(
    self.registration.showNotification(data.title || 'Sentryx', {
      body: data.body || '',
      icon: '/icon.svg',
      badge: '/icon.svg',
      tag: data.tag,
      renotify: !!data.tag,
      data: { url: data.url || '/' },
    })
  );
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const target = e.notification.data && e.notification.data.url ? e.notification.data.url : '/';
  e.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((wins) => {
      const open = wins.find((w) => new URL(w.url).origin === self.location.origin);
      if (open) {
        open.focus();
        return open.navigate(target);
      }
      return self.clients.openWindow(target);
    })
  );
});
