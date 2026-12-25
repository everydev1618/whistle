import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withImages, splitImages, oneLine, uploadShot } from '../public/attach.js';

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

// A stand-in for XMLHttpRequest: each send() plays the next script.
function fakeXhr(...scripts) {
  const made = [];
  return { made, Xhr: class {
    upload = {};
    headers = {};
    constructor() { made.push(this); }
    open(method, url) { this.url = `${method} ${url}`; }
    setRequestHeader(k, v) { this.headers[k] = v; }
    send(body) { this.body = body; scripts.shift()?.(this); }
    abort() { this.aborted = true; }
  } };
}
const reply = (status, body) => x => setTimeout(() => { x.status = status; x.responseText = JSON.stringify(body); x.onload(); }, 1);
const hang = () => {};
const drop = x => setTimeout(() => x.onerror(), 1);
const shot = () => ({ blob: { type: 'image/png' } });

test('uploads a screenshot and gives its path on the Mac', async () => {
  const { made, Xhr } = fakeXhr(reply(201, { path: '/u/a.png' }));
  assert.equal(await uploadShot(shot(), { Xhr }), '/u/a.png');
  assert.equal(made[0].url, 'POST /api/uploads');
  assert.equal(made[0].headers['content-type'], 'image/png');
});

test('an upload that stalls or drops is cut off and tried again', async () => {
  const { made, Xhr } = fakeXhr(hang, drop, reply(201, { path: '/u/a.png' }));
  assert.equal(await uploadShot(shot(), { Xhr, stallMs: 20 }), '/u/a.png');
  assert.equal(made.length, 3);
  assert.equal(made[0].aborted, true);
});

test('gives up after a few tries, so a message never waits forever', async () => {
  const { made, Xhr } = fakeXhr(hang, hang, hang);
  await assert.rejects(uploadShot(shot(), { Xhr, stallMs: 5 }), /screenshot.*connection/i);
  assert.equal(made.length, 3);
});

test('a slow upload that keeps moving is left alone', async () => {
  const { made, Xhr } = fakeXhr(x => {
    let n = 0;
    const t = setInterval(() => { x.upload.onprogress(); if (++n === 8) { clearInterval(t); reply(201, { path: '/u/a.png' })(x); } }, 20);
  });
  assert.equal(await uploadShot(shot(), { Xhr, stallMs: 80 }), '/u/a.png');
  assert.equal(made.length, 1);
});

test("an image the Mac refuses isn't tried again", async () => {
  const { made, Xhr } = fakeXhr(reply(400, { error: { message: 'The image is empty.' } }));
  await assert.rejects(uploadShot(shot(), { Xhr }), /The image is empty/);
  assert.equal(made.length, 1);
});

test("a screenshot that already went up isn't sent again when you retry the message", async () => {
  const { made, Xhr } = fakeXhr(reply(201, { path: '/u/a.png' }));
  const s = shot();
  await uploadShot(s, { Xhr });
  assert.equal(await uploadShot(s, { Xhr }), '/u/a.png');
  assert.equal(made.length, 1);
});
