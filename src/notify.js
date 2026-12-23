// Push notifications to the phone when an agent starts asking you something or
// finishes its turn. Subscriptions are kept per Tailscale login in push.json.
// While a user has the app open on screen nothing is pushed to them: the app
// says when it's visible, and that lapses after PRESENCE_MS without a word.
import fs from 'node:fs';
import path from 'node:path';
import { makeVapidKeys, sendPush } from './webpush.js';

const PRESENCE_MS = 60_000;

// What to say when an agent moves from `prev` status to its current one, or null.
export function notice(prev, a) {
  let title, body;
  if (a.status === 'blocked' && prev && prev !== 'blocked') {
    title = `${a.project} · asking you`;
    body = a.question?.question || a.question?.header || a.title;
  } else if (a.status === 'done' && prev === 'working') {
    title = `${a.project} · finished`;
    body = a.summary || a.title;
  } else return null;
  return { title, body: body || '', tag: a.id, url: `/#a=${encodeURIComponent(a.id)}` };
}

export class Notifier {
  #subs;                  // endpoint -> { user, sub }
  #status = new Map();    // agent id -> last status seen
  #seen = new Map();      // user -> when the app last said it is visible

  static loadKeys(file) {
    try {
      const k = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (k.publicKey && k.privateKey) return k;
    } catch { /* first run */ }
    const k = makeVapidKeys();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(k, null, 2), { mode: 0o600 });
    return k;
  }

  constructor({ file, keys, subject, send = sendPush, log = console.log, now = Date.now }) {
    this.file = file;
    this.keys = keys;
    this.subject = subject;
    this.send = send;
    this.log = log;
    this.now = now;
    try { this.#subs = new Map(Object.entries(JSON.parse(fs.readFileSync(file, 'utf8')))); } catch { this.#subs = new Map(); }
  }

  get publicKey() { return this.keys.publicKey; }

  count(user) { return [...this.#subs.values()].filter(s => s.user === user).length; }

  // Returns false when this phone was already signed up just like this (it says so on every load).
  subscribe(user, sub) {
    if (typeof sub?.endpoint !== 'string' || !sub.endpoint.startsWith('https://')) throw new Error('push endpoint must be https');
    if (typeof sub.keys?.p256dh !== 'string' || typeof sub.keys?.auth !== 'string') throw new Error('push subscription keys are missing');
    const entry = { user, sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } } };
    if (JSON.stringify(this.#subs.get(sub.endpoint)) === JSON.stringify(entry)) return false;
    this.#subs.set(sub.endpoint, entry);
    this.#save();
    return true;
  }

  unsubscribe(endpoint) {
    if (this.#subs.delete(endpoint)) this.#save();
  }

  presence(user, visible) {
    if (visible) this.#seen.set(user, this.now());
    else this.#seen.delete(user);
  }

  #away(user) { return this.now() - (this.#seen.get(user) ?? -Infinity) >= PRESENCE_MS; }

  // Feed every hub 'change' event through here.
  async observe(ev) {
    if (ev.type === 'removed') { this.#status.delete(ev.id); return; }
    if (!ev.agent) return;
    const prev = this.#status.get(ev.agent.id);
    this.#status.set(ev.agent.id, ev.agent.status);
    const n = notice(prev, ev.agent);
    if (n) await this.#push({ ...n, badge: [...this.#status.values()].filter(s => s === 'blocked').length }, user => this.#away(user));
  }

  // A test notification to every phone this user subscribed; returns how many.
  async test(user) {
    return this.#push({ title: 'Whistle', body: 'Notifications are on.', tag: 'whistle-test', url: '/' }, u => u === user);
  }

  async #push(payload, want) {
    const targets = [...this.#subs.values()].filter(s => want(s.user));
    await Promise.all(targets.map(async ({ user, sub }) => {
      try {
        const r = await this.send(sub, payload, { keys: this.keys, subject: this.subject });
        if (r.status === 404 || r.status === 410) { this.unsubscribe(sub.endpoint); this.log(`push to ${user} dropped: subscription gone`); }
        else if (r.status >= 400) this.log(`push to ${user} failed: HTTP ${r.status}`);
      } catch (e) { this.log(`push to ${user} failed: ${e.message}`); }
    }));
    return targets.length;
  }

  #save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.#subs), null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }
}
