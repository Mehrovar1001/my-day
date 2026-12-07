// Service worker: приложение открывается без интернета + принимает серверные Web Push звонки и уведомления.
// При каждом обновлении приложения увеличивай VERSION — тогда телефоны скачают новую версию.
const VERSION = 'my-day-v3.2.0';
const SHELL = [
  './', './index.html', './css/style.css', './js/app.js', './js/store.js', './js/content.js', './js/config.js', './js/icons.js',
  './vendor/supabase.js', './manifest.webmanifest', './icons/icon-192.png', './icons/icon-512.png', './icons/icon-maskable-512.png', './icons/logo-256.png', './icons/favicon-64.png', './icons/apple-touch-icon.png', './icons/ai-caller.jpg',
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

// Серверный Web Push: звонок ИИ, уведомление ИИ или напоминание (работает даже при закрытом приложении)
self.addEventListener('push', e => {
  let data = {};
  try { data = e.data ? e.data.json() : {}; } catch { data = { title: 'Мой день', body: e.data ? e.data.text() : '' }; }
  const isCall = data.type === 'ai_call';
  const title = data.title || (isCall ? '📞 Звонит ИИ-помощник' : 'Мой день');
  const opts = {
    body: data.body || '',
    icon: isCall ? 'icons/ai-caller.jpg' : 'icons/icon-192.png',
    badge: 'icons/favicon-64.png',
    tag: isCall ? `ai-call-${data.call_id || 'x'}` : (data.type === 'ai_notify' ? `ai-notify-${data.call_id || 'x'}` : `rem-${data.reminder_id || 'x'}`),
    renotify: true,
    requireInteraction: isCall,
    vibrate: isCall ? [500, 200, 500, 200, 500, 200, 500] : [200, 100, 200],
    data,
    ...(isCall ? { actions: [{ action: 'answer', title: '📞 Ответить' }, { action: 'snooze', title: '⏱ Через 5 мин' }] } : {}),
  };
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    let visibleDelivered = false;
    for (const c of list) {
      if (c.visibilityState === 'visible') {
        c.postMessage({ type: isCall ? 'incoming_call' : 'push_event', data });
        visibleDelivered = true;
      }
    }
    if (!visibleDelivered || !isCall) {
      await self.registration.showNotification(title, opts);
    }
  })());
});

// Нажатие на уведомление открывает приложение и (если это звонок ИИ) сразу экран звонка
self.addEventListener('notificationclick', e => {
  e.notification.close();
  const d = e.notification.data || {};
  const act = e.action || '';
  let targetUrl = d.url || './';
  if (d.type === 'ai_call' && d.call_id) {
    if (act === 'snooze') targetUrl = `./?snooze=${encodeURIComponent(d.call_id)}`;
    else targetUrl = `./?call=${encodeURIComponent(d.call_id)}${act === 'answer' ? '&answer=1' : ''}`;
  } else if (d.type === 'ai_notify' && d.call_id) {
    targetUrl = `./?call=${encodeURIComponent(d.call_id)}&notify=1`;
  }
  e.waitUntil((async () => {
    const list = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of list) {
      if ('focus' in c) {
        await c.focus();
        if (d.type === 'ai_call' || d.type === 'ai_notify') {
          c.postMessage({ type: act === 'snooze' ? 'snooze_call' : 'incoming_call', data: d, autoAnswer: act === 'answer' || d.type === 'ai_notify' });
        }
        return;
      }
    }
    return self.clients.openWindow(targetUrl);
  })());
});
