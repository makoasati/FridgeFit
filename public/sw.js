/* FridgeFit service worker: makes the app installable and lets the app shell open with a weak connection.
   Network first, always: a new deploy shows up immediately. The cache is only a fallback when offline.
   Never touches /api or /auth (accounts, AI and saved data always go to the server). */
const CACHE = "fridgefit-shell-v12";
const SHELL = ["/", "/index.html", "/styles.css", "/app.js", "/scan.js", "/mail-sources.js", "/shopping.js", "/my-recipes.js", "/help.js", "/account.js", "/simulated_responses.js",
  "/lib/ingredients.js", "/lib/food.js", "/lib/recalibrate.js", "/lib/units.js", "/lib/shelf-life.js", "/manifest.webmanifest", "/icons/icon-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || /^\/(api|auth|log)/.test(url.pathname)) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.ok && SHELL.includes(url.pathname)) caches.open(CACHE).then((c) => c.put(e.request, res.clone()));
        return res;
      })
      .catch(() => caches.match(e.request).then((hit) => hit || caches.match("/index.html")))
  );
});
