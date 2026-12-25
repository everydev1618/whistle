import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Drafts, joined, KEEP_MS, MAX_DRAFTS } from '../public/drafts.js';

const store = (init = {}) => ({ data: { ...init }, getItem(k) { return this.data[k] ?? null; }, setItem(k, v) { this.data[k] = v; } });

test('each agent keeps its own draft, and it survives a restart', () => {
  const s = store();
  const d = new Drafts(s);
  d.set('a', 'for a\n  indented ');
  d.set('b', 'for b');
  assert.equal(d.get('a'), 'for a\n  indented ');
  const again = new Drafts(s);
  assert.deepEqual([again.get('a'), again.get('b'), again.get('c')], ['for a\n  indented ', 'for b', '']);
});

test('an empty draft is forgotten', () => {
  const s = store();
  const d = new Drafts(s);
  d.set('a', 'x');
  d.set('a', '  \n');
  assert.equal(new Drafts(s).get('a'), '');
  assert.equal(s.data['whistle.drafts'], '{}');
});

test('two open copies of the app do not wipe each other\'s drafts', () => {
  const s = store();
  const one = new Drafts(s), two = new Drafts(s);
  one.set('a', 'from one');
  two.set('b', 'from two');
  assert.deepEqual([one.get('b'), new Drafts(s).get('a')], ['from two', 'from one']);
});

test('old drafts go, and only the newest are kept', () => {
  const s = store();
  let t = 1000;
  const d = new Drafts(s, () => t);
  d.set('old', 'x');
  t += KEEP_MS + 1;
  assert.equal(d.get('old'), '');
  for (let i = 0; i < MAX_DRAFTS + 3; i++) { t++; d.set(`n${i}`, 'y'); }
  assert.equal(Object.keys(JSON.parse(s.data['whistle.drafts'])).length, MAX_DRAFTS);
  assert.deepEqual([d.get('n0'), d.get(`n${MAX_DRAFTS + 2}`)], ['', 'y']);
});

test('broken, blocked or full storage still works until the app closes', () => {
  assert.equal(new Drafts(store({ 'whistle.drafts': '{nope' })).get('a'), '');
  assert.equal(new Drafts(store({ 'whistle.drafts': '[1]' })).get('0'), '');
  const blocked = { getItem() { throw new Error('no'); }, setItem() { throw new Error('no'); } };
  for (const s of [blocked, null, { getItem: () => null, setItem() { throw new Error('full'); } }]) {
    const d = new Drafts(s);
    d.set('a', 'kept');
    assert.equal(d.get('a'), 'kept');
    d.set('a', '');
    assert.equal(d.get('a'), '');
  }
});

test('adding to a draft never replaces what is there', () => {
  assert.equal(joined('', 'push it'), 'push it');
  assert.equal(joined('  \n', 'push it'), 'push it');
  assert.equal(joined('my words \n', '> quote\n\nWhy? '), 'my words\n\n> quote\n\nWhy? ');
});
