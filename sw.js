/* Maya service worker: app-shell precache + runtime caching so the app opens offline.
   Third-party calls (Gemini, local Ollama) are never intercepted. */
const VERSION = 'maya-v2';
const SHELL = `${VERSION}-shell`;
const RUNTIME = `${VERSION}-runtime`;
const CORE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './favicon.svg',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      await Promise.all(CORE.map((u) => cache.add(new Request(u, { cache: 'reload' })).catch(() => {})));
      // Discover the hashed JS/CSS bundles (and fonts they reference) from index.html.
      try {
        const html = await (await fetch('./index.html', { cache: 'reload' })).text();
        const assets = new Set();
        for (const m of html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)) {
          assets.add(new URL(m[1], self.registration.scope).href);
        }
        const extra = new Set();
        for (const url of assets) {
          if (!url.endsWith('.css')) continue;
          const css = await (await fetch(url)).text();
          for (const f of css.matchAll(/url\(\s*["']?([^)"']+?\.woff2)["']?\s*\)/g)) {
            extra.add(new URL(f[1], url).href);
          }
        }
        await Promise.all([...assets, ...extra].map((u) => cache.add(u).catch(() => {})));
      } catch (err) {
        /* offline during install: runtime caching will fill the gaps */
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener('message', (event) => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Page loads: try the network first so new deploys show up, fall back to the cached shell.
  if (req.mode === 'navigate') {
    event.respondWith(
      (async () => {
        try {
          const fresh = await fetch(req);
          const cache = await caches.open(SHELL);
          cache.put('./index.html', fresh.clone()).catch(() => {});
          return fresh;
        } catch (err) {
          const cached = (await caches.match('./index.html')) || (await caches.match('./'));
          return cached || new Response('Offline', { status: 503, statusText: 'Offline' });
        }
      })()
    );
    return;
  }

  // Static files: serve from cache, refresh in the background.
  event.respondWith(
    (async () => {
      const cached = await caches.match(req);
      const refresh = fetch(req)
        .then(async (res) => {
          if (res && res.ok) {
            const cache = await caches.open(RUNTIME);
            cache.put(req, res.clone()).catch(() => {});
          }
          return res;
        })
        .catch(() => null);
      if (cached) {
        refresh.catch(() => {});
        return cached;
      }
      const res = await refresh;
      return res || new Response('', { status: 504, statusText: 'Offline' });
    })()
  );
});
