// Keeps the last working page on the panel. Without this, a reload or power-on while the
// server or Wi-Fi is down leaves the TV on a browser error page until someone restarts it.
const CACHE = 'signage-v1';
const PAGE = /^\/$|^\/display\/[^/]+$/;
const ASSET = /^\/(assets|vendor)\/|^\/live\.js$/;

self.addEventListener('install', event => {
    self.skipWaiting();
    event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(['/', '/live.js', '/vendor/fonts.css', '/vendor/fonts/LINESeedSansTH_Rg.ttf', '/vendor/fonts/LINESeedSansTH_Bd.ttf'])));
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

async function networkFirst(request) {
    const cache = await caches.open(CACHE);
    const network = fetch(request).then(response => {
        if (!response.ok) throw new Error('HTTP ' + response.status);
        const copy = response.clone();
        cache.put(request, copy).catch(() => {});
        return response;
    });
    // A server that accepts the connection but never answers counts as down.
    const timeout = new Promise((resolve, reject) => setTimeout(reject, 15000, new Error('timeout')));
    try { return await Promise.race([network, timeout]); } catch (error) {
        network.catch(() => {});
        return (await cache.match(request)) || network;
    }
}
// Data requests are left alone, so the page can tell that the connection is gone.
self.addEventListener('fetch', event => {
    const url = new URL(event.request.url);
    if (event.request.method !== 'GET' || url.origin !== self.location.origin) return;
    if (event.request.mode === 'navigate' ? PAGE.test(url.pathname) : ASSET.test(url.pathname)) event.respondWith(networkFirst(event.request));
});
