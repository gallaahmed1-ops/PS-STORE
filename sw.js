// PS STORE - Offline Service Worker (v2.0)
// كاش مفصول (ملفات الموقع + صور الألعاب) + تحميل ذكي متسلسل للامتدادات + تقارير تقدم

const STATIC_CACHE = 'ps-store-static-v4';
const IMAGE_CACHE = 'ps-store-images-v4';
const KEEP_CACHES = new Set([STATIC_CACHE, IMAGE_CACHE]);

const CORE_ASSETS = [
    './',
    './index.html'
];

const IMAGE_EXTENSIONS = ['jpg', 'png', 'webp'];
const PRECACHE_CONCURRENCY = 6;
const NAVIGATION_TIMEOUT_MS = 4500;

// قائمة المعرّفات الافتراضية المطابقة لكتالوج المتجر الحالي (PS4: 1..182, PS3: 887..999, Offers)
const DEFAULT_CATALOG_IDS = [
    'offer_9999',
    'offer_9998',
    ...Array.from({ length: 182 }, (_, i) => String(i + 1)),
    ...Array.from({ length: 113 }, (_, i) => String(999 - i))
];

let currentCatalogIds = [...DEFAULT_CATALOG_IDS];
let isPrecaching = false;
let pendingPrecacheIds = null;

// صورة SVG بديلة خفيفة تُعرض تلقائياً عند عدم توفر صورة اللعبة في الكاش وقت الأوفلاين
const OFFLINE_IMAGE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="300" viewBox="0 0 240 300">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e293b"/>
    </linearGradient>
  </defs>
  <rect width="240" height="300" rx="14" fill="url(#bg)"/>
  <circle cx="120" cy="128" r="36" fill="none" stroke="#00f0ff" stroke-opacity="0.35" stroke-width="3"/>
  <path d="M104 128h32M120 112v32" stroke="#00f0ff" stroke-opacity="0.45" stroke-width="4" stroke-linecap="round"/>
  <text x="120" y="196" fill="#94a3b8" font-family="sans-serif" font-size="14" font-weight="700" text-anchor="middle">PS STORE</text>
  <text x="120" y="218" fill="#64748b" font-family="sans-serif" font-size="11" text-anchor="middle">غير محفوظة أوفلاين</text>
