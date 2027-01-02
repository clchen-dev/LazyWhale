// Shows LazyWhale's notifications on the phone, also while LazyWhale is closed (app/server/src/push.ts sends them), and opens what a
// tapped one is about. It keeps nothing and answers no page requests.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('push', (e) => {
  let m = {};
  try { m = e.data.json(); } catch { /* shown without its text: a phone wants every push shown */ }
  e.waitUntil(self.registration.showNotification(m.title || 'LazyWhale', { body: m.body || '', tag: m.tag, renotify: !!m.tag, icon: 'icon.png', data: { url: m.url || '/' } }));
});
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = new URL(String(e.notification.data?.url || '/').replace(/^\/+/, ''), self.registration.scope).href;
  e.waitUntil((async () => {
    const open = (await self.clients.matchAll({ type: 'window' }))[0];
    if (!open) return self.clients.openWindow(url);
    await open.focus().catch(() => undefined);
    return open.navigate(url).catch(() => self.clients.openWindow(url));
  })());
});
