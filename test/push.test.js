import { test } from 'node:test';
import assert from 'node:assert/strict';
import { keyBytes, pushSupport } from '../public/push.js';

test('the VAPID key turns into the bytes pushManager wants', () => {
  const bytes = keyBytes(Buffer.from([4, 1, 2, 250, 255]).toString('base64url'));
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual([...bytes], [4, 1, 2, 250, 255]);
});

test('push works in the home-screen app; a Safari tab on iPhone has to be added first', () => {
  const full = { serviceWorker: true, PushManager: true, Notification: true, standalone: true, ios: true };
  assert.equal(pushSupport(full), 'ok');
  assert.equal(pushSupport({ ...full, standalone: false, ios: false }), 'ok', 'desktop browsers can push from a tab');
  assert.equal(pushSupport({ ...full, PushManager: false, Notification: false, standalone: false }), 'install');
  assert.equal(pushSupport({ serviceWorker: false, PushManager: false, Notification: false, standalone: false, ios: false }), 'unsupported');
});
