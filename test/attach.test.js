import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withImages, splitImages, oneLine } from '../public/attach.js';

test('adds each image path after the text so the agent reads them', () => {
  assert.equal(withImages('why is this red?', ['/u/a.png']), 'why is this red?\n\n[Image: /u/a.png]');
  assert.equal(withImages('', ['/u/a.png', '/u/b.png']), 'Look at these screenshots.\n\n[Image: /u/a.png]\n[Image: /u/b.png]');
  assert.equal(withImages('', ['/u/a.png']), 'Look at this screenshot.\n\n[Image: /u/a.png]');
  assert.equal(withImages('hi', []), 'hi');
});

const A = 'screenshot-20260101-000000-abc123.png', B = 'screenshot-20260101-000001-abc124.jpg';

test('a sent message splits back into what you typed and its screenshots', () => {
  assert.deepEqual(splitImages(withImages('why is this red?', [`/u/a b/uploads/${A}`, `/u/${B}`])), { text: 'why is this red?', images: [A, B] });
  assert.deepEqual(splitImages(withImages('', [`/u/${A}`])), { text: '', images: [A] }, 'the filler line was not yours');
  assert.deepEqual(splitImages(withImages('', [`/u/${A}`, `/u/${B}`])), { text: '', images: [A, B] });
});

test('only screenshots Whistle saved are taken out, and only from the end', () => {
  for (const t of ['hi', 'see\n\n[Image: /tmp/mine.png]', `what does [Image: /u/${A}] mean?`, 'Look at this screenshot.', '']) assert.deepEqual(splitImages(t), { text: t, images: [] });
  assert.deepEqual(splitImages(undefined), { text: '', images: [] });
});

test('on one line, screenshots are counted instead of shown', () => {
  assert.equal(oneLine('push it'), 'push it');
  assert.equal(oneLine(withImages('why?', [`/u/${A}`])), 'why? · 1 screenshot');
  assert.equal(oneLine(withImages('', [`/u/${A}`, `/u/${B}`])), '2 screenshots');
});
