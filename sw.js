// PS STORE - Offline Service Worker (v1.0)
const CACHE_NAME = 'ps-store-offline-v1';
const CORE_ASSETS = [
  './',
  './index.html'
];

// تثبيت الكاش وتخزين الصفحة الرئيسية فوراً
self.addEventListener('install', (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(CORE_ASSETS).catch(() => {});
    })
  );
});

// تفعيل الكاش وحذف أي إصدارات قديمة تلقائياً
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((cacheNames) => {
      return Promise.all(
        cacheNames
          .filter((name) => name !== CACHE_NAME)
          .map((name) => caches.delete(name))
      );
    }).then(() => self.clients.claim())
  );
});

// استراتيجية ذكية للتعامل مع الطلبات (HTML + صور الألعاب + خطوط Google)
self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  const isSameOrigin = url.origin === self.location.origin;
  const isGoogleFonts = url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com';
  const isImage = req.destination === 'image' || /\.(jpg|jpeg|png|webp|gif|svg)$/i.test(url.pathname);

  if (!isSameOrigin && !isGoogleFonts) {
    return;
  }

  // 1. لصفحات HTML: الشبكة أولاً لتحديث قائمة الألعاب، والرجوع للكاش عند انقطاع الإنترنت
  if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
    event.respondWith(
      fetch(req)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            const copy = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
          }
          return networkResponse;
        })
        .catch(() => {
          return caches.match(req).then((cached) => cached || caches.match('./index.html'));
        })
    );
    return;
  }

  // 2. للصور والخطوط وملفات الموقع: الكاش أولاً لسرعة فائقة وعمل كامل أوفلاين
  if (isImage || isGoogleFonts || isSameOrigin) {
    event.respondWith(
      caches.match(req).then((cachedResponse) => {
        if (cachedResponse) {
          return cachedResponse;
        }
        return fetch(req)
          .then((networkResponse) => {
            if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
              const copy = networkResponse.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
            }
            return networkResponse;
          })
          .catch(() => {
            return new Response('', { status: 404, statusText: 'Offline Not Cached' });
          });
      })
    );
  }
});
