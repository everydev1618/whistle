import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clip, copyClip } from '../public/copy.js';

const p = { tag: 'p', html: 'Hi <strong>Alex</strong>', copy: 'Hi Alex' };
const ul = { tag: 'ul', html: '<li>one</li>', copy: '• one' };

test('blocks copy as plain text and as formatted text', () => {
  assert.deepEqual(clip([p, ul]), { text: 'Hi Alex\n\n• one', html: '<p>Hi <strong>Alex</strong></p><ul><li>one</li></ul>' });
});

test('a drafted message in a quote or code block pastes without the quote or code styling', () => {
  assert.deepEqual(clip([{ tag: 'blockquote', html: '<p>Hi</p>', copy: 'Hi' }]), { text: 'Hi', html: '<p>Hi</p>' });
  assert.deepEqual(clip([{ tag: 'pre', html: 'a &lt; b', copy: 'a < b' }]), { text: 'a < b', html: null });
  assert.match(clip([p, { tag: 'pre', html: 'x', copy: 'x' }]).html, /<pre>x<\/pre>$/);
});

class Item { constructor(data) { this.data = data; } }

test('copying writes both formats', async () => {
  let wrote;
  await copyClip({ text: 'a', html: '<p>a</p>' }, { clipboard: { write: async x => { wrote = x; } }, Item });
  assert.equal(await wrote[0].data['text/plain'].text(), 'a');
  assert.equal(await wrote[0].data['text/html'].text(), '<p>a</p>');
});

test('copying falls back to plain text', async () => {
  const wrote = [];
  const writeText = async t => { wrote.push(t); };
  await copyClip({ text: 'a', html: '<p>a</p>' }, { clipboard: { write: async () => { throw new Error('no'); }, writeText }, Item });
  await copyClip({ text: 'b', html: null }, { clipboard: { writeText }, Item });
  await copyClip({ text: 'c', html: '<p>c</p>' }, { clipboard: { writeText }, Item: undefined });
  assert.deepEqual(wrote, ['a', 'b', 'c']);
  await assert.rejects(copyClip({ text: 'a', html: null }, { clipboard: undefined, Item }), /HTTPS/);
});

test('a file you can open copies as its name, not as a button', () => {
  const html = 'See <button type="button" class="doc" data-doc="/p/a.md"><code>a.md</code></button>.';
  assert.equal(clip([{ tag: 'p', html, copy: 'See a.md.' }]).html, '<p>See <code>a.md</code>.</p>');
});
