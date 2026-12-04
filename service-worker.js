/* ============================================================
   КабинетЪ кладоискателя — Service Worker
   Оффлайн-режим: оболочка приложения, данные и скриншоты РККА.
   Тайлы карт (Яндекс/ESRI/OSM) и тяжёлые геоданные НЕ кэшируются.
   ============================================================ */

const CACHE_VERSION = 'v2026-12-04-minimap-square-v181';
// build: в слой «Памятники археологии» добавлены районные агрегаты
// Тверской области (archaeolog.ru).
const CACHE_NAME    = 'kabinet-' + CACHE_VERSION;          // 'kabinet-v2026-10-12'
const CACHE_STATIC  = CACHE_NAME + '-static';              // HTML/JSON/CSS/JS, иконки
const CACHE_DATA    = CACHE_NAME + '-data';                // data/urochisha_demo.json
const CACHE_IMAGES  = CACHE_NAME + '-images';              // screenshots/*.jpg

// Базовый путь развёртывания (для GitHub Pages: '/kabinet/').
// self.location — URL самого service-worker.js; относительные пути
// резолвятся от него, поэтому всё работает и в корне, и в подкаталоге.
const BASE_PATH  = new URL('./', self.location).pathname;              // '/kabinet/' | '/'
const DATA_PATH  = new URL('./data/', self.location).pathname;         // '/kabinet/data/'
const SHOTS_PATH = new URL('./screenshots/', self.location).pathname;  // '/kabinet/screenshots/'
const INDEX_URL  = new URL('./index.html', self.location).href;         // оффлайн-заглушка для навигации

// Ядро приложения — кэшируем при установке.
// Скриншоты (1912 шт., ~130 МБ) НЕ прекэшируем: они попадают в кэш
// лениво, при первом открытии карточки (cache-first).
const PRECACHE_URLS = [
  './',
  './index.html',
  './encyclopedia.html',
  './manifest.json',
  './favicon.svg?v=168',
  './assets/logo.svg?v=168',
  './icon-192.png',
  './icon-512.png',
  './icon-maskable-512.png',
  './icons/crosshair.svg',
  './icons/pustosh.svg',
  './icons/layers/urochishche.svg',
  './icons/layers/church.svg',
  './icons/layers/yarmarka.svg',
  './icons/layers/pustosh.svg',
  './icons/layers/akr.svg',
  './icons/layers/my-point.svg',
  './icons/layers/all.svg',
  './icons/ui/map.svg',
  './icons/ui/list.svg',
  './icons/ui/region.svg',
  './icons/ui/district.svg',
  './icons/ui/search.svg',
  './icons/ui/encyclopedia.svg',
  './icons/ui/statuses.svg',
  './icons/ui/user.svg',
  './icons/ui/help.svg',
  './data/yarmarki.json',
  './data/archaeology_sites.json',
  './data/urochisha_demo.json',
  './data/urochisha_demo_kaluga.json',
  './data/urochisha_demo_moscow.json',
  './data/urochisha_demo_smolensk.json',
  './data/urochisha_demo_ryazan.json'
];

// ---------- Установка ----------
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_STATIC).then((cache) => {
      return Promise.all(
        PRECACHE_URLS.map((url) =>
          cache.add(new Request(url, { cache: 'reload' })).catch((err) => {
            console.warn('[SW] Не удалось закэшировать:', url, err);
          })
        )
      );
    }).then(() => self.skipWaiting())
  );
});

// ---------- Активация: чистим старые кэши ----------
self.addEventListener('activate', (event) => {
  const keep = [CACHE_STATIC, CACHE_DATA, CACHE_IMAGES];
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.map((key) => (keep.includes(key) ? null : caches.delete(key)))
      )
    ).then(() => self.clients.claim())
  );
});

// ---------- Стратегии ----------

// Прозрачная плитка 1×1: подставляется вместо отсутствующих тайлов,
// чтобы в консоли не было 404 и на карте не было «битых» квадратов.
const TRANSPARENT_TILE_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function transparentTileResponse() {
  const bytes = Uint8Array.from(atob(TRANSPARENT_TILE_B64), (c) => c.charCodeAt(0));
  return new Response(bytes, {
    status: 200,
    headers: { 'Content-Type': 'image/png', 'Cache-Control': 'no-store' }
  });
}

async function networkTileWithFallback(request) {
  try {
    const response = await fetch(request);
    if (response && response.ok) return response;
    return transparentTileResponse();
  } catch (err) {
    return transparentTileResponse();
  }
}

// cache-first: скриншоты и прочие свои ресурсы. После первого запроса — навсегда.
async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  try {
    const response = await fetch(request);
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  } catch (err) {
    return cached || Response.error();
  }
}

