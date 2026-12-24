// Yemek Gelsin — işletme paneli service worker'ı (00 §10 alarm t=0 "ses + Web Push", 04 §4.5).
// Bildirim işler; bir de internet yokken açılan panelde tarayıcının hata sayfası yerine /panel-cevrimdisi.html'i gösterir
// (denetim 24.12.2026 ISL-12). Önbellekte YALNIZ bu statik dosya vardır: panel her zaman ağdan yüklenir, API yanıtı ve
// kişisel veri saklanmaz.
// Kayıt: components/push/push-client.ts → bildirim için kapsam '/panel/', çevrimdışı sayfa için ayrıca '/panel'
// ('/panel/' kapsamı canlı sipariş ekranının adresi olan /panel'i içermez). İkisi de updateViaCache: 'none'.
// Yük (API services/push/send.ts): { kind, title, body, url, tag, orderId } — müşteri adı/telefonu/adresi yoktur.

'use strict';

const PANEL_URL = '/panel';
// Kurye ekranı bu dosyayı '/kurye' kapsamıyla ayrıca kaydeder: yalnız "Yeni teslimat" bildirimi için
const COURIER_URL = '/kurye';

const OFFLINE_URL = '/panel-cevrimdisi.html';
const OFFLINE_CACHE = 'panel-cevrimdisi-v1';

/** Çevrimdışı sayfa önbellekte yoksa indirir. Hata yutulur: bildirim (asıl iş) buna bağlı kalmaz. */
async function cacheOfflinePage() {
  try {
    const cache = await self.caches.open(OFFLINE_CACHE);
    if (!(await cache.match(OFFLINE_URL))) await cache.add(new Request(OFFLINE_URL, { cache: 'reload' }));
  } catch (_err) {
    /* sonraki sayfa açılışında yeniden denenir */
  }
}

self.addEventListener('install', (event) => {
  // Yeni sürüm beklemeden devreye girsin (panel sayfaları önbelleğe alınmadığı için güvenli)
  self.skipWaiting();
  event.waitUntil(cacheOfflinePage());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await self.caches.keys().catch(() => []);
      await Promise.all(names.filter((n) => n.startsWith('panel-cevrimdisi-') && n !== OFFLINE_CACHE).map((n) => self.caches.delete(n)));
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (event) => {
  // Yalnız panel sayfasının açılışı; API, görsel ve betik isteklerine dokunulmaz
  if (event.request.mode !== 'navigate') return;
  const { pathname } = new URL(event.request.url);
  if (pathname !== PANEL_URL && !pathname.startsWith(PANEL_URL + '/')) return;
  event.respondWith(
    (async () => {
      try {
        const res = await fetch(event.request);
        event.waitUntil(cacheOfflinePage());
        return res;
      } catch (err) {
        const cached = await self.caches.match(OFFLINE_URL, { cacheName: OFFLINE_CACHE }).catch(() => undefined);
        if (cached) return cached;
        throw err;
      }
    })(),
  );
});

function readPayload(event) {
  if (!event.data) return {};
  try {
    return event.data.json() || {};
  } catch (_err) {
    return { body: event.data.text() };
  }
}

/** Yalnız bu kökene ait yol ("/panel…"); "//alan" ya da "/\\alan" gibi başka kökene giden adresler kabul edilmez. */
function isSameOriginPath(url) {
  if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//') || url.startsWith('/\\')) return false;
  try {
    return new URL(url, self.location.origin).origin === self.location.origin;
  } catch (_err) {
    return false;
  }
}

self.addEventListener('push', (event) => {
  const data = readPayload(event);
  const isOrder = data.kind !== 'test';
  const title = typeof data.title === 'string' && data.title ? data.title : 'Yeni sipariş';
  const options = {
    body: typeof data.body === 'string' ? data.body : '',
    // Aynı siparişin bildirimi yenisiyle değişir; renotify ile yine sesli/titreşimli uyarır
    tag: typeof data.tag === 'string' && data.tag ? data.tag : 'siparis',
    renotify: true,
    // Sipariş bildirimi dokunulana kadar ekranda kalır (masaüstü Chrome/Edge; mobilde sistem belirler)
    requireInteraction: isOrder,
    icon: '/brand/icon-192.png',
    // Android durum çubuğu rozeti: yalnız alfa kanalı kullanılır (beyaz işaret, şeffaf zemin)
    badge: '/brand/badge-96.png',
    lang: 'tr',
    dir: 'ltr',
    vibrate: isOrder ? [300, 120, 300, 120, 300] : [120],
    timestamp: Date.now(),
    data: { url: isSameOriginPath(data.url) ? data.url : PANEL_URL, orderId: data.orderId || null },
  };
  event.waitUntil(self.registration.showNotification(title, options));
});

/** Pencere kurye ekranı mı: /kurye, /kurye/… */
function isCourierClient(client) {
  try {
    const u = new URL(client.url);
    return u.origin === self.location.origin && (u.pathname === COURIER_URL || u.pathname.startsWith(COURIER_URL + '/'));
  } catch (_err) {
    return false;
  }
}

/** Pencere panel mi: /panel, /panel/… ya da panel.<alan adı> kökü. */
function isPanelClient(client) {
  try {
    const u = new URL(client.url);
    if (u.origin !== self.location.origin) return false;
    return u.pathname === PANEL_URL || u.pathname.startsWith(PANEL_URL + '/') || (u.hostname.startsWith('panel.') && u.pathname === '/');
  } catch (_err) {
    return false;
  }
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const target = new URL((event.notification.data && event.notification.data.url) || PANEL_URL, self.location.origin).href;
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
      // Açık panel varsa ona odaklan: kırmızı "YENİ SİPARİŞ" bandı her panel ekranında görünür
      const courier = isCourierClient({ url: target });
      const panel = windows.find(courier ? isCourierClient : isPanelClient);
      if (panel && 'focus' in panel) {
        await panel.focus();
        return;
      }
      await self.clients.openWindow(target);
    })(),
  );
});

// Tarayıcı aboneliği yenilediğinde (anahtar/uç değişimi) sunucuya yeni aboneliği bildir; oturum çerezi gider.
self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    (async () => {
      let sub = event.newSubscription || null;
      if (!sub && event.oldSubscription && event.oldSubscription.options) {
        sub = await self.registration.pushManager.subscribe(event.oldSubscription.options);
      }
      if (!sub) return;
      const courier = isCourierClient({ url: self.registration.scope });
      await fetch(courier ? '/api/v1/courier/push/subscribe' : '/api/v1/panel/push/subscribe', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(sub.toJSON()),
      });
    })().catch(() => undefined),
  );
});
