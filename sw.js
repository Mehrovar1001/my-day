// Service worker: приложение открывается и без интернета.
// При каждом обновлении приложения увеличивай VERSION — тогда телефоны скачают новую версию.
const VERSION = 'my-day-v2.6.0';
const SHELL = [
  './', './index.html', './css/style.css', './js/app.js', './js/store.js', './js/content.js', './js/config.js', './js/icons.js',
  './vendor/supabase.js', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/logo-256.png', './icons/favicon-64.png', './icons/apple-touch-icon.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return; // Supabase — всегда через сеть
  // Сначала сеть (чтобы получать обновления), при отсутствии сети — кэш
  e.respondWith(
    // no-cache: всегда сверяемся с сервером (если файл не менялся — сервер ответит быстро «304»)
    fetch(e.request, { cache: 'no-cache' }).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});

// Нажатие на уведомление-напоминание открывает приложение
self.addEventListener('notificationclick', e => {
  e.notification.close();
  e.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(list => {
    for (const c of list) if ('focus' in c) return c.focus();
    return self.clients.openWindow('./');
  }));
});
