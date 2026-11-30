// Turning push notifications on and off from the phone. Pure helpers up top for tests.

export function keyBytes(b64url) {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (b64url.length % 4)) % 4);
  return Uint8Array.from(atob(b64), c => c.charCodeAt(0));
}

// 'ok', 'install' (iPhone Safari only pushes from the home-screen app) or 'unsupported'.
export function pushSupport({ serviceWorker, PushManager, Notification, standalone, ios }) {
  if (serviceWorker && PushManager && Notification) return 'ok';
  if (ios && !standalone) return 'install';
  return 'unsupported';
}

export function browserSupport() {
  return pushSupport({
    serviceWorker: 'serviceWorker' in navigator,
    PushManager: 'PushManager' in window,
    Notification: 'Notification' in window,
    standalone: matchMedia('(display-mode: standalone)').matches || navigator.standalone === true,
    ios: /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Macintosh/.test(navigator.userAgent)),
  });
}

export const worker = () => navigator.serviceWorker.register('/sw.js');

export async function currentSubscription() {
  const reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}

// Asks for permission (needs a tap), subscribes and tells the Mac. Throws with a
// `code` of 'denied' when notifications are blocked for Whistle.
export async function enable(api, key) {
  const perm = await Notification.requestPermission();
  if (perm !== 'granted') throw Object.assign(new Error('Notifications are blocked for Whistle.'), { code: 'denied' });
  const reg = await worker();
  await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.getSubscription() || await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
  await api('/api/push/subscribe', sub.toJSON());
  return sub;
}

export async function disable(api) {
  const sub = await currentSubscription();
  if (!sub) return;
  await api('/api/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {});
  await sub.unsubscribe();
}
