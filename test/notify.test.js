import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { notice, Notifier } from '../src/notify.js';

const ag = (status, extra = {}) => ({ id: 'default/w1:p1', status, project: 'whistle', title: 'Add push', spaceId: 'default/w1', summary: null, question: null, ...extra });
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-notify-')), 'push.json');
const SUB = { endpoint: 'https://web.push.apple.com/one', keys: { p256dh: 'p', auth: 'a' } };

test('a working agent that finishes says so, with its summary', () => {
  const n = notice('working', ag('done', { summary: 'Pushed to main.' }));
  assert.deepEqual(n, { title: 'whistle · finished', body: 'Pushed to main.', tag: 'default/w1:p1', url: '/#a=default%2Fw1%3Ap1' });
});

test('an agent that starts asking says what it asks', () => {
  assert.equal(notice('working', ag('blocked', { question: { header: 'Deploy', question: 'Deploy to prod?', options: [] } })).body, 'Deploy to prod?');
  assert.equal(notice('done', ag('blocked', { question: { header: 'Pick a model', question: '', options: [] } })).body, 'Pick a model');
  assert.equal(notice('working', ag('blocked')).title, 'whistle · asking you');
  assert.equal(notice('working', ag('blocked')).body, 'Add push');
});

test('nothing for agents first seen, still working, or already finished', () => {
  assert.equal(notice(undefined, ag('blocked')), null, 'first poll after a restart');
  assert.equal(notice('done', ag('working')), null);
  assert.equal(notice('blocked', ag('blocked')), null);
  assert.equal(notice('done', ag('idle')), null, 'herdr marks it idle once seen');
  assert.equal(notice('blocked', ag('done')), null, 'answered and done');
});

function setup(opts = {}) {
  const sent = [];
  const send = async (sub, payload) => { sent.push([sub.endpoint, payload]); return { status: opts.status ?? 201 }; };
  const n = new Notifier({ file: tmp(), keys: { publicKey: 'pub', privateKey: 'priv' }, subject: 's', send, log: () => {}, ...opts });
  return { n, sent };
}

test('subscriptions are kept per user and survive a restart', () => {
  const { n } = setup();
  n.subscribe('me@x', SUB);
  n.subscribe('me@x', SUB); // same endpoint twice is one subscription
  assert.equal(n.count('me@x'), 1);
  const again = new Notifier({ file: n.file, keys: {}, subject: 's', send: async () => ({}) });
  assert.equal(again.count('me@x'), 1);
  again.unsubscribe(SUB.endpoint);
  assert.equal(again.count('me@x'), 0);
});

test('a bad subscription is refused', () => {
  const { n } = setup();
  assert.throws(() => n.subscribe('me@x', { endpoint: 'http://evil.example/x', keys: SUB.keys }), /https/);
  assert.throws(() => n.subscribe('me@x', { endpoint: SUB.endpoint }), /keys/);
});

test('hub changes push to every subscriber', async () => {
  const { n, sent } = setup();
  n.subscribe('me@x', SUB);
  await n.observe({ type: 'added', agent: ag('working') });
  await n.observe({ type: 'changed', agent: ag('done', { summary: 'Done.' }) });
  assert.deepEqual(sent.map(s => s[1].title), ['whistle · finished']);
  await n.observe({ type: 'changed', agent: ag('done', { summary: 'Done, plus next steps.' }) });
  assert.equal(sent.length, 1, 'a second change while still done says nothing');
});

test('no push while the user has the app open, and again once it is closed', async () => {
  let now = 1_000_000;
  const { n, sent } = setup({ now: () => now });
  n.subscribe('me@x', SUB);
  n.presence('me@x', true);
  await n.observe({ type: 'added', agent: ag('working') });
  await n.observe({ type: 'changed', agent: ag('blocked') });
  assert.equal(sent.length, 0);
  n.presence('me@x', false);
  await n.observe({ type: 'changed', agent: ag('working') });
  await n.observe({ type: 'changed', agent: ag('done') });
  assert.equal(sent.length, 1);
  n.presence('me@x', true);
  now += 2 * 60_000; // the app went away without saying so
  await n.observe({ type: 'changed', agent: ag('working') });
  await n.observe({ type: 'changed', agent: ag('blocked') });
  assert.equal(sent.length, 2);
});

test('a subscription the push service says is gone is dropped', async () => {
  const { n } = setup({ status: 410 });
  n.subscribe('me@x', SUB);
  await n.observe({ type: 'added', agent: ag('working') });
  await n.observe({ type: 'changed', agent: ag('done') });
  assert.equal(n.count('me@x'), 0);
});

test('VAPID keys are made once and kept', () => {
  const file = tmp();
  const a = Notifier.loadKeys(path.join(path.dirname(file), 'vapid.json'));
  const b = Notifier.loadKeys(path.join(path.dirname(file), 'vapid.json'));
  assert.equal(a.publicKey, b.publicKey);
});

test('each push carries how many agents are asking, for the app icon badge', async () => {
  const { n, sent } = setup();
  n.subscribe('me@x', SUB);
  const two = { ...ag('working'), id: 'default/w1:p2' };
  await n.observe({ type: 'added', agent: ag('working') });
  await n.observe({ type: 'added', agent: { ...two, status: 'blocked' } });
  await n.observe({ type: 'changed', agent: ag('blocked') });
  assert.equal(sent.at(-1)[1].badge, 2);
  await n.observe({ type: 'removed', id: 'default/w1:p2' });
  await n.observe({ type: 'changed', agent: ag('working') });
  await n.observe({ type: 'changed', agent: ag('done') });
  assert.equal(sent.at(-1)[1].badge, 0);
});

test('subscribing says whether the phone is new, so signing up again is quiet', () => {
  const n = new Notifier({ file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-')), 'push.json'), keys: {}, subject: 'x' });
  const sub = { endpoint: 'https://push.example/again', keys: { p256dh: 'p', auth: 'a' } };
  assert.equal(n.subscribe('me', sub), true);
  assert.equal(n.subscribe('me', sub), false);
  assert.equal(n.count('me'), 1);
});
