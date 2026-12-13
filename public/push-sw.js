/* Web Push handler imported into the Workbox PWA Service Worker
 * Optimized for iOS Safari PWA (16.4+), Android Chrome / Samsung Internet (Browser & PWA), and Desktop browsers.
 */

var CATEGORY_META = {
  cancellations: {
    prefix: 'Ders İptali · ',
    vibrate: [200, 90, 200, 90, 280],
    requireInteraction: true,
    actionTitle: 'Programı Gör',
  },
  overrides: {
    prefix: 'Program Değişikliği · ',
    vibrate: [160, 80, 160],
    requireInteraction: false,
    actionTitle: 'Programı Gör',
  },
  announcements: {
    prefix: 'Duyuru · ',
    vibrate: [140, 70, 140],
    requireInteraction: false,
    actionTitle: 'Duyuruyu Aç',
  },
  polls: {
    prefix: 'Canlı Anket · ',
    vibrate: [120, 60, 120],
    requireInteraction: false,
    actionTitle: 'Ankete Katıl',
  },
  custom: {
    prefix: '',
    vibrate: [130, 60, 130],
    requireInteraction: false,
    actionTitle: 'Uygulamayı Aç',
  },
};

function formatNotificationTitle(rawTitle, category) {
  var base = typeof rawTitle === 'string' && rawTitle.trim()
    ? rawTitle.trim().slice(0, 120)
    : 'İnönü Tıp Dönem I';
  var meta = CATEGORY_META[category] || CATEGORY_META.custom;
  if (!meta.prefix) return base;
  var lowerBase = base.toLowerCase();
  var lowerPrefixWord = meta.prefix.split('·')[0].trim().toLowerCase();
  if (lowerBase.indexOf(lowerPrefixWord) === 0) return base;
  return (meta.prefix + base).slice(0, 130);
}

function updateAppBadge(count) {
  try {
    if (self.navigator && typeof self.navigator.setAppBadge === 'function') {
      return self.navigator.setAppBadge(count).catch(function () {});
    }
  } catch {
    // ignore unsupported badge errors
  }
  return Promise.resolve();
}

function clearAppBadgeSafe() {
  try {
    if (self.navigator && typeof self.navigator.clearAppBadge === 'function') {
      return self.navigator.clearAppBadge().catch(function () {});
    }
  } catch {
    // ignore unsupported badge errors
  }
  return Promise.resolve();
}

function resolveSwAssetUrl(relPath) {
  try {
    var base = (self.registration && self.registration.scope) || self.location.href;
    return new URL(relPath, base).href;
  } catch {
    return relPath;
  }
}

self.addEventListener('install', function (event) {
  try {
    var assets = [
      resolveSwAssetUrl('push-badge-96.png'),
      resolveSwAssetUrl('pwa-192x192.png'),
    ];
    event.waitUntil(
      caches
        .open('inonu-push-assets-v2')
        .then(function (cache) {
          return Promise.all(
            assets.map(function (url) {
              return cache.add(new Request(url, { cache: 'reload' })).catch(function () {});
            }),
          );
        })
        .catch(function () {}),
    );
  } catch {
    // ignore cache warm errors
  }
});

self.addEventListener('activate', function (event) {
  var legacyCaches = [
    'inonu-r2-pdfs-cache',
    'inonu-food-images-cache',
    'inonu-schedules-v1',
    'inonu-lazy-chunks-cache',
    'inonu-lazy-chunks-cache-v2',
    'inonu-lazy-chunks-cache-v3',
    'inonu-push-assets-v1',
  ];
  event.waitUntil(
    caches
      .keys()
      .then(function (keys) {
        return Promise.all(
          keys.map(function (key) {
            if (legacyCaches.indexOf(key) !== -1) {
              return caches.delete(key).catch(function () {});
            }
            return Promise.resolve();
          }),
        );
      })
      .catch(function () {}),
  );
});

function resolveScopedIndexUrl() {
  try {
    var base = (self.registration && self.registration.scope) || self.location.href;
    return new URL('index.html', base).href;
  } catch {
    return './index.html';
  }
}

function fetchNavigationWithTimeout(request, timeoutMs) {
  return new Promise(function (resolve, reject) {
    var settled = false;
    var timer = setTimeout(function () {
      if (!settled) {
        settled = true;
        reject(new Error('Navigation network timeout'));
      }
    }, timeoutMs);

    var fetchReq;
    try {
      fetchReq = new Request(request.url, {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'follow',
      });
    } catch {
      fetchReq = request;
    }

    fetch(fetchReq)
      .then(function (resp) {
        clearTimeout(timer);
        if (settled) return;
        settled = true;
        if (!resp || !resp.ok) {
          reject(new Error('Navigation HTTP ' + (resp ? resp.status : 0)));
          return;
        }
        var ct = ((resp.headers && resp.headers.get('content-type')) || '').toLowerCase();
        if (ct && ct.indexOf('text/html') === -1 && ct.indexOf('application/xhtml') === -1) {
          reject(new Error('Unexpected navigation content-type'));
          return;
        }
        try {
          var copy = resp.clone();
          caches.open('inonu-html-nav-v1').then(function (cache) {
            return cache.put(resolveScopedIndexUrl(), copy);
          }).catch(function () {});
        } catch {
          // ignore cache write error
        }
        resolve(resp);
      })
      .catch(function (err) {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          reject(err);
        }
      });
  });
}

