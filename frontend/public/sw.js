/* Safe, minimal Service Worker for Finding (student PWA).
 * Zero caching of authenticated, API, admin, WebSocket, or mutating requests.
 */

const CACHE_NAME = "finding-static-v1";
const PRECACHE_URLS = [
  "/manifest.json",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-512-maskable.png",
  "/icons/apple-touch-icon.png",
];

const OFFLINE_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0, viewport-fit=cover" />
    <meta name="theme-color" content="#635744" />
    <title>Finding — Offline</title>
    <style>
      body {
        margin: 0;
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 24px;
        box-sizing: border-box;
        font-family: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
        background: #fcf9f2;
        color: #3d3529;
        text-align: center;
      }
      .card {
        max-width: 340px;
        width: 100%;
        background: #ffffff;
        border: 1px solid #e6ddd0;
        border-radius: 24px;
        padding: 28px 24px;
        box-shadow: 0 12px 30px -16px rgba(61, 53, 41, 0.18);
      }
      h1 { margin: 0 0 8px; font-size: 22px; color: #524634; }
      p { margin: 0 0 20px; font-size: 14px; line-height: 1.5; color: #6e6354; }
      button {
        border: 0;
        border-radius: 999px;
        padding: 12px 24px;
        background: #635744;
        color: #ffffff;
        font-size: 14px;
        font-weight: 600;
        cursor: pointer;
      }
    </style>
  </head>
  <body>
    <main class="card">
      <h1>You're offline</h1>
      <p>Check your internet connection and try again to load Finding.</p>
      <button type="button" onclick="location.reload()">Try again</button>
    </main>
  </body>
</html>`;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key)))
      )
      .then(() => self.clients.claim())
  );
});

function isAllowlistedStaticAsset(pathname) {
  return pathname === "/manifest.json" || pathname.startsWith("/icons/");
}

function shouldNeverIntercept(request, url) {
  if (request.method !== "GET") return true;
  if (url.origin !== self.location.origin) return true;
  if (url.protocol !== "http:" && url.protocol !== "https:") return true;
  if (request.headers.has("Authorization")) return true;
  if (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/admin") ||
    url.pathname.startsWith("/hubs/")
  ) {
    return true;
  }
  return false;
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  if (shouldNeverIntercept(request, url)) {
    return;
  }

  // Network-first for HTML navigations so users always get the latest deployed bundle
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request).catch(
        () =>
          new Response(OFFLINE_HTML, {
            status: 503,
            headers: { "Content-Type": "text/html; charset=utf-8" },
          })
      )
    );
    return;
  }

  // Cache only static public icons & manifest
  if (isAllowlistedStaticAsset(url.pathname)) {
    event.respondWith(
      caches.match(request).then(
        (cached) =>
          cached ||
          fetch(request).then((response) => {
            if (response && response.ok && response.type === "basic") {
              const copy = response.clone();
              caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
            }
            return response;
          })
      )
    );
  }
});
