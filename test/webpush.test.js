import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { makeVapidKeys, vapidHeader, encrypt, sendPush } from '../src/webpush.js';

const b64u = b => Buffer.from(b).toString('base64url');

// What the phone's browser does: makes its own P-256 key and auth secret.
function browser() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  return { ecdh, auth, sub: { endpoint: 'https://web.push.apple.com/QK_abc', keys: { p256dh: b64u(ecdh.getPublicKey()), auth: b64u(auth) } } };
}

// RFC 8291 decryption, as the browser would do it.
function decrypt(body, { ecdh, auth }) {
  const salt = body.subarray(0, 16);
  const rs = body.readUInt32BE(16);
  const idlen = body[20];
  const serverPub = body.subarray(21, 21 + idlen);
  const data = body.subarray(21 + idlen);
  assert.ok(data.length <= rs);
  const shared = ecdh.computeSecret(serverPub);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), serverPub]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, auth, info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const d = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
  d.setAuthTag(data.subarray(-16));
  const plain = Buffer.concat([d.update(data.subarray(0, -16)), d.final()]);
  assert.equal(plain.at(-1), 2, 'last record ends with the 0x02 delimiter');
  return plain.subarray(0, -1).toString();
}

test('VAPID keys are a P-256 pair in base64url', () => {
  const k = makeVapidKeys();
  assert.equal(Buffer.from(k.publicKey, 'base64url').length, 65);
  assert.equal(Buffer.from(k.privateKey, 'base64url').length, 32);
});

test('the VAPID header carries a JWT for the push service, signed by our key', () => {
  const keys = makeVapidKeys();
  const now = Date.parse('2026-11-29T12:00:00Z');
  const h = vapidHeader('https://web.push.apple.com/QK_abc', { keys, subject: 'https://example.org/whistle', now });
  const m = h.match(/^vapid t=([^,]+), k=(.+)$/);
  assert.ok(m, h);
  assert.equal(m[2], keys.publicKey);
  const [head, claims, sig] = m[1].split('.');
  assert.deepEqual(JSON.parse(Buffer.from(head, 'base64url')), { typ: 'JWT', alg: 'ES256' });
  const c = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.equal(c.aud, 'https://web.push.apple.com');
  assert.equal(c.sub, 'https://example.org/whistle');
  assert.equal(c.exp, now / 1000 + 12 * 3600);
  const pub = crypto.createPublicKey({ key: { kty: 'EC', crv: 'P-256', x: b64u(Buffer.from(keys.publicKey, 'base64url').subarray(1, 33)), y: b64u(Buffer.from(keys.publicKey, 'base64url').subarray(33)) }, format: 'jwk' });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: pub, dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')));
});

test('a payload encrypts so the browser can read it back', () => {
  const b = browser();
  const body = encrypt('{"title":"whistle is asking"}', b.sub.keys);
  assert.equal(decrypt(body, b), '{"title":"whistle is asking"}');
});

test('sendPush posts the encrypted payload with the push headers', async () => {
  const b = browser();
  const calls = [];
  const fetch = async (url, opts) => { calls.push([url, opts]); return { status: 201 }; };
  const r = await sendPush(b.sub, { title: 'hi' }, { keys: makeVapidKeys(), subject: 'https://example.org/whistle', fetch });
  assert.equal(r.status, 201);
  const [url, opts] = calls[0];
  assert.equal(url, b.sub.endpoint);
  assert.equal(opts.method, 'POST');
  assert.equal(opts.headers['content-encoding'], 'aes128gcm');
  assert.equal(opts.headers.urgency, 'high');
  assert.ok(Number(opts.headers.ttl) > 0);
  assert.match(opts.headers.authorization, /^vapid t=/);
  assert.deepEqual(JSON.parse(decrypt(Buffer.from(opts.body), b)), { title: 'hi' });
});
