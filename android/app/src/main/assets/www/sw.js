const CACHE_NAME = 'spendtrack-v1.2.0-updated-r6';
const ASSETS = [
  './',
  './index.html',
  './styles.css',
  './statement-parser.js',
  './app.js',
  './icon.svg',
  './manifest.webmanifest',
  './assets/NotoSans-Regular.ttf',
  './assets/hero-editorial.jpg',
  './assets/feature-analytics.jpg',
  './assets/feature-goals.jpg',
  './assets/feature-advisor.jpg',
  './assets/empty-ledger.jpg',
  './assets/feature-scanner.jpg',
  './assets/report-savings.jpg',
  './assets/report-verified.jpg',
  './assets/theme-pixel-hero.jpg',
  './assets/theme-pixel-banner.jpg',
  './assets/theme-cyberpunk-hero.jpg',
  './assets/theme-cyberpunk-banner.jpg'
];

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(ASSETS).catch(() => cache.addAll(['./', './index.html', './styles.css', './statement-parser.js', './app.js'])))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request).then(cached => cached || fetch(event.request).catch(() => caches.match('./index.html')))
  );
});
