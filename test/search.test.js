import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fold, terms, searchable, searchDocs } from '../src/search.js';
import { marked } from '../public/find.js';

const turn = (at, prompt, answer = '', files = []) => ({ at: `2026-12-${at}T10:00:00Z`, prompt, answer, files });
const DOCS = [
  { id: 'a', title: 'RSVP and payment links', place: 'aixcto', turns: [turn('01', 'add the RSVP page', 'Done. The page is live.', ['/x/rsvp.html']), turn('02', 'now payments', 'Stripe links work.')] },
  { id: 'b', title: 'Contract', place: 'everydev', turns: [turn('03', 'send the proposal', 'Mentioned the rsvp deadline.'), turn('05', 'café menu for Oz', 'It’s “ready” now')] },
  { id: 'c', title: 'Idle one', place: 'whistle', turns: [] },
];
const ids = q => searchDocs(DOCS, q).results.map(r => r.id);

test('folding ignores case, accents and curly quotes, and never changes length', () => {
  assert.equal(fold('CAFÉ It’s “x”'), 'cafe it\'s "x"');
  for (const s of ['İstanbul ﬁ 👍🏽 é', 'ẞ']) assert.equal(fold(s).length, s.length);
});

test('a query is words, with quotes for a phrase', () => {
  assert.deepEqual(terms('  RSVP  “payment links” x'), ['rsvp', 'payment links', 'x']);
  assert.deepEqual(terms('say "half'), ['say', 'half']);
  assert.deepEqual(terms(' "" '), []);
});

test('finds agents by title, place, your words, Claude\'s words and files', () => {
  assert.deepEqual(ids('contract'), ['b']);
  assert.deepEqual(ids('whistle'), ['c']);
  assert.deepEqual(ids('cafe'), ['b']);
  assert.deepEqual(ids('stripe'), ['a']);
  assert.deepEqual(ids('rsvp.html'), ['a']);
  assert.deepEqual(ids('it\'s "ready"'), ['b']);
  assert.deepEqual(ids('nothing here'), []);
  assert.deepEqual(ids('   '), []);
});

test('every word must be somewhere in the agent, and a title match comes first', () => {
  assert.deepEqual(ids('rsvp'), ['a', 'b']);
  assert.deepEqual(ids('rsvp stripe'), ['a']);
  assert.deepEqual(ids('contract rsvp'), ['b']);
});

test('without a title match, the most recent mention comes first', () => {
  const docs = [{ id: 'old', title: '', place: '', turns: [turn('01', 'zebra')] }, { id: 'new', title: '', place: '', turns: [turn('09', 'zebra')] }];
  assert.deepEqual(searchDocs(docs, 'zebra').results.map(r => r.id), ['new', 'old']);
});

test('hits say who, when and what, best and newest first, at most three with a count of the rest', () => {
  const [r] = searchDocs(DOCS, 'rsvp').results;
  assert.deepEqual(r.hits, [
    { who: 'you', at: '2026-12-01T10:00:00Z', text: 'add the RSVP page' },
    { who: 'file', at: '2026-12-01T10:00:00Z', text: 'rsvp.html' },
  ]);
  const many = [{ id: 'm', title: '', place: '', turns: Array.from({ length: 9 }, (_, i) => turn(`1${i}`, i === 2 ? 'fox and hound' : 'fox')) }];
  const [m] = searchDocs(many, 'fox hound').results;
  assert.equal(m.hits.length, 3);
  assert.equal(m.hits[0].text, 'fox and hound');
  assert.equal(m.hits[1].at, '2026-12-18T10:00:00Z');
  assert.equal(m.more, 6);
});

test('a long text is cut around the match', () => {
  const docs = [{ id: 'x', title: '', place: '', turns: [turn('01', `${'before '.repeat(60)}needle\n\n${'after '.repeat(60)}`)] }];
  const { text } = searchDocs(docs, 'needle').results[0].hits[0];
  assert.ok(text.length <= 170, String(text.length));
  assert.match(text, /^….*before needle after.*…$/);
});

test('matches are marked for the page, with the rest escaped', () => {
  assert.equal(marked('The RSVP <b> café', ['rsvp', 'cafe']), 'The <mark>RSVP</mark> &lt;b&gt; <mark>café</mark>');
  assert.equal(marked('aaa', ['aa', 'a']), '<mark>aaa</mark>');
  assert.equal(marked('a & amp', ['amp']), 'a &amp; <mark>amp</mark>');
  assert.equal(marked('x', []), 'x');
});

test('markdown marks are left out of what is shown', () => {
  const docs = [{ id: 'x', title: '', place: '', turns: [turn('01', '', '**Search `app.js`** now')] }];
  assert.equal(searchDocs(docs, 'search').results[0].hits[0].text, 'Search app.js now');
});

test("a screenshot's path is not part of what you said", () => {
  const turns = [{ at: '2026-01-01T00:00:00Z', prompt: 'why is this red?\n\n[Image: /u/uploads/screenshot-20260101-000000-abc123.png]', answer: '', files: {} }];
  assert.deepEqual(searchable(turns).map(x => x.text), ['why is this red?']);
});
