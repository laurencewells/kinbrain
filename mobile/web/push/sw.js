// Dedicated Web Push service worker scoped to /app/push/ so it never conflicts
// with Flutter Web's flutter_service_worker.js at /app/.

self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  let data = {};
  if (event.data) {
    try {
      data = event.data.json() || {};
    } catch (_) {
      try {
        data = { body: event.data.text() };
      } catch (_) {
        data = {};
      }
    }
  }

  const title =
    typeof data.title === 'string' && data.title.trim()
      ? data.title.trim()
      : 'Notification';
  const body =
    typeof data.body === 'string' && data.body.trim()
      ? data.body.trim()
      : 'You have a new update.';
  const url =
    typeof data.url === 'string' && data.url.startsWith('/')
      ? data.url
      : '/app/';
  const tag =
    typeof data.tag === 'string' && data.tag.trim()
      ? data.tag.trim()
      : undefined;

  // iOS Safari requires showNotification() inside event.waitUntil() on every push.
  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      icon: '/app/icons/Icon-192.png',
      badge: '/app/icons/Icon-192.png',
      ...(tag ? { tag } : {}),
      data: { url },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification &&
      event.notification.data &&
      typeof event.notification.data.url === 'string' &&
      event.notification.data.url.startsWith('/'))
      ? event.notification.data.url
      : '/app/';

  event.waitUntil(
    (async () => {
      const fullUrl = new URL(targetUrl, self.location.origin).href;
      const clientList = await self.clients.matchAll({
        type: 'window',
        includeUncontrolled: true,
      });
      for (const client of clientList) {
        if (client.url.startsWith(new URL('/app/', self.location.origin).href)) {
          if ('focus' in client) {
            await client.focus();
            return;
          }
        }
      }
      if (self.clients.openWindow) {
        await self.clients.openWindow(fullUrl);
      }
    })()
  );
});
