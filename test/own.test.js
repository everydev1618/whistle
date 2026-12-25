import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whereOptions, closeCopy, bringPrompt, holds } from '../public/own.js';

const list = { repo: true, branch: 'main', files: 2, copies: [{ name: 'pricing', branch: 'pricing', files: 1, commits: 2 }, { name: 'old', branch: 'old', files: 0, commits: 0 }] };

test('where a new agent can work', () => {
  const o = whereOptions(list, [{ copy: 'pricing' }, {}, {}]);
  assert.deepEqual(o.map(x => [x.value, x.label]), [
    ['shared', 'Shared folder, on main'],
    ['new', 'Its own copy, on a new branch'],
    ['copy:pricing', 'Existing copy: pricing'],
    ['copy:old', 'Existing copy: old'],
  ]);
  assert.match(o[0].note, /2 other agents work here/);
  assert.match(o[1].note, /last commit on main.*2 files with uncommitted edits/);
  assert.match(o[2].note, /1 other agent works here.*2 commits and 1 uncommitted file not in main/);
  assert.match(o[3].note, /Everything in it is in main/);
  assert.equal(whereOptions({ repo: false }, []), null);
  assert.equal(whereOptions(null, []), null);
});

test('what a copy still holds', () => {
  assert.equal(holds({ files: 0, commits: 0 }), '');
  assert.equal(holds({ files: 1, commits: 0 }), '1 uncommitted file');
  assert.equal(holds({ files: 2, commits: 1 }), '1 commit and 2 uncommitted files');
});

test('closing removes a copy only when nothing would be lost', () => {
  const c = { name: 'x', branch: 'x', into: 'main', files: 0, commits: 0, others: 0 };
  assert.equal(closeCopy(c).remove, true);
  for (const more of [{ files: 1 }, { commits: 1 }, { others: 1 }]) assert.equal(closeCopy({ ...c, ...more }).remove, false);
  assert.match(closeCopy({ ...c, commits: 1 }).text, /1 commit.*not in main.*stays/);
});

test('bringing work in names the branch and folder, and never pushes', () => {
  const p = bringPrompt({ branch: 'x', into: 'main', folder: '/code/proj' });
  assert.match(p, /\/code\/proj/);
  assert.match(p, /into main/);
  assert.match(p, /Don't push/);
});
