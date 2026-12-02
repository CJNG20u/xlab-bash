self.addEventListener('push', event => {
  if (!event.data) return;
  let payload;
  try { payload = event.data.json(); } catch { return; }
  if (typeof payload?.body !== 'string' || typeof payload.url !== 'string') return;
  const url = new URL(payload.url, self.location.origin);
  if (url.origin !== self.location.origin || url.pathname !== '/') return;
  event.waitUntil(self.registration.showNotification('xlab-bash', {
    body: payload.body,
    icon: '/pwa-192x192.png',
    data: { url: url.href },
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = event.notification.data?.url;
  if (typeof url !== 'string' || new URL(url).origin !== self.location.origin) return;
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window' });
    const client = clients[0];
    if (client) {
      client.postMessage({ type: 'xlab-open-push', url });
      await client.focus();
    } else {
      await self.clients.openWindow(url);
    }
  })());
});
