// Guitar Home Mobile Companion PWA Service Worker
// Scoped to safe offline review & planning caching (never intercepts audio recording or writes).

const CACHE_NAME = "guitar-home-pwa-v1";
const STATIC_ASSETS = [
  "/manifest.webmanifest",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-maskable-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(STATIC_ASSETS))
      .then(() => self.skipWaiting())
      .catch(() => undefined),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Never cache streaming media or worklets via SW
  if (
    url.pathname.startsWith("/api/videos") ||
    url.pathname.startsWith("/api/songs") ||
    url.pathname.startsWith("/worklets/")
  ) {
    return;
  }

  // Network-first with offline cache fallback for companion views & read-only review APIs
  const isCompanionCacheable =
    url.pathname === "/mobile" ||
    url.pathname === "/manifest.webmanifest" ||
    url.pathname.startsWith("/icons/") ||
    url.pathname === "/api/today" ||
    url.pathname === "/api/progress" ||
    url.pathname === "/api/lessons" ||
    url.pathname === "/api/phrases";

  if (!isCompanionCacheable) return;

  event.respondWith(
    fetch(request)
      .then((response) => {
        if (response && response.ok && response.status === 200) {
          const clone = response.clone();
          caches
            .open(CACHE_NAME)
            .then((cache) => cache.put(request, clone))
            .catch(() => undefined);
        }
        return response;
      })
      .catch(() => caches.match(request)),
  );
});
