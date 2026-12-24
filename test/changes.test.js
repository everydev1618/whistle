import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { listChanges, fileChanges, MAX_FILES, MAX_PATCH_LINES } from '../src/changes.js';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-changes-')));
const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
const write = (dir, name, text) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); };

// A repo with one pushed commit, and a bare remote next to it.
function repo() {
  const top = tmp(), dir = path.join(top, 'proj');
  git(top, 'init', '-q', '--bare', 'remote.git');
  git(top, 'init', '-q', '-b', 'main', 'proj');
  write(dir, 'a.txt', 'one\ntwo\nthree\n');
  write(dir, 'src/old.js', Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n') + '\n');
  commit(dir, 'first');
  git(dir, 'remote', 'add', 'origin', path.join(top, 'remote.git'));
  git(dir, 'push', '-qu', 'origin', 'main');
  return dir;
}
const brief = c => Object.fromEntries(c.files.map(f => [f.path, [f.status, f.added, f.removed]]));

test('a clean, pushed repo has nothing to review', async () => {
  const c = await listChanges(repo());
  assert.equal(c.repo, true);
  assert.equal(c.name, 'proj');
  assert.equal(c.branch, 'main');
  assert.equal(c.remote, true);
  assert.deepEqual([c.files, c.commits], [[], []]);
});

test('a folder outside git says so', async () => {
  assert.deepEqual(await listChanges(tmp()), { repo: false });
  assert.deepEqual(await listChanges(path.join(tmp(), 'gone')), { repo: false });
});

test('unpushed commits, uncommitted edits, deletes and new files all count', async () => {
  const dir = repo();
  write(dir, 'committed.txt', 'x\n');
  commit(dir, 'add committed');
  write(dir, 'a.txt', 'one\nTWO\nthree\nfour\n');
  fs.rmSync(path.join(dir, 'src/old.js'));
  write(dir, 'new dir/né w.txt', 'p\nq');
  write(dir, '.gitignore', 'secret\n');
  write(dir, 'secret', 'no');
  const c = await listChanges(dir);
  assert.deepEqual(brief(c), {
    'a.txt': ['M', 2, 1], 'committed.txt': ['A', 1, 0], 'src/old.js': ['D', 0, 20], 'new dir/né w.txt': ['?', 2, 0], '.gitignore': ['?', 1, 0],
  });
  assert.deepEqual(c.commits.map(x => x.subject), ['add committed']);
  assert.equal(c.uncommitted, 4);
});

test('a subfolder of a repo covers the whole repo', async () => {
  const dir = repo();
  write(dir, 'a.txt', 'changed\n');
  assert.deepEqual(Object.keys(brief(await listChanges(path.join(dir, 'src')))), ['a.txt']);
  assert.match((await fileChanges(path.join(dir, 'src'), 'a.txt')).patch, /\+changed/);
});

test('a new branch is compared with where it left the remote', async () => {
  const dir = repo();
  git(dir, 'checkout', '-qb', 'feature');
  write(dir, 'f.txt', 'f\n');
  commit(dir, 'feature work');
  const c = await listChanges(dir);
  assert.equal(c.branch, 'feature');
  assert.deepEqual(brief(c), { 'f.txt': ['A', 1, 0] });
  assert.deepEqual(c.commits.map(x => x.subject), ['feature work']);
});

test('works without a remote, and before the first commit', async () => {
  const dir = tmp();
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, 'a.txt', 'a\n');
  git(dir, 'add', 'a.txt');
  write(dir, 'b.txt', 'b\n');
  let c = await listChanges(dir);
  assert.deepEqual(brief(c), { 'a.txt': ['A', 1, 0], 'b.txt': ['?', 1, 0] });
  assert.deepEqual([c.remote, c.branch, c.commits], [false, 'main', []]);
  commit(dir, 'first');
  write(dir, 'a.txt', 'z\n');
  c = await listChanges(dir);
  assert.deepEqual(brief(c), { 'a.txt': ['M', 1, 1] });
});

test('a rename is one file, with where it came from', async () => {
  const dir = repo();
  git(dir, 'mv', 'src/old.js', 'src/new.js');
  const c = await listChanges(dir);
  assert.deepEqual(c.files.map(f => [f.path, f.from, f.status]), [['src/new.js', 'src/old.js', 'R']]);
  assert.match((await fileChanges(dir, 'src/new.js')).patch, /rename from src\/old\.js/);
});

test('one file\'s patch, for tracked, new and binary files', async () => {
  const dir = repo();
  write(dir, 'a.txt', 'one\nTWO\nthree\n');
  write(dir, 'new[1].txt', 'hello\n');
  fs.writeFileSync(path.join(dir, 'pic.bin'), Buffer.from([0, 1, 2, 0]));
  assert.match((await fileChanges(dir, 'a.txt')).patch, /-two\n\+TWO/);
  assert.match((await fileChanges(dir, 'new[1].txt')).patch, /\+hello/);
  assert.equal((await fileChanges(dir, 'pic.bin')).binary, true);
  assert.equal((await listChanges(dir)).files.find(f => f.path === 'pic.bin').binary, true);
});

test('only changed files can be read, and a new symlink shows its target path, not the file behind it', async () => {
  const dir = repo();
  const outside = path.join(tmp(), 'private.txt');
  fs.writeFileSync(outside, 'TOP SECRET\n');
  fs.symlinkSync(outside, path.join(dir, 'link'));
  for (const p of ['../../etc/passwd', '/etc/passwd', 'src/old.js', '.git/config', '']) {
    await assert.rejects(fileChanges(dir, p), e => e.code === 'not_found', p);
  }
  assert.doesNotMatch((await fileChanges(dir, 'link')).patch, /TOP SECRET/);
});

test('a huge patch and a huge list are cut, and say so', async () => {
  const dir = repo();
  write(dir, 'big.txt', 'x\n'.repeat(MAX_PATCH_LINES + 500));
  const p = await fileChanges(dir, 'big.txt');
  assert.equal(p.truncated, true);
  assert.equal(p.patch.split('\n').length, MAX_PATCH_LINES);
  for (let i = 0; i < MAX_FILES + 5; i++) write(dir, `many/${i}.txt`, 'x\n');
  const c = await listChanges(dir);
  assert.equal(c.files.length, MAX_FILES);
  assert.equal(c.more, 6);
});

test('rev moves when the content does, even if the counts stay the same', async () => {
  const dir = repo();
  write(dir, 'a.txt', 'one\nAAA\nthree\n');
  const first = (await listChanges(dir)).rev;
  assert.equal((await listChanges(dir)).rev, first);
  write(dir, 'a.txt', 'one\nBBBB\nthree\n');
  assert.notEqual((await listChanges(dir)).rev, first);
  const second = (await listChanges(dir)).rev;
  commit(dir, 'commit it');
  assert.notEqual((await listChanges(dir)).rev, second);
});
