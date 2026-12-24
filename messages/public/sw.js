// Deliberately no request cache. Room requests, credentials and history stay out.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("push", event => {
  event.waitUntil(self.registration.showNotification("Cluster Relay", {
    body:"You have a new private message.",
    icon:"/icon-192.png", tag:"cluster-relay", renotify:true
  }));
});
self.addEventListener("notificationclick", event => {
  event.notification.close();
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({type:"window",includeUncontrolled:true});
    const app = windows.find(w => new URL(w.url).origin === self.location.origin);
    if (!app) return self.clients.openWindow("/?alerts");
    await app.focus();
    app.postMessage("alerts");
  })());
});