self.addEventListener('fetch', function (event) {
  var req = event.request;
  if (!req || req.method !== 'GET') return;

  var isNavigate = false;
  try {
    isNavigate =
      req.mode === 'navigate' ||
      (req.headers && (req.headers.get('accept') || '').indexOf('text/html') !== -1);
  } catch {
    isNavigate = req.mode === 'navigate';
  }
  if (!isNavigate) return;

  try {
    var url = new URL(req.url);
    if (url.origin !== self.location.origin) return;
    if (url.pathname.indexOf('/api/') !== -1) return;
    if (/\.(js|mjs|css|json|png|jpg|jpeg|webp|svg|ico|woff2?|pdf|webmanifest)$/i.test(url.pathname)) {
      return;
    }
  } catch {
    return;
  }

  event.respondWith(
    fetchNavigationWithTimeout(req, 4000).catch(function () {
      var indexUrl = resolveScopedIndexUrl();
      return caches.match(req, { ignoreSearch: true }).then(function (directHit) {
        if (directHit) return directHit;
        return caches.open('inonu-html-nav-v1').then(function (navCache) {
          return navCache.match(indexUrl, { ignoreSearch: true });
        }).then(function (navHit) {
          if (navHit) return navHit;
          return caches.match(indexUrl, { ignoreSearch: true }).then(function (precacheHit) {
            if (precacheHit) return precacheHit;
            return caches.match('index.html', { ignoreSearch: true }).then(function (relHit) {
              return relHit || fetch(req);
            });
          });
        });
      });
    }),
  );
});

self.addEventListener('push', function (event) {
  var data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    try {
      var txt = event.data ? event.data.text() : '';
      data = txt ? { body: txt } : {};
    } catch {
      data = {};
    }
  }

  var category = typeof data.category === 'string' && CATEGORY_META[data.category]
    ? data.category
    : 'custom';
  var meta = CATEGORY_META[category];
  var title = formatNotificationTitle(data.title, category);
  var body = typeof data.body === 'string' && data.body.trim()
    ? data.body.trim().slice(0, 320)
    : 'Yeni bir güncelleme var.';
  var tag = typeof data.tag === 'string' && data.tag.trim()
    ? data.tag.trim().slice(0, 80)
    : 'inonu-tip-' + category;
  var rawUrl = typeof data.url === 'string' ? data.url.trim() : './';
  var safeUrl = rawUrl.startsWith('./') || rawUrl.startsWith('/') || rawUrl.startsWith('#')
    ? rawUrl
    : './';
  var timestamp = typeof data.sentAtMs === 'number' && Number.isFinite(data.sentAtMs)
    ? data.sentAtMs
    : Date.now();

  var iconUrl = resolveSwAssetUrl('pwa-192x192.png');
  var badgeUrl = resolveSwAssetUrl('push-badge-96.png');

  var richOptions = {
    body: body,
    icon: iconUrl,
    badge: badgeUrl,
    tag: tag,
    renotify: true,
    timestamp: timestamp,
    dir: 'auto',
    lang: 'tr',
    vibrate: meta.vibrate,
    requireInteraction: meta.requireInteraction,
    actions: [{ action: 'open', title: meta.actionTitle }],
    data: { url: safeUrl, category: category },
  };

  var minimalOptions = {
    body: body,
    icon: iconUrl,
    badge: badgeUrl,
    tag: tag,
    data: { url: safeUrl, category: category },
  };

  event.waitUntil(
    self.registration
      .showNotification(title, richOptions)
      .catch(function () {
        return self.registration.showNotification(title, minimalOptions);
      })
      .then(function () {
        return updateAppBadge(1);
      }),
  );
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var rawUrl = event.notification && event.notification.data && typeof event.notification.data.url === 'string'
    ? event.notification.data.url
    : './';
  var resolvedUrl;
  try {
    var candidate = new URL(rawUrl, self.registration.scope || self.location.origin);
    resolvedUrl = candidate.origin === self.location.origin
      ? candidate.href
      : new URL('./', self.registration.scope || self.location.origin).href;
  } catch {
    resolvedUrl = new URL('./', self.registration.scope || self.location.origin).href;
  }

  event.waitUntil(
    clearAppBadgeSafe().then(function () {
      return self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
        for (var i = 0; i < clientList.length; i += 1) {
          var client = clientList[i];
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
      });
    }),
  );
});

self.addEventListener('pushsubscriptionchange', function (event) {
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (clientList) {
      for (var i = 0; i < clientList.length; i += 1) {
        try {
          clientList[i].postMessage({ type: 'INONU_PUSH_SUBSCRIPTION_CHANGED' });
        } catch {
          // ignore
        }
      }
    }),
  );
});
