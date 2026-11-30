// Service worker: only for push notifications. No fetch handler, so nothing is
// cached and deploys show up the same way they always have.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));

self.addEventListener('push', e => {
  let n = {};
  try { n = e.data?.json() ?? {}; } catch { n = { body: e.data?.text() }; }
  // iOS drops the subscription if a push shows nothing, so always show something.
  e.waitUntil(Promise.all([
    Number.isInteger(n.badge) && navigator.setAppBadge ? navigator.setAppBadge(n.badge).catch(() => {}) : null,
    self.registration.showNotification(n.title || 'Whistle', {
      body: n.body || '',
      tag: n.tag,
      renotify: true,
      icon: '/icon-180.png',
      data: { url: n.url || '/' },
    }),
  ]));
});

self.addEventListener('notificationclick', e => {
  e.notification.close();
  const url = e.notification.data?.url || '/';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins[0];
    if (!win) return self.clients.openWindow(url);
    win.postMessage({ open: new URL(url, self.location.origin).hash });
    return win.focus();
  })());
});
