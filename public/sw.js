// Service Worker: App-Shell offline verfügbar machen. API-Aufrufe werden nie gecacht.
// Beim Installieren werden die Startseite und alle von ihr geladenen Bausteine (Skripte, Stile, Schriften)
// vorab gespeichert – auch der Regel-Parser für „Befund eingeben“ und „Erfassen“ steckt im Haupt-Skript.
// So läuft die App ohne Netz schon nach dem ersten Aufruf, nicht erst nach dem zweiten.
const CACHE = 'pk-shell-v9';

/** Startseite + die darin und in den Stilen verlinkten /assets/-Dateien. */
async function precache() {
  const c = await caches.open(CACHE);
  const res = await fetch('/', { cache: 'no-cache' });
  if (!res.ok) throw new Error('Startseite nicht erreichbar');
  const html = await res.clone().text();
  await c.put('/', res);
  const urls = new Set(['/icon.svg', '/manifest.webmanifest']);
  for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) urls.add(m[1]);
  // Schriften aus den Stylesheets
  for (const css of [...urls].filter((u) => u.endsWith('.css'))) {
    try {
      const text = await (await fetch(css)).text();
      for (const m of text.matchAll(/url\((?:"|')?(\/assets\/[^"')]+)/g)) urls.add(m[1]);
    } catch {
      /* Schrift fehlt offline – Systemschrift springt ein */
    }
  }
  await c.addAll([...urls]);
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((ks) => Promise.all(ks.filter((k) => k.startsWith('pk-shell-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;

  // Seitenaufrufe: erst Netz, sonst gecachte App-Shell
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok && !res.redirected && res.headers.get('content-type')?.includes('text/html')) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/', copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match('/')),
    );
    return;
  }

  // Gebaute Assets (Hash im Namen) und Schriften: Cache zuerst
  if (url.pathname.startsWith('/assets/') || url.pathname === '/manifest.webmanifest' || url.pathname === '/icon.svg') {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok && !res.redirected) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
            }
            return res;
          }),
      ),
    );
  }
});

// ---------- Web Push ----------
self.addEventListener('push', (event) => {
  let data = { title: 'Prüfkompass', body: '', link: '/' };
  try {
    data = { ...data, ...event.data.json() };
  } catch {
    /* leere Nachricht */
  }
  event.waitUntil(self.registration.showNotification(data.title, { body: data.body, icon: '/icon.svg', badge: '/icon.svg', data: { link: data.link } }));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  // nur Ziele innerhalb der App öffnen
  let link = '/';
  try {
    const u = new URL(event.notification.data?.link || '/', self.location.origin);
    if (u.origin === self.location.origin) link = u.pathname + u.search + u.hash;
  } catch {
    /* ungültiger Link → Startseite */
  }
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          c.navigate(link);
          return c.focus();
        }
      }
      return self.clients.openWindow(link);
    }),
  );
});
