/*
 * Service worker van Overtake: maakt de game installeerbaar (Chrome: "App installeren") en laat hem
 * starten zonder netwerk zolang alles al een keer geladen is.
 *  - /assets/* (JS/CSS met een hash in de naam): uit de cache, nooit opnieuw nodig;
 *  - al het andere (pagina, modellen, lucht): eerst het netwerk (altijd de nieuwste versie, en
 *    .gltf + .bin van dezelfde export), de cache alleen als het netwerk er niet is.
 *  - de iconen van Flaticon: uit de cache.
 * Andere sites (lobbyserver) en WebSockets gaan er niet doorheen.
 */
const CACHE = 'overtake-v1';
const ICONS = 'https://cdn-uicons.flaticon.com';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => {
  e.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== 'GET') return;
  // Iconen (vaste versie in de URL): één keer ophalen, daarna ook zonder netwerk.
  if (url.origin === ICONS) return e.respondWith(cacheFirst(req));
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/assets/')) e.respondWith(cacheFirst(req));
  else e.respondWith(networkFirst(req, req.mode === 'navigate'));
});

async function cacheFirst(req) {
  const cache = await caches.open(CACHE);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok) cache.put(req, res.clone());
  return res;
}

async function networkFirst(req, page) {
  const cache = await caches.open(CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && res.status === 200) cache.put(page ? '/' : req, res.clone());
    return res;
  } catch (err) {
    const hit = await cache.match(page ? '/' : req);
    if (hit) return hit;
    throw err;
  }
}
