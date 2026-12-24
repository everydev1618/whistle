import { test } from 'node:test';
import assert from 'node:assert/strict';
import { patchRows, changesLine, pushButton } from '../public/diff.js';

const PATCH = `diff --git a/a.txt b/a.txt
index 1..2 100644
--- a/a.txt
+++ b/a.txt
@@ -4,3 +4,4 @@ function x() {
 keep
--- was a comment
+++ is one now
+added
 end
\\ No newline at end of file
`;

test('a patch becomes rows with the new file\'s line numbers, and no git headers', () => {
  assert.deepEqual(patchRows(PATCH), [
    { kind: 'hunk', text: 'function x() {', n: 4 },
    { kind: 'same', text: 'keep', n: 4 },
    { kind: 'del', text: '-- was a comment', n: 5 },
    { kind: 'add', text: '++ is one now', n: 5 },
    { kind: 'add', text: 'added', n: 6 },
    { kind: 'same', text: 'end', n: 7 },
  ]);
});

test('a patch with no hunks has no rows', () => {
  assert.deepEqual(patchRows('diff --git a/x b/y\nsimilarity index 100%\nrename from x\nrename to y\n'), []);
});

const c = { repo: true, remote: true, files: [{ added: 3, removed: 1 }, { added: 2, removed: 0 }], more: 0, commits: [{}], uncommitted: 1 };

test('the summary line', () => {
  assert.deepEqual(changesLine(c), { files: '2 files', added: 5, removed: 1, note: '1 commit not pushed · 1 file not committed' });
  assert.equal(changesLine({ ...c, files: [], commits: [] }), null);
  assert.equal(changesLine({ repo: false }), null);
  assert.equal(changesLine(null), null);
  assert.equal(changesLine({ ...c, more: 10 }).files, '12 files');
  assert.equal(changesLine({ ...c, remote: false, commits: [] }).note, '1 file not committed');
});

test('push sends when the agent is free, queues while it works, waits on a question', () => {
  assert.deepEqual(pushButton(c, { status: 'idle' }, 'push it'), { label: 'Push it', how: 'prompt' });
  assert.deepEqual(pushButton(c, { status: 'done' }, 'push it'), { label: 'Push it', how: 'prompt' });
  assert.deepEqual(pushButton(c, { status: 'working' }, 'push it'), { label: 'Queue: push it', how: 'queue' });
  assert.deepEqual(pushButton(c, { status: 'blocked' }, 'push it'), { label: 'Answer its question first', how: null });
  assert.equal(pushButton({ ...c, remote: false }, { status: 'idle' }, 'push it'), null);
  assert.equal(pushButton({ ...c, files: [], commits: [] }, { status: 'idle' }, 'push it'), null);
  assert.equal(pushButton(c, undefined, 'push it'), null);
});
