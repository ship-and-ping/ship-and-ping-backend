function issueUrl(value) {
  try {
    const url = new URL(value, self.location.origin);
    const id = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
    if (url.origin === self.location.origin &&
        new RegExp("^/apps/" + id + "/issues/" + id + "$", "i").test(url.pathname)) {
      return url.origin + url.pathname;
    }
  } catch { /* A notification without an issue has no click destination. */ }
  return null;
}

// Offline launch (V2-T8). Only page navigations go through this worker, network first.
// The saved offline page is used only when the network request itself fails; a 404 or 500 from the
// server is passed through unchanged. Nothing else is cached: no API responses, sign-in data, user
// data, index.html or app JS. The cache name carries a hash of the offline files (sw.test.ts checks
// it) so a changed page gets a new cache and the old one is deleted on activate.
const offlineCache = "ship-ping-offline-fbfce6d4fb";
const offlinePage = "/offline.html";
const offlineFiles = [offlinePage, "/offline.css", "/offline.js", "/offline-sheep.svg"];

async function saveOfflineFiles() {
  const cache = await caches.open(offlineCache);
  await Promise.all(offlineFiles.map(async path => {
    const response = await fetch(path, { cache: "reload" });
    if (!response.ok) throw Error("offline file " + response.status);
    // A followed redirect (Pages drops ".html") cannot answer a navigation, so store a plain copy.
    const plain = response.redirected
      ? new Response(await response.blob(), { status: response.status, statusText: response.statusText, headers: response.headers })
      : response;
    await cache.put(path, plain);
  }));
}

self.addEventListener("install", event => {
  // Requests other than navigations and the offline files skip the worker where the browser
  // supports static routing, so online pages load exactly as without a fetch handler.
  // Without support (or if the rules are refused) every request reaches the fetch handler, which ignores them.
  try {
    if (event.addRoutes && typeof URLPattern === "function") {
      event.addRoutes([
        { condition: { requestMode: "navigate" }, source: "fetch-event" },
        { condition: { urlPattern: new URLPattern({ pathname: "/offline*" }) }, source: "fetch-event" },
        { condition: { not: { requestMode: "navigate" } }, source: "network" },
      ]).catch(() => {});
    }
  } catch { /* Same fallback as above. */ }
  // A failed save must not block install or push.
  event.waitUntil(Promise.all([self.skipWaiting(), saveOfflineFiles().catch(() => {})]));
});
self.addEventListener("activate", event => event.waitUntil((async () => {
  await caches.delete("ship-ping-push-device");
  const names = await caches.keys().catch(() => []);
  await Promise.all(names.filter(name => name.startsWith("ship-ping-offline-") && name !== offlineCache)
    .map(name => caches.delete(name)));
  // The navigation request starts while the worker boots, so online navigations are not delayed.
  await self.registration.navigationPreload?.enable().catch(() => {});
  await self.clients.claim();
})()));

async function navigate(event) {
  try {
    const preloaded = await event.preloadResponse;
    if (preloaded) return preloaded;
    return await fetch(event.request);
  } catch (failure) {
    const saved = await caches.match(offlinePage, { cacheName: offlineCache }).catch(() => undefined);
    if (saved) return saved;
    throw failure;
  }
}

async function offlineFile(request, path) {
  const saved = await caches.match(path, { cacheName: offlineCache }).catch(() => undefined);
  return saved ?? fetch(request);
}

self.addEventListener("fetch", event => {
  const request = event.request;
  if (request.method !== "GET") return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.mode === "navigate") event.respondWith(navigate(event));
  else if (offlineFiles.includes(url.pathname) && url.pathname !== offlinePage) event.respondWith(offlineFile(request, url.pathname));
});

// Serialize notifications and account transitions, including browser unsubscribe.
// A delayed locked push must never unsubscribe a newly registered device.
let privacyQueue = Promise.resolve();
function inPushOrder(action) {
  const result = privacyQueue.then(action);
  privacyQueue = result.catch(() => {});
  return result;
}

async function deviceLock(operation) {
  const db = await new Promise((resolve, reject) => {
    const open = indexedDB.open("ship-ping-push-privacy", 1);
    open.onupgradeneeded = () => open.result.createObjectStore("device");
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction("device", operation === "read" ? "readonly" : "readwrite");
      const store = tx.objectStore("device");
      let request;
      if (operation === "lock") store.put(true, "locked");
      else if (operation === "unlock") store.delete("locked");
      else request = store.get("locked");
      tx.oncomplete = () => resolve(request?.result === true);
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}

async function unsubscribeDevice() {
  const sub = await self.registration.pushManager?.getSubscription();
  if (sub && !await sub.unsubscribe()) throw Error("unsubscribe failed");
}

self.addEventListener("message", event => {
  const command = event.data;
  const reply = event.ports[0];
  if (!reply || (command !== "lock-push" && command !== "recover-push")) return;
  event.waitUntil(inPushOrder(async () => {
    if (command === "lock-push") {
      await deviceLock("lock");
      // Close any notification that was displayed just before the lock.
      const notices = await self.registration.getNotifications();
      notices.forEach(notice => notice.close());
    } else if (await deviceLock("read")) {
      await unsubscribeDevice();
      await deviceLock("unlock");
    }
  }).then(() => reply.postMessage(true), () => reply.postMessage(false)));
});

self.addEventListener("push", event => event.waitUntil(inPushOrder(async () => {
  let locked;
  try { locked = await deviceLock("read"); } catch { /* Hide details if storage is unavailable. */ }
  if (locked !== false) {
    await Promise.all([
      self.registration.showNotification("쉽앤핑 알림이 있어요 — 로그인해서 확인하세요", {icon: "/icon-mascot-192.png"}),
      locked && unsubscribeDevice().catch(() => {}),
    ]);
    return;
  }
  let notice;
  try { notice = event.data?.json(); } catch { /* Use the generic notification. */ }
  await self.registration.showNotification(notice?.title ?? "쉽앤핑", {
    body: notice?.body ?? "앱에서 알림을 확인해 주세요.",
    icon: "/icon-mascot-192.png",
    data: { url: issueUrl(notice?.url) },
  });
})));

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const url = issueUrl(event.notification.data?.url);
  if (!url) return;
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    const existing = windows.find(client => client.url === url);
    if (existing) return existing.focus();
    return self.clients.openWindow(url);
  })());
});
