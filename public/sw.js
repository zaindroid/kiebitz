// Service worker: keeps the app shell, so the installer view opens with the network off.
// Pages, scripts and styles are fetched from the network when it is there (and the copy is refreshed);
// without it the kept copy is served. Requests to the API are never answered from here.
const CACHE = "kiebitz-shell-6";
const SHELL = ["/visit.html", "/visit.css", "/styles.css", "/visit.js", "/dom.js", "/icons.js", "/open.js", "/audio.js", "/providers.js", "/queue.js", "/where.js", "/map.js", "/pose.js", "/locate.js", "/twin.js", "/plan.css", "/lib/checklist.mjs"];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (event) => {
  event.waitUntil(caches.keys().then((names) => Promise.all(names.filter((n) => n !== CACHE).map((n) => caches.delete(n)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (event.request.method !== "GET" || url.origin !== self.location.origin || url.pathname.startsWith("/api/") || !SHELL.includes(url.pathname)) return;
  event.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const fresh = await fetch(event.request);
      if (fresh.ok) cache.put(url.pathname, fresh.clone());
      return fresh;
    } catch {
      return (await cache.match(url.pathname)) || new Response("Offline, and this page has not been kept yet.", { status: 503, headers: { "content-type": "text/plain; charset=utf-8" } });
    }
  })());
});
