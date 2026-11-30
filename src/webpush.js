// Web Push with nothing but node:crypto: VAPID (RFC 8292) to say who we are to the
// push service, and aes128gcm (RFC 8291) so only the phone can read the payload.
import crypto from 'node:crypto';

const b64u = b => Buffer.from(b).toString('base64url');

export function makeVapidKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { publicKey: b64u(ecdh.getPublicKey()), privateKey: b64u(ecdh.getPrivateKey()) };
}

function privateKeyObject({ publicKey, privateKey }) {
  const pub = Buffer.from(publicKey, 'base64url');
  return crypto.createPrivateKey({
    key: { kty: 'EC', crv: 'P-256', d: privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) },
    format: 'jwk',
  });
}

// The Authorization header: a JWT for the push service's origin, signed with our key.
export function vapidHeader(endpoint, { keys, subject, now = Date.now() }) {
  const head = b64u(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claims = b64u(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: subject }));
  const sig = crypto.sign('sha256', Buffer.from(`${head}.${claims}`), { key: privateKeyObject(keys), dsaEncoding: 'ieee-p1363' });
  return `vapid t=${head}.${claims}.${b64u(sig)}, k=${keys.publicKey}`;
}

// One aes128gcm record: salt, record size, our one-off public key, then the ciphertext.
export function encrypt(payload, { p256dh, auth }) {
  const ua = Buffer.from(p256dh, 'base64url');
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const as = ecdh.getPublicKey();
  const salt = crypto.randomBytes(16);
  const shared = ecdh.computeSecret(ua);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), ua, as]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(auth, 'base64url'), info, 32));
  const cek = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16));
  const nonce = Buffer.from(crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12));
  const c = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const body = Buffer.concat([c.update(Buffer.from(payload)), c.update(Buffer.from([2])), c.final(), c.getAuthTag()]);
  const header = Buffer.alloc(21);
  salt.copy(header, 0);
  header.writeUInt32BE(4096, 16);
  header[20] = as.length;
  return Buffer.concat([header, as, body]);
}

// Returns the push service's response; 404 and 410 mean the subscription is gone.
export function sendPush(sub, payload, { keys, subject, fetch = globalThis.fetch, ttl = 3600 }) {
  return fetch(sub.endpoint, {
    method: 'POST',
    headers: {
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      ttl: String(ttl),
      urgency: 'high',
      authorization: vapidHeader(sub.endpoint, { keys, subject }),
    },
    body: encrypt(JSON.stringify(payload), sub.keys),
    signal: AbortSignal.timeout(10_000),
  });
}
