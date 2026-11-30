import { test } from 'node:test';
import assert from 'node:assert/strict';
import { recordingType, releaseOutcome, spokenDraft, routeTitle, autoGo, brainstormPrompt, spokenIntent, AUTO_GO_MS } from '../public/voice.js';

test('records in the first type the browser supports', () => {
  assert.equal(recordingType(t => t === 'audio/mp4'), 'audio/mp4'); // iPhone Safari
  assert.equal(recordingType(t => t.startsWith('audio/webm')), 'audio/webm;codecs=opus'); // Chrome
  assert.equal(recordingType(() => false), '');
});

test('a quick tap keeps listening hands-free, sliding away cancels, otherwise it sends', () => {
  assert.equal(releaseOutcome({ ms: 200, dx: 0, dy: 0 }), 'tap');
  assert.equal(releaseOutcome({ ms: 2000, dx: 0, dy: -120 }), 'cancel');
  assert.equal(releaseOutcome({ ms: 2000, dx: 100, dy: 0 }), 'cancel');
  assert.equal(releaseOutcome({ ms: 2000, dx: 20, dy: -30 }), 'send');
});

test('spoken words follow anything already typed', () => {
  assert.equal(spokenDraft('', 'Ship it.'), 'Ship it.');
  assert.equal(spokenDraft('Look at the header ', 'and make it sticky.'), 'Look at the header and make it sticky.');
  assert.equal(spokenDraft('> quoted\n\nWhy? ', 'Explain the cache.'), '> quoted\n\nWhy? Explain the cache.');
});

test('a routed message reads as where it will go, and only safe places go by themselves', () => {
  assert.equal(routeTitle({ kind: 'space', where: 'whistle' }), 'New agent in whistle');
  assert.equal(routeTitle({ kind: 'folder', where: 'voice' }), 'New space in ~/Code/voice');
  assert.equal(routeTitle({ kind: 'init', where: 'tide-tables' }), 'New repo ~/Code/tide-tables');
  assert.equal(routeTitle({ kind: 'clone', where: 'me/hop' }), 'Clone me/hop');
  assert.equal(routeTitle({ kind: 'unsure' }), 'Where should this go?');
  assert.equal(autoGo({ kind: 'space' }), true);
  assert.equal(autoGo({ kind: 'folder' }), true);
  assert.equal(autoGo({ kind: 'init' }), false);
  assert.equal(autoGo({ kind: 'clone' }), false);
  assert.equal(autoGo({ kind: 'unsure' }), false);
});

test('a brainstorm keeps what was said first and asks Claude to talk, not build', () => {
  const p = brainstormPrompt('  What if spaces had a mood board?  ');
  assert.ok(p.startsWith('What if spaces had a mood board?\n\n'));
  assert.match(p, /brainstorm/i);
  assert.match(p, /don't change any files/i);
  assert.match(p, /until I say go/i);
});

test('a safe route counts down 5 seconds before it starts by itself', () => {
  assert.equal(AUTO_GO_MS, 5000);
});

test('saying "brainstorm" first makes it a brainstorm and drops the word', () => {
  assert.deepEqual(spokenIntent('Brainstorm: what if spaces had a mood board?'), { text: 'what if spaces had a mood board?', think: true });
  assert.deepEqual(spokenIntent('brainstorming, a tide app'), { text: 'a tide app', think: true });
});

test('thinking-out-loud openers count as a brainstorm and keep their words', () => {
  for (const said of ["Let's think about the onboarding.", 'What if the toast stayed longer?', "I'm thinking out loud here, maybe drop the queue.", 'What do you think about tabs?', "I've been wondering whether to split the hub."]) {
    assert.deepEqual(spokenIntent(said), { text: said, think: true }, said);
  }
});

test('anything else is a task', () => {
  for (const said of ['Make the toast stay longer.', 'Fix the brainstorm button.', 'Think of a better name for the repo and rename it.', 'Ship it.']) {
    assert.deepEqual(spokenIntent(said), { text: said, think: false }, said);
  }
});