</svg>`;

function normalizeBaseId(rawId) {
    const clean = String(rawId || '').trim();
    if (!clean) return '';
    return clean.replace(/\.(jpg|jpeg|png|webp)$/i, '');
}

function getCandidateUrlsForId(rawId) {
    const baseId = normalizeBaseId(rawId);
    if (!baseId) return [];
    const urls = IMAGE_EXTENSIONS.map((ext) => `./images/${baseId}.${ext}`);
    if (!baseId.startsWith('offer_') && /^999[89]$/.test(baseId)) {
        IMAGE_EXTENSIONS.forEach((ext) => {
            urls.push(`./images/offer_${baseId}.${ext}`);
        });
    }
    return [...new Set(urls)];
}

async function broadcastToClients(message) {
    try {
        const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
        for (const client of clients) {
            client.postMessage(message);
        }
    } catch (_) {}
}

// فحص سريع إذا كان أي امتداد لنفس المعرّف محفوظاً مسبقاً في الكاش
async function hasCachedImageForId(cache, baseId) {
    const candidates = getCandidateUrlsForId(baseId);
    for (const url of candidates) {
        const hit = await cache.match(url);
        if (hit) return true;
    }
    return false;
}

// جلب وتخزين صورة واحدة للـ ID بالتتابع (يتوقف فور إيجاد أول امتداد متوفر لمنع 404 مكررة)
async function cacheSingleImageById(cache, baseId) {
    const alreadyCached = await hasCachedImageForId(cache, baseId);
    if (alreadyCached) return true;

    const candidates = getCandidateUrlsForId(baseId);
    for (const url of candidates) {
        try {
            const res = await fetch(url, { cache: 'default' });
            if (res && (res.ok || res.type === 'opaque')) {
                await cache.put(url, res);
                return true;
            }
        } catch (_) {
            // إذا انقطع الإنترنت نتوقف عن المحاولة فوراً لهذا المعرّف
            break;
        }
    }
    return false;
}

// تحميل صور الكتالوج في الخلفية بعدد اتصالات محدود (Worker Pool) دون حجب تثبيت الـ SW
async function precacheImagesInBackground(ids = currentCatalogIds) {
    const uniqueIds = [...new Set((Array.isArray(ids) && ids.length > 0 ? ids : DEFAULT_CATALOG_IDS).map(normalizeBaseId).filter(Boolean))];
    if (uniqueIds.length === 0) return;

    if (isPrecaching) {
        pendingPrecacheIds = uniqueIds;
        return;
    }

    isPrecaching = true;
    const total = uniqueIds.length;
    let index = 0;
    let done = 0;
    let cachedCount = 0;

    try {
        const cache = await caches.open(IMAGE_CACHE);

        async function worker() {
            while (index < total) {
                const currentIdx = index++;
                const baseId = uniqueIds[currentIdx];
                const ok = await cacheSingleImageById(cache, baseId);
                done += 1;
                if (ok) cachedCount += 1;

                if (done % 15 === 0 || done === total) {
                    await broadcastToClients({
                        type: 'PRECACHE_PROGRESS',
                        done,
                        total,
                        cached: cachedCount,
                        isComplete: done === total
                    });
                }
            }
        }

        const workers = Array.from(
            { length: Math.min(PRECACHE_CONCURRENCY, total) },
            () => worker()
        );
        await Promise.all(workers);
    } finally {
        isPrecaching = false;
        if (pendingPrecacheIds) {
            const nextIds = pendingPrecacheIds;
            pendingPrecacheIds = null;
            precacheImagesInBackground(nextIds);
        }
    }
}

// محاولة إيجاد صورة لنفس الـ ID بامتداد بديل (الكاش أولاً ثم الشبكة)
async function resolveImageByIdFallback(request, cache) {
    const url = new URL(request.url);
    const match = url.pathname.match(/^(.*\/images\/)([^/]+)\.(jpg|jpeg|png|webp)$/i);
    if (!match) return null;

    const [, prefix, baseName, requestedExt] = match;
    const candidates = IMAGE_EXTENSIONS
        .filter((ext) => ext.toLowerCase() !== requestedExt.toLowerCase())
        .map((ext) => `${url.origin}${prefix}${baseName}.${ext}`);

    // 1. الكاش أولاً (فوري وأوفلاين)
    for (const candidateUrl of candidates) {
        const cachedAlt = await cache.match(candidateUrl);
        if (cachedAlt) return cachedAlt;
    }

    // 2. الشبكة فقط عند توفر الامتداد البديل
    for (const candidateUrl of candidates) {
        try {
            const netAlt = await fetch(candidateUrl);
            if (netAlt && (netAlt.ok || netAlt.type === 'opaque')) {
                await cache.put(candidateUrl, netAlt.clone());
                return netAlt;
            }
        } catch (_) {
            break;
        }
    }

    return null;
}

function fetchWithTimeout(request, timeoutMs) {
    return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('network-timeout')), timeoutMs);
        fetch(request)
            .then((res) => {
                clearTimeout(timer);
                resolve(res);
            })
            .catch((err) => {
                clearTimeout(timer);
                reject(err);
            });
    });
}

// 1. التثبيت: تخزين الملفات الأساسية فقط لسرعة التفعيل وعدم فشل التثبيت على الموبايل
self.addEventListener('install', (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(STATIC_CACHE).then(async (cache) => {
            await Promise.allSettled(
                CORE_ASSETS.map((asset) => cache.add(asset))
            );
        })
    );
});

// 2. التفعيل: تنظيف الإصدارات القديمة فقط مع الحفاظ على كاش الصور السليم
self.addEventListener('activate', (event) => {
    event.waitUntil(
        (async () => {
            if (self.registration && self.registration.navigationPreload) {
                try {
                    await self.registration.navigationPreload.enable();
                } catch (_) {}
            }

            const cacheNames = await caches.keys();
            await Promise.all(
                cacheNames
                    .filter((name) => !KEEP_CACHES.has(name))
                    .map((name) => caches.delete(name))
            );

            await self.clients.claim();
        })()
    );
});

// 3. استقبال الأوامر من الصفحة
self.addEventListener('message', (event) => {
    const data = event.data;
    if (!data) return;

    if (data.type === 'SET_CATALOG_IDS' || data.type === 'PRECACHE_ALL_IMAGES') {
        if (Array.isArray(data.ids) && data.ids.length > 0) {
            currentCatalogIds = data.ids;
        }
        event.waitUntil(precacheImagesInBackground(currentCatalogIds));
        return;
    }

    if (data.type === 'GET_CACHE_STATUS') {
        event.waitUntil(
            caches.open(IMAGE_CACHE).then(async (cache) => {
                const keys = await cache.keys();
                await broadcastToClients({
                    type: 'CACHE_STATUS',
                    cachedImagesCount: keys.length,
                    isPrecaching
                });
            })
        );
        return;
    }

    if (data.type === 'CLEAR_IMAGE_CACHE') {
        event.waitUntil(
            caches.delete(IMAGE_CACHE).then(() => broadcastToClients({ type: 'IMAGE_CACHE_CLEARED' }))
        );
    }
});

// 4. استراتيجية التعامل مع الطلبات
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

    // أ) صفحات HTML: الشبكة أولاً مع مهلة زمنية سريعة، ثم الرجوع للكاش
    if (req.mode === 'navigate' || (req.headers.get('accept') || '').includes('text/html')) {
        event.respondWith(
            (async () => {
                const staticCache = await caches.open(STATIC_CACHE);
                try {
                    const preloadRes = await event.preloadResponse;
                    const networkRes = preloadRes || await fetchWithTimeout(req, NAVIGATION_TIMEOUT_MS);
                    if (networkRes && networkRes.ok) {
                        await staticCache.put(req, networkRes.clone());
                    }
                    return networkRes;
                } catch (_) {
                    return (
                        (await staticCache.match(req)) ||
                        (await staticCache.match('./index.html')) ||
                        (await staticCache.match('./'))
                    );
                }
            })()
        );
        return;
    }

    // ب) صور الألعاب: الكاش أولاً (IMAGE_CACHE) مع امتداد بديل وصورة SVG احتياطية عند الأوفلاين
    if (isImage) {
        event.respondWith(
            (async () => {
                const imgCache = await caches.open(IMAGE_CACHE);
                const cached = await imgCache.match(req);
                if (cached) return cached;

                try {
                    const netRes = await fetch(req);
                    if (netRes && (netRes.ok || netRes.type === 'opaque')) {
                        await imgCache.put(req, netRes.clone());
                        return netRes;
                    }
                } catch (_) {
                    // سنبحث في الامتدادات البديلة
                }

                const altImage = await resolveImageByIdFallback(req, imgCache);
                if (altImage) return altImage;

                // صورة SVG خفيفة بدلاً من أيقونة صورة مكسورة
                return new Response(OFFLINE_IMAGE_SVG, {
                    status: 200,
                    headers: { 'Content-Type': 'image/svg+xml; charset=utf-8' }
                });
            })()
        );
        return;
    }

    // ج) الخطوط وبقية ملفات الموقع: الكاش أولاً مع التحديث في الخلفية
    event.respondWith(
        (async () => {
            const staticCache = await caches.open(STATIC_CACHE);
            const cached = await staticCache.match(req);
            if (cached) return cached;

            try {
                const netRes = await fetch(req);
                if (netRes && (netRes.ok || netRes.type === 'opaque')) {
                    await staticCache.put(req, netRes.clone());
                    return netRes;
                }
            } catch (_) {}

            return new Response('', { status: 503, statusText: 'Offline Not Cached' });
        })()
    );
});
