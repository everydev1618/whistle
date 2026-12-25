// What you've typed but not sent, kept per agent on this phone. Saved on every change,
// because iOS closes the app without warning. No DOM here, so it can be tested.
export const KEEP_MS = 14 * 24 * 3600 * 1000;
export const MAX_DRAFTS = 50;
const KEY = 'whistle.drafts';

export class Drafts {
  #mem = null; // used once the phone's storage turns out to be blocked or full

  constructor(storage, now = Date.now) {
    this.storage = storage;
    this.now = now;
  }

  // Always read back from storage: another copy of the app may have saved since.
  #read() {
    if (this.#mem) return this.#mem;
    let all = null;
    try { all = JSON.parse(this.storage.getItem(KEY)); } catch { /* blocked or broken: start over */ }
    if (!all || typeof all !== 'object' || Array.isArray(all)) return {};
    return Object.fromEntries(Object.entries(all).filter(([, d]) => typeof d?.text === 'string' && this.now() - d.at <= KEEP_MS));
  }

  get(id) { return this.#read()[id]?.text ?? ''; }

  set(id, text) {
    const all = this.#read();
    delete all[id];
    if (text.trim()) all[id] = { text, at: this.now() };
    const kept = Object.fromEntries(Object.entries(all).sort(([, a], [, b]) => b.at - a.at).slice(0, MAX_DRAFTS));
    if (this.#mem) { this.#mem = kept; return; }
    try { this.storage.setItem(KEY, JSON.stringify(kept)); } catch { this.#mem = kept; }
  }
}

// Adds to a draft without losing what's already there.
export const joined = (have, more) => (have.trim() ? `${have.trimEnd()}\n\n${more}` : more);
