// PS STORE - Offline Service Worker (v1.2 - ID-based Catalog Images with jpg, png, webp)
const CACHE_NAME = 'ps-store-offline-v3';
const CORE_ASSETS = [
    './',
    './index.html'
];

const IMAGE_EXTENSIONS = ['jpg', 'png', 'webp'];

// قائمة المعرّفات (IDs) الافتراضية للكتالوج والعروض
const DEFAULT_CATALOG_IDS = [
    'offer_9999', 'offer_9998', '9999', '9998',
    ...Array.from({ length: 163 }, (_, i) => String(i + 1)),
    ...Array.from({ length: 113 }, (_, i) => String(999 - i))
];

let currentCatalogIds = [...DEFAULT_CATALOG_IDS];

// تحويل الـ ID إلى قائمة مسارات بالامتدادات (jpg, png, webp)
function getUrlsForId(rawId) {
    const cleanId = String(rawId || '').trim();
    if (!cleanId) return [];

    // إذا كان المعرّف يحتوي بالفعل على امتداد، نستخدمه كما هو مع إتاحة الامتدادات الأخرى لنفس الاسم الأساسي
    const extMatch = cleanId.match(/\.(jpg|jpeg|png|webp)$/i);
    const baseId = extMatch ? cleanId.replace(/\.(jpg|jpeg|png|webp)$/i, '') : cleanId;

    const urls = IMAGE_EXTENSIONS.map((ext) => `./images/${baseId}.${ext}`);

    // في حال كان ID عروض ولم يبدأ بـ offer_ نضيف أيضاً مسار offer_ كاحتمال إضافي
    if (!baseId.startsWith('offer_') && /^999[89]$/.test(baseId)) {
        IMAGE_EXTENSIONS.forEach((ext) => {
            urls.push(`./images/offer_${baseId}.${ext}`);
        });
    }

    return [...new Set(urls)];
}

function buildCatalogImagesFromIds(ids = currentCatalogIds) {
    const list = Array.isArray(ids) && ids.length > 0 ? ids : DEFAULT_CATALOG_IDS;
    const allUrls = [];
    for (const id of list) {
        allUrls.push(...getUrlsForId(id));
    }
    return [...new Set(allUrls)];
}

async function precacheImagesInBackground(cache, ids = currentCatalogIds) {
    const catalogImages = buildCatalogImagesFromIds(ids);
    const batchSize = 15;

    for (let i = 0; i < catalogImages.length; i += batchSize) {
        const batch = catalogImages.slice(i, i + batchSize);
        await Promise.all(
            batch.map(async(url) => {
                try {
                    const existing = await cache.match(url);
                    if (existing) return;
                    const res = await fetch(url, { cache: 'no-cache' });
                    if (res && (res.ok || res.type === 'opaque')) {
                        await cache.put(url, res);
                    }
                } catch (_) {
                    // تجاهل الامتدادات غير الموجودة لهذا الـ ID دون إيقاف بقية التحميل
                }
            })
        );
    }
}

// محاولة إيجاد صورة لنفس الـ ID بامتداد بديل (jpg / png / webp) عند فشل الامتداد المطلوب
async function resolveImageByIdFallback(request, cache) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^(.*\/images\/)([^/]+)\.(jpg|jpeg|png|webp)$/i);
    if (!match) return null;

    const [, prefix, baseName, requestedExt] = match;
    const candidates = IMAGE_EXTENSIONS
        .filter((ext) => ext.toLowerCase() !== requestedExt.toLowerCase())
        .map((ext) => `${url.origin}${prefix}${baseName}.${ext}`);

    for (const candidateUrl of candidates) {
        const cachedAlt = await cache.match(candidateUrl);
        if (cachedAlt) return cachedAlt;
    }

    for (const candidateUrl of candidates) {
        try {
            const netAlt = await fetch(candidateUrl);
            if (netAlt && (netAlt.ok || netAlt.type === 'opaque')) {
                await cache.put(candidateUrl, netAlt.clone());
                return netAlt;
            }
        } catch (_) {
            // متابعة تجربة الامتداد التالي
        }
    }

    return null;
}

// تثبيت الكاش وتخزين الصفحة الرئيسية فوراً + تحميل صور الكتالوج في الخلفية
self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then(async(cache) => {
            await cache.addAll(CORE_ASSETS).catch(() => {});
            await precacheImagesInBackground(cache, currentCatalogIds);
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

// استقبال أوامر من الصفحة لتحديث الـ IDs أو إعادة تحميل صور الكتالوج
self.addEventListener('message', (event) => {
    if (!event.data) return;

    if (event.data.type === 'SET_CATALOG_IDS' && Array.isArray(event.data.ids)) {
        currentCatalogIds = event.data.ids;
        event.waitUntil(
            caches.open(CACHE_NAME).then((cache) => precacheImagesInBackground(cache, currentCatalogIds))
        );
    }

    if (event.data.type === 'PRECACHE_ALL_IMAGES') {
        if (Array.isArray(event.data.ids) && event.data.ids.length > 0) {
            currentCatalogIds = event.data.ids;
        }
        event.waitUntil(
            caches.open(CACHE_NAME).then((cache) => precacheImagesInBackground(cache, currentCatalogIds))
        );
    }
});

// استراتيجية ذكية للتعامل مع الطلبات (HTML + صور الألعاب بالـ ID والامتدادات + خطوط Google)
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

    // 2. للصور والخطوط وملفات الموقع
    if (isImage || isGoogleFonts || isSameOrigin) {
        event.respondWith(
            caches.open(CACHE_NAME).then(async(cache) => {
                const cachedResponse = await cache.match(req);
                if (cachedResponse) {
                    return cachedResponse;
                }

                try {
                    const networkResponse = await fetch(req);
                    if (networkResponse && (networkResponse.ok || networkResponse.type === 'opaque')) {
                        await cache.put(req, networkResponse.clone());
                        return networkResponse;
                    }
                } catch (_) {
                    // سنحاول الامتدادات البديلة للصورة إن وُجدت
                }

                if (isImage) {
                    const fallbackImage = await resolveImageByIdFallback(req, cache);
                    if (fallbackImage) {
                        return fallbackImage;
                    }
                    return new Response('', { status: 404, statusText: 'Image ID Not Found in jpg/png/webp' });
                }

                return new Response('', { status: 404, statusText: 'Offline Not Cached' });
            })
        );
    }
});