// stale-while-revalidate: HTML/JSON/CSS/JS. Отдаём из кэша сразу,
// в фоне обновляем. Оффлайн — работает то, что уже закэшировано.
async function staleWhileRevalidate(request, cacheName, fallbackUrl) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  const network = fetch(request).then((response) => {
    if (response && response.ok) cache.put(request, response.clone());
    return response;
  }).catch(() => null);
  if (cached) return cached;
  const fresh = await network;
  if (fresh) return fresh;
  // Оффлайн и страницы нет в кэше — отдаём оболочку приложения,
  // чтобы PWA не показывала системную ошибку браузера.
  if (fallbackUrl) {
    const fallback = await cache.match(fallbackUrl);
    if (fallback) return fallback;
  }
  return Response.error();
}

// network-first: внешние CDN (Leaflet, шрифты). Онлайн — свежий ответ,
// оффлайн — из кэша. Кэшируем и opaque-ответы (no-cors: CDN/шрифты).
async function networkFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  try {
    const response = await fetch(request);
    if (response && (response.ok || response.type === 'opaque')) {
      cache.put(request, response.clone());
    }
    return response;
  } catch (err) {
    const cached = await cache.match(request);
    if (cached) return cached;
    return Response.error();
  }
}

// ---------- Внешние домены, которые SW НЕ перехватывает ----------
// Тайлы карт — Network Only: они огромные и меняются, кэшировать нельзя.
const TILE_BYPASS = [
  'yandex',
  'esri',
  'arcgisonline',
  'openstreetmap',
  'tile.openstreetmap.org'
];

// ---------- Перехват запросов ----------
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);

  // 0) API чата с ИИ — всегда Network Only (без кэша).
  if (url.pathname.startsWith(BASE_PATH + 'api/')) return;

  // 0.1) Тайлы карт — Network Only. Онлайн не перехватываем (максимум
  // скорости), оффлайн подставляем прозрачную плитку вместо сетевых ошибок.
  if (TILE_BYPASS.some((domain) => url.hostname.includes(domain))) {
    if (!self.navigator.onLine) {
      event.respondWith(networkTileWithFallback(request));
    }
    return;
  }

  // 0.1) Локальные тайлы старинных карт (десятки тысяч файлов) —
  // Network Only (без кэширования), но с прозрачной заглушкой вместо 404.
  // Иначе cache-first раздувает Cache Storage на сотни мегабайт,
  // а дыры в наборе тайлов засоряют консоль ошибками.
  if (
    url.origin === self.location.origin &&
    /(?:^|\/)(?:tiles_|moscow_shubert|analysis_moscow_rkka\/tiles)/.test(url.pathname)
  ) {
    event.respondWith(networkTileWithFallback(request));
    return;
  }

  // 1) Тяжёлый geojson границ ЦФО (~21 МБ) — НЕ кэшируем. Оффлайн
  // отдаём пустую коллекцию, чтобы не было сетевой ошибки в консоли.
  if (url.pathname.endsWith('cfo_boundaries.geojson')) {
    if (!self.navigator.onLine) {
      event.respondWith(new Response(
        '{"type":"FeatureCollection","features":[]}',
        { status: 200, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
      ));
    }
    return;
  }

  // 2) Данные урочищ (JSON) — stale-while-revalidate (оффлайн из кэша).
  if (url.origin === self.location.origin && url.pathname.startsWith(DATA_PATH)) {
    event.respondWith(staleWhileRevalidate(request, CACHE_DATA));
    return;
  }

  // 3) Скриншоты РККА — Cache First (после первого запроса хранится навсегда).
  if (url.origin === self.location.origin && url.pathname.startsWith(SHOTS_PATH)) {
    event.respondWith(cacheFirst(request, CACHE_IMAGES));
    return;
  }

  // 4) HTML (навигация), CSS, JS своего origin — stale-while-revalidate.
  if (
    url.origin === self.location.origin &&
    (request.mode === 'navigate' ||
     url.pathname === BASE_PATH ||
     url.pathname.endsWith('.html') ||
     url.pathname.endsWith('.css') ||
     url.pathname.endsWith('.js') ||
     url.pathname.endsWith('.json'))
  ) {
    const isNavigation = request.mode === 'navigate' ||
      url.pathname === BASE_PATH || url.pathname.endsWith('.html');
    event.respondWith(staleWhileRevalidate(request, CACHE_STATIC, isNavigation ? INDEX_URL : null));
    return;
  }

  // 5) Внешние CDN (Leaflet, шрифты) — Network First с фолбэком на кэш.
  if (
    url.hostname.includes('cdn.jsdelivr.net') ||
    url.hostname.includes('fonts.googleapis.com') ||
    url.hostname.includes('fonts.gstatic.com')
  ) {
    event.respondWith(networkFirst(request, CACHE_STATIC));
    return;
  }

  // 6) Прочие запросы своего origin (иконки и т.п.) — cache-first.
  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request, CACHE_STATIC));
    return;
  }
});

// Сообщение от страницы — принудительное обновление.
self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});
