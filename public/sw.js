self.addEventListener("push", (event) => {
  let payload = {};
  try {
    payload = event.data ? event.data.json() : {};
  } catch {
    payload = { body: event.data ? event.data.text() : "" };
  }

  const title = typeof payload.title === "string" && payload.title ? payload.title : "BELANJA";
  const options = {
    body: typeof payload.body === "string" ? payload.body : "Ada notifikasi baru.",
    icon: "/logo_belanja.png",
    badge: "/logo_belanja.png",
    tag: typeof payload.id === "string" ? payload.id : "belanja-notification",
    renotify: false,
    requireInteraction: true,
    silent: payload.silent === true,
    data: { url: typeof payload.url === "string" ? payload.url : "/dashboard" },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const destination = new URL(
    event.notification.data && event.notification.data.url
      ? event.notification.data.url
      : "/dashboard",
    self.location.origin
  );
  if (destination.origin !== self.location.origin) return;

  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) {
        await client.focus();
        if ("navigate" in client) await client.navigate(destination.href);
        return;
      }
    }
    await self.clients.openWindow(destination.href);
  })());
});
