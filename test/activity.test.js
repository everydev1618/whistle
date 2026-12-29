import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activity, doing, settle, spell, HOLD_MS } from '../public/activity.js';

const NOW = Date.parse('2026-11-08T20:00:00Z');
const ago = s => new Date(NOW - s * 1000).toISOString();
const step = (label, ok = null) => ({ label, ok });
const ag = (extra = {}) => ({ id: 'a', status: 'working', live: null, steps: 0, ...extra });
const turn = (steps, startedAgo, quietFor = 1) => ({ at: ago(startedAgo), endedAt: ago(quietFor), steps });

test('time is in minutes, and nothing at all for the first one', () => {
  assert.equal(spell(59_000), '');
  assert.equal(spell(-5000), '');
  assert.equal(spell(102_900), '1 min');
  assert.equal(spell(3_600_000), '1 h');
  assert.equal(spell(3_900_000), '1 h 5 min');
});

test('a step reads as what is happening now', () => {
  for (const [said, now] of [
    ['Edited app.js', 'Editing app.js'], ['Read a.js', 'Reading a.js'], ['Wrote a.js', 'Writing a.js'],
    ['Ran npm test', 'Running npm test'], ['Searched the web for herdr', 'Searching the web for herdr'],
    ['Updated the todo list', 'Updating the todo list'], ['Loaded tools', 'Loading tools'],
    ['Run the tests', 'Running the tests'], ['Commit and deploy the fix', 'Committing and deploying the fix'],
    ['Check the log and list agents', 'Checking the log and list agents'], ['Read build and test results', 'Reading build and test results'],
    ['Make the page', 'Making the page'], ['Gmail: search threads', 'Gmail: search threads'], ['Agent: find the bug', 'Agent: find the bug'],
    ['', ''],
  ]) assert.equal(doing(said), now);
});

test('only a working agent that is not asking shows activity', () => {
  for (const status of ['done', 'idle', 'blocked']) assert.equal(activity(ag({ status }), { now: NOW }), null);
  assert.equal(activity(ag({ question: { header: 'Deploy' } }), { now: NOW }), null);
  assert.equal(activity(undefined, { now: NOW }), null);
});

test('shows the running step and how long the turn has run', () => {
  const t = turn([step('Read a.js', true), step('Edited a.js')], 130);
  assert.deepEqual(activity(ag(), { turn: t, now: NOW }), { label: 'Editing a.js', detail: '2 min' });
});

test('keeps the last step for a moment between steps, then it is thinking', () => {
  const t = q => turn([step('Read a.js', true)], 30, q);
  assert.equal(activity(ag(), { turn: t(2), now: NOW }).label, 'Reading a.js');
  assert.equal(activity(ag(), { turn: t(12), now: NOW }).label, 'Thinking');
  assert.deepEqual(activity(ag(), { turn: turn([], 3), now: NOW }), { label: 'Thinking', detail: '' });
});

test('a message not in the transcript yet starts over, not from the last turn', () => {
  const old = turn([step('Old step', true)], 4000, 3000);
  assert.deepEqual(activity(ag({ live: 'Old step', steps: 1 }), { turn: old, pending: { at: NOW - 2000 }, now: NOW }), { label: 'Thinking', detail: '' });
});

test('says so when nothing new has come for a few minutes', () => {
  assert.equal(activity(ag(), { turn: turn([step('Run tests')], 400, 170), now: NOW }).detail, '6 min');
  assert.equal(activity(ag(), { turn: turn([step('Run tests')], 400, 190), now: NOW }).detail, 'quiet for 3 min');
  assert.equal(activity(ag(), { turn: turn([], 240, 240), now: NOW }).detail, 'quiet for 4 min');
});

test('until the conversation loads, or without one, it uses the summary', () => {
  assert.deepEqual(activity(ag({ live: 'Edited a.js', steps: 4 }), { now: NOW }), { label: 'Editing a.js', detail: '' });
  assert.deepEqual(activity(ag(), { now: NOW }), { label: 'Working', detail: '' });
});

test('a label stays up long enough to read before the next one', () => {
  const first = settle(null, 'a', 'Reading a.js', NOW);
  assert.deepEqual(first, { id: 'a', label: 'Reading a.js', at: NOW });
  assert.equal(settle(first, 'a', 'Editing a.js', NOW + HOLD_MS - 1), first);
  assert.equal(settle(first, 'a', 'Reading a.js', NOW + HOLD_MS + 1), first, 'the same words are not a change');
  assert.equal(settle(first, 'a', 'Editing a.js', NOW + HOLD_MS).label, 'Editing a.js');
  assert.equal(settle(first, 'b', 'Thinking', NOW + 1).label, 'Thinking', 'another agent shows at once');
});
