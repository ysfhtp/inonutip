/* Web Push handler imported into the Workbox PWA Service Worker */

self.addEventListener('push', function (event) {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try {
      const txt = event.data ? event.data.text() : '';
      data = txt ? { body: txt } : {};
    } catch {
      data = {};
    }
  }

  const title = typeof data.title === 'string' && data.title.trim()
    ? data.title.trim().slice(0, 120)
    : 'İnönü Tıp Dönem I';
  const body = typeof data.body === 'string' && data.body.trim()
    ? data.body.trim().slice(0, 320)
    : 'Yeni bir güncelleme var.';
  const tag = typeof data.tag === 'string' && data.tag.trim()
    ? data.tag.trim().slice(0, 80)
    : 'inonu-tip-push';
  const rawUrl = typeof data.url === 'string' ? data.url.trim() : './';
  const safeUrl = rawUrl.startsWith('./') || rawUrl.startsWith('/') || rawUrl.startsWith('#')
    ? rawUrl
    : './';

  event.waitUntil(
    self.registration.showNotification(title, {
      body: body,
      icon: './pwa-192x192.png',
      badge: './pwa-192x192.png',
      tag: tag,
      renotify: true,
      data: { url: safeUrl },
    }),
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  const rawUrl = event.notification && event.notification.data && typeof event.notification.data.url === 'string'
    ? event.notification.data.url
    : './';
  let resolvedUrl;
  try {
    const candidate = new URL(rawUrl, self.registration.scope || self.location.origin);
    resolvedUrl = candidate.origin === self.location.origin
      ? candidate.href
      : new URL('./', self.registration.scope || self.location.origin).href;
  } catch {
    resolvedUrl = new URL('./', self.registration.scope || self.location.origin).href;
  }

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (let i = 0; i < clientList.length; i += 1) {
        const client = clientList[i];
        if (client && 'focus' in client) {
          if ('navigate' in client && rawUrl && rawUrl !== './') {
            try {
              client.navigate(resolvedUrl);
            } catch {
              // ignore navigation errors on focused clients
            }
          }
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(resolvedUrl);
      }
      return undefined;
    }),
  );
});
