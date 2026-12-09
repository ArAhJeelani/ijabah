/* The Vite build supplies CACHE_NAME and PRECACHE before this script. */
const cachePrefix = "ijabah-static-";
const legacyCachePrefix = "ijtaba-static-";
const staticPaths = new Set(PRECACHE);
const appRoute = /^\/(?:discover(?:\/prophetic|\/when-to-make-dua|\/ummah|\/uplifters|\/azkar|\/topics\/[a-z-]+|\/profiles(?:\/[^/]+)?)?|login|signup|forgot-password|auth\/callback|account(?:\/password)?|my-duas|journey|today|calendar(?:\/routines(?:\/[\w-]+)?)?|tahajjud|about|routines(?:\/[\w-]+)?)?\/?$/;

self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    try {
      await cache.addAll(PRECACHE.map((url) => new Request(url, { cache: "reload" })));
      // A host may rewrite missing scripts to its HTML fallback during an upload.
      for (const path of PRECACHE.filter((url) => /\.(js|css)$/.test(url))) {
        const response = await cache.match(path);
        const type = response?.headers.get("Content-Type") ?? "";
        if (!type.includes(path.endsWith(".js") ? "javascript" : "text/css")) {
          throw new Error(`Invalid content type for ${path}: ${type}`);
        }
      }
    } catch (error) {
      await caches.delete(CACHE_NAME);
      throw error;
    }
  })());
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter((name) => name !== CACHE_NAME &&
      (name.startsWith(cachePrefix) || name.startsWith(legacyCachePrefix)))
      .map((name) => caches.delete(name)));
    await self.clients.claim();
  })());
});

async function navigate(request, pathname) {
  const cache = await caches.open(CACHE_NAME);
  if (appRoute.test(pathname)) {
    // Keep the shell and its route chunks from the same release while tabs are open.
    const shell = await cache.match("/index.html");
    if (shell) return shell;
  }
  try {
    return await fetch(request);
  } catch {
    return (await cache.match("/offline.html")) || new Response("This page is unavailable offline.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

// ---------------------------------------------------------------------------------------
// Push reminders. The service worker runs even when no Ijabah tab is open, which is what
// lets a reminder appear while the site is closed. The message was encrypted for this
// browser by the push-dispatch Edge Function; the browser has already decrypted it here.

const reminderFallback = { title: "Ijabah", body: "A moment set aside for your du’a." };

function sameOriginPath(value) {
  // Only open pages of this app, never a link supplied from outside it.
  if (typeof value !== "string" || !value.startsWith("/") || value.startsWith("//")) return "/calendar";
  try {
    const url = new URL(value, self.location.origin);
    return url.origin === self.location.origin ? url.pathname + url.search : "/calendar";
  } catch {
    return "/calendar";
  }
}

function text(value, fallback, max) {
  return typeof value === "string" && value.trim() ? value.slice(0, max) : fallback;
}

self.addEventListener("push", (event) => {
  let data = {};
  try {
    data = event.data ? event.data.json() : {};
  } catch {
    data = {};
  }
  // Browsers require every push to show a notification, so a malformed message still
  // shows the generic reminder instead of being dropped.
  const options = {
    body: text(data.body, reminderFallback.body, 240),
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    data: { url: sameOriginPath(data.url) },
  };
  if (typeof data.tag === "string" && data.tag) options.tag = data.tag.slice(0, 64); // same tag replaces, never stacks
  event.waitUntil(self.registration.showNotification(text(data.title, reminderFallback.title, 80), options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const target = new URL(sameOriginPath(event.notification.data?.url), self.location.origin).href;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if (new URL(client.url).origin !== self.location.origin) continue;
      // Reuse an open Ijabah tab instead of opening another one.
      const focused = await client.focus();
      if ("navigate" in focused) await focused.navigate(target).catch(() => undefined);
      return;
    }
    await self.clients.openWindow(target);
  })());
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== "GET" || url.origin !== self.location.origin ||
      url.pathname === "/api" || url.pathname.startsWith("/api/")) return;

  if (request.mode === "navigate") {
    event.respondWith(navigate(request, url.pathname));
  } else if (!url.search && staticPaths.has(url.pathname)) {
    // ignoreVary: hosts often send "Vary: Origin", and the main bundle is requested with an
    // Origin header (it is a crossorigin module script) while the precached copy was not. Without
    // this the lookup misses and the app shows a blank page offline. The files are content-hashed,
    // so the cached copy is always the right one.
    event.respondWith(caches.open(CACHE_NAME).then(async (cache) =>
      (await cache.match(request, { ignoreVary: true })) || fetch(request)));
  }
});
