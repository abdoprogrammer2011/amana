/* Amana service worker: offline app shell + offline queue flush (Background Sync where supported). */
const VERSION = "amana-v2";
const SHELL = ["/", "/login", "/observer", "/calibration", "/manifest.webmanifest", "/icons/icon.svg", "/vendor/opencv.js"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.allSettled(SHELL.map((u) => c.add(u)))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin) return;
  if (url.pathname.startsWith("/api/")) {
    // Context is network-first with cache fallback; everything else under /api goes straight to the network.
    if (url.pathname === "/api/observer/context" || url.pathname === "/api/auth/me") {
      e.respondWith(fetch(req).then((r) => { if (r.ok) { const c = r.clone(); caches.open(VERSION).then((x) => x.put(req, c)); } return r; }).catch(() => caches.match(req)));
    }
    return;
  }
  const isStatic = url.pathname.startsWith("/_next/static/") || url.pathname.startsWith("/vendor/") || url.pathname.startsWith("/icons/") || url.pathname.startsWith("/samples/");
  if (isStatic) {
    e.respondWith(caches.match(req).then((hit) => hit || fetch(req).then((r) => { if (r.ok) { const c = r.clone(); caches.open(VERSION).then((x) => x.put(req, c)); } return r; })));
    return;
  }
  // Pages: network first, fall back to the last copy, then to the cached shell.
  e.respondWith(fetch(req).then((r) => { if (r.ok) { const c = r.clone(); caches.open(VERSION).then((x) => x.put(req, c)); } return r; })
    .catch(() => caches.match(req).then((hit) => hit || caches.match("/observer") || caches.match("/"))));
});

// ---- offline queue flush (reads the same IndexedDB the page writes with Dexie) ----
function idb() { return new Promise((res, rej) => { const r = indexedDB.open("amana"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); }
const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
function serialOf(p) { const a = String(p || "").split("."); return a.length === 3 ? a[1] : "?"; }

async function flush() {
  const db = await idb();
  const items = (await reqP(db.transaction("queue").objectStore("queue").getAll())).sort((a, b) => a.createdAt - b.createdAt);
  for (const it of items) {
    let res;
    try {
      if (it.kind === "bind") {
        res = await fetch("/api/observer/bind", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ clientId: it.clientId, payload: it.payload, studentCode: it.studentCode, studentName: it.studentName, scannedAt: it.scannedAt }) });
      } else {
        const fd = new FormData();
        fd.set("data", JSON.stringify({ clientId: it.clientId, payload: it.payload, fingerprint: it.fingerprint }));
        if (it.image) fd.set("image", it.image, "sheet.jpg");
        res = await fetch("/api/observer/submit", { method: "POST", credentials: "same-origin", body: fd });
      }
    } catch (e) { throw e; } // network down: let Background Sync retry
    if (res.status === 401 || res.status >= 500) throw new Error("retry");
    const body = await res.json().catch(() => ({}));
    const tx = db.transaction(["queue", "outcomes", "bindings"], "readwrite");
    tx.objectStore("outcomes").put({ clientId: it.clientId, kind: it.kind, serial: serialOf(it.payload), ok: !!body.ok, code: String(body.code || body.error || res.status), at: Date.now(), flag: body.flag });
    tx.objectStore("queue").delete(it.clientId);
    if (it.kind === "submit" && body.ok) {
      const b = await reqP(tx.objectStore("bindings").get(serialOf(it.payload)));
      if (b) tx.objectStore("bindings").put({ ...b, submitted: true });
    }
    await new Promise((res2) => { tx.oncomplete = res2; });
  }
  const cs = await self.clients.matchAll();
  cs.forEach((c) => c.postMessage({ type: "queue-flushed" }));
}
self.addEventListener("sync", (e) => { if (e.tag === "amana-flush") e.waitUntil(flush()); });
