// Picky service worker: makes the site installable. Always goes to the network first so
// updates show up right away; only falls back to a saved copy of the page when the phone is offline.
const CACHE = "tr-shell-v2";
self.addEventListener("install", e => { e.waitUntil(caches.open(CACHE).then(c => c.addAll(["/", "/cities.json"])).catch(() => {})); self.skipWaiting(); });
self.addEventListener("activate", e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener("fetch", e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== "GET" || u.origin !== location.origin || u.pathname.startsWith("/api/")) return;
  // Page, city list and city place files: network first, keep a copy for when the phone is offline
  const data = u.pathname === "/cities.json" || u.pathname.startsWith("/places/");
  if (r.mode === "navigate" || data) {
    e.respondWith(fetch(r).then(res => { if (res.ok && (data || (r.mode === "navigate" && u.pathname === "/"))) { const cp = res.clone(); caches.open(CACHE).then(c => c.put(data ? u.pathname : "/", cp)); } return res; })
      .catch(() => caches.match(data ? u.pathname : "/")));
  }
});
