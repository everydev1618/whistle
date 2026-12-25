import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activity, clock } from '../public/activity.js';

const NOW = Date.parse('2026-11-08T20:00:00Z');
const ago = s => new Date(NOW - s * 1000).toISOString();
const step = (label, ok = null) => ({ label, ok });
const ag = (extra = {}) => ({ id: 'a', status: 'working', live: null, steps: 0, ...extra });
const turn = (steps, startedAgo, quietFor = 1) => ({ at: ago(startedAgo), endedAt: ago(quietFor), steps });

test('the clock reads m:ss, then h:mm:ss, and never goes negative', () => {
  assert.equal(clock(0), '0:00');
  assert.equal(clock(102_900), '1:42');
  assert.equal(clock(3_723_000), '1:02:03');
  assert.equal(clock(-5000), '0:00');
});

test('only a working agent that is not asking shows activity', () => {
  for (const status of ['done', 'idle', 'blocked']) assert.equal(activity(ag({ status }), { now: NOW }), null);
  assert.equal(activity(ag({ question: { header: 'Deploy' } }), { now: NOW }), null);
  assert.equal(activity(undefined, { now: NOW }), null);
});

test('shows the running step, how long the turn has run, and the step count', () => {
  const t = turn([step('Read a.js', true), step('Edit a.js')], 102);
  assert.deepEqual(activity(ag(), { turn: t, now: NOW }), { label: 'Edit a.js', detail: '1:42 · 2 steps' });
});

test('before the first step and between steps it is thinking', () => {
  assert.deepEqual(activity(ag(), { turn: turn([], 3), now: NOW }), { label: 'Thinking…', detail: '0:03' });
  assert.deepEqual(activity(ag(), { turn: turn([step('Read a.js', true)], 9), now: NOW }), { label: 'Thinking…', detail: '0:09 · 1 step' });
});

test('a message not in the transcript yet starts a new clock, not the last turn\'s', () => {
  const old = turn([step('Old step', true)], 4000, 3000);
  assert.deepEqual(activity(ag({ live: 'Old step', steps: 1 }), { turn: old, pending: { at: NOW - 2000 }, now: NOW }), { label: 'Thinking…', detail: '0:02' });
});

test('says so when nothing new has come for a minute', () => {
  assert.equal(activity(ag(), { turn: turn([step('Run tests')], 200, 59), now: NOW }).detail, '3:20 · 1 step');
  assert.equal(activity(ag(), { turn: turn([step('Run tests')], 200, 130), now: NOW }).detail, '3:20 · 1 step · last step 2m ago');
  assert.equal(activity(ag(), { turn: turn([], 90, 90), now: NOW }).detail, '1:30', 'no step to date it from');
});

test('until the conversation loads, or without one, it uses the summary', () => {
  assert.deepEqual(activity(ag({ live: 'Edit a.js', steps: 4 }), { now: NOW }), { label: 'Edit a.js', detail: '4 steps' });
  assert.deepEqual(activity(ag(), { now: NOW }), { label: 'Working…', detail: '' });
});
