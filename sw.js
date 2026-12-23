// Lightweight network-first service worker for Android PWA installability & offline shell resilience
const CACHE_NAME = "endgroove-shell-v4";
const SHELL_ASSETS = [
  "/", "/index.html", "/manifest.json", "/icon-192.png", "/icon-512.png",
  "/side-a/eg.svg", "/side-a/SpaceGrotesk_400Regular.ttf",
  "/side-a/SpaceGrotesk_700Bold.ttf", "/side-a/DMMono_400Regular.ttf",
  "/side-a/base.css", "/side-a/lookup.css", "/side-a/record.css", "/side-a/shelf.css", "/side-a/more.css",
  "/side-a/navigation.css", "/side-a/navigation.js",
  "/side-a/discovery.css", "/side-a/discovery.js",
  "/side-a/social.css", "/side-a/social.js",
  "/side-a/liner-extras.js",
  "/side-a/history.js",
  "/side-a/notebook.js",
  "/side-a/research.js",
  "/side-a/cuts.js",
  "/side-a/editions.js",
  "/side-a/copies.js",
  "/side-a/store.js",
  "/side-a/safety.js",
  "/side-a/listen.js",
  "/side-a/refine.js",
  "/side-a/cuts.css",
  "/side-a/editions.css",
  "/side-a/copies.css",
  "/side-a/store.css",
  "/side-a/safety.css",
  "/side-a/listen.css",
  "/side-a/refine.css",
  "/side-a/album.css", "/side-a/album.js"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (!req || req.method !== "GET") return;
  const url = new URL(req.url);
  // Never intercept API calls or OAuth endpoints
  if (url.pathname.startsWith("/.netlify/") || url.origin !== self.location.origin) return;

  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.ok && !url.search && (url.pathname === "/" || url.pathname === "/index.html" || SHELL_ASSETS.includes(url.pathname))) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone)).catch(() => {});
        }
        return res;
      })
      .catch(() => caches.match(req, {ignoreSearch:req.mode === "navigate"}))
  );
});
