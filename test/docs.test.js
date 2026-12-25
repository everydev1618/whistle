import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findDocs, readDoc } from '../src/docs.js';

function project() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-docs-')));
  const put = (f, body = 'x') => { const p = path.join(dir, f); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); return p; };
  fs.mkdirSync(path.join(dir, '.git'));
  return { dir, put };
}
const one = (answer, cwd, files = {}) => findDocs([{ answer, files }], { cwd })[0];

test('finds the files an answer mentions: in code, links, code blocks and plain text', () => {
  const { dir, put } = project();
  const mock = put('specs/mockup.html'), plan = put('specs/plan.md'), odd = put('my notes.txt');
  assert.deepEqual(one(`Open it:\n\n\`${mock}\``, dir), { [mock]: mock });
  assert.deepEqual(one('See [the plan](specs/plan.md).', dir), { 'specs/plan.md': plan });
  assert.deepEqual(one('```\nspecs/plan.md\n```', dir), { 'specs/plan.md': plan });
  assert.deepEqual(one(`It's in (specs/plan.md), and **${mock}**.`, dir), { 'specs/plan.md': plan, [mock]: mock });
  assert.deepEqual(one('Wrote `my notes.txt`', dir), { 'my notes.txt': odd });
});

test('leaves out what is not a file here', () => {
  const { dir, put } = project();
  put('src/a.js');
  assert.deepEqual(one('`src/` and `src/gone.js`, `npm test`, `/api/prefs`, https://a.com/src/a.js', dir), {});
});

test('a line number after the path still finds the file', () => {
  const { dir, put } = project();
  const a = put('src/a.js');
  assert.deepEqual(one('`src/a.js:12` and `src/a.js:3-9`', dir), { 'src/a.js:12': a, 'src/a.js:3-9': a });
});

test('paths can start from the repo when the agent is in a folder of it', () => {
  const { dir, put } = project();
  const a = put('docs/a.md');
  put('app/x.js');
  assert.deepEqual(one('`docs/a.md`', path.join(dir, 'app')), { 'docs/a.md': a });
});

test('a bare name means the file the agent changed, when only one fits', () => {
  const { dir, put } = project();
  const a = put('specs/1/plan.md'), b = put('specs/2/plan.md');
  assert.deepEqual(one('Wrote `plan.md`.', dir, { [b]: {} }), { 'plan.md': b });
  assert.deepEqual(one('Wrote `plan.md`.', dir, { [a]: {}, [b]: {} }), {}, 'could be either');
  const [, later] = findDocs([{ answer: '', files: { [b]: {} } }, { answer: 'Changed `plan.md`', files: {} }], { cwd: dir });
  assert.deepEqual(later, { 'plan.md': b }, 'changed in an earlier turn');
});

test('readDoc gives a file and its type, and says why when it cannot', () => {
  const { dir, put } = project();
  assert.equal(readDoc(put('a.html', '<p>hi')).type, 'text/html; charset=utf-8');
  assert.equal(readDoc(put('a.md', '# hi')).type, 'text/plain; charset=utf-8');
  assert.equal(readDoc(put('Makefile', 'all:')).body.toString(), 'all:');
  assert.equal(readDoc(put('a.png', Buffer.from([1, 0, 2]))).type, 'image/png');
  assert.throws(() => readDoc(put('a.bin', Buffer.from([1, 0, 2]))), e => e.code === 'bad_doc');
  assert.throws(() => readDoc(path.join(dir, 'gone.md')), e => e.code === 'not_found');
  assert.throws(() => readDoc(dir), e => e.code === 'not_found');
});
