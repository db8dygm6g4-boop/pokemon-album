'use strict';
// Laat de app ook zonder internet openen.
// Eigen bestanden: eerst het net (zo komt een nieuwe versie direct door), anders de bewaarde kopie.
// Kaartplaatjes: eerst de bewaarde kopie, want die veranderen niet.
const APP = 'app-7', MEDIA = 'media-1';
const FILES = ['./', 'index.html', 'match.js', 'cards.bin', 'manifest.webmanifest',
  ...['style.css', 'effects.css', 'data.js', 'sync.js', 'scan.js', 'value.js', 'effects.js', 'app.js', 'icon.png'].map(name => name + '?v=7')]; // zelfde nummer als in index.html
const MEDIA_HOSTS = ['assets.tcgdex.net'];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(APP).then(cache => cache.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) if (name !== APP && name !== MEDIA) await caches.delete(name);
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const { request } = event, url = new URL(request.url);
  if (request.method !== 'GET') return;
  if (url.origin === location.origin && url.pathname.includes('/api/')) return; // inloggen en synchroniseren gaan nooit via de bewaarde kopie
  if (url.origin === location.origin) event.respondWith(networkFirst(request));
  else if (MEDIA_HOSTS.includes(url.hostname)) event.respondWith(cacheFirst(request));
});
async function save(name, request, response) {
  try { await (await caches.open(name)).put(request, response); } catch { /* opslag vol: de app werkt gewoon door */ }
}
async function networkFirst(request) {
  try {
    const response = await fetch(request, { cache: 'no-cache' });
    if (response.ok) await save(APP, request, response.clone());
    return response;
  } catch (error) {
    const saved = await caches.match(request, { ignoreSearch: true });
    if (saved) return saved;
    throw error;
  }
}
async function cacheFirst(request) {
  const saved = await caches.match(request);
  if (saved) return saved;
  const response = await fetch(request);
  if (response.ok && response.type === 'cors') await save(MEDIA, request, response.clone());
  return response;
}
