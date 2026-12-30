// Shows a notification when the Sheet's script sends one, and opens the owner app when it is tapped.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let message = {};
  try { message = e.data.json(); } catch {}
  e.waitUntil(self.registration.showNotification(message.title || "Golden Touch", { body: message.body || "Open the app to see what's new.", icon: "icon-180.png" }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  e.waitUntil((async () => {
    const saved = await (await caches.open("golden-touch-owner")).match("app-id");
    const id = saved ? await saved.text() : "";
    // The number makes the phone load the page fresh even when it is already open
    await self.clients.openWindow(self.registration.scope + "?n=" + Date.now() + "#open=" + id);
  })());
});
