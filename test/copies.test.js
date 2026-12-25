import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { copyOf, homeFolder, makeCopy, listCopies, copyState, removeCopy } from '../src/copies.js';

const git = (cwd, ...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const write = (dir, name, text) => { const p = path.join(dir, name); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg); };

function repo() {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-copies-')));
  const dir = path.join(top, 'proj');
  git(top, 'init', '-q', '-b', 'main', 'proj');
  write(dir, 'a.txt', 'one\n');
  write(dir, 'web/b.txt', 'b\n');
  write(dir, '.gitignore', '.env*\nnode_modules\n');
  commit(dir, 'first');
  return dir;
}

test('a folder inside a copy is known by its path, and maps back to the project', () => {
  assert.deepEqual(copyOf('/code/.worktrees/proj/pricing'), { name: 'pricing', root: '/code/.worktrees/proj/pricing', folder: '/code/proj' });
  assert.deepEqual(copyOf('/code/.worktrees/proj/pricing/web/src'), { name: 'pricing', root: '/code/.worktrees/proj/pricing', folder: '/code/proj/web/src' });
  for (const p of ['/code/proj', '/code/.worktrees/proj', '', undefined]) assert.equal(copyOf(p), null);
  assert.equal(homeFolder('/code/.worktrees/proj/pricing'), '/code/proj');
  assert.equal(homeFolder('/code/proj'), '/code/proj');
  assert.equal(homeFolder(undefined), undefined);
});

test('a copy is its own folder and branch, from the last commit', async () => {
  const dir = repo();
  write(dir, 'a.txt', 'not committed\n');
  const c = await makeCopy(dir, 'Pricing page!');
  assert.deepEqual(c, { name: 'pricing-page', branch: 'pricing-page', cwd: path.join(path.dirname(dir), '.worktrees/proj/pricing-page') });
  assert.equal(git(c.cwd, 'branch', '--show-current'), 'pricing-page');
  assert.equal(fs.readFileSync(path.join(c.cwd, 'a.txt'), 'utf8'), 'one\n');
  assert.equal(git(dir, 'branch', '--show-current'), 'main', 'the shared folder stays where it was');
  assert.equal(git(dir, 'status', '--porcelain'), 'M a.txt', 'and sees nothing new');
});

test('names that are taken get a number, and a copy made from a copy starts at the project', async () => {
  const dir = repo();
  git(dir, 'branch', 'fix');
  const a = await makeCopy(dir, 'fix');
  assert.equal(a.name, 'fix-2');
  const b = await makeCopy(a.cwd, 'fix');
  assert.equal(b.cwd, path.join(path.dirname(dir), '.worktrees/proj/fix-3'));
  assert.equal((await makeCopy(dir, '日本')).name, 'agent');
});

test('an agent that works in a subfolder gets the same subfolder', async () => {
  const dir = repo();
  assert.equal((await makeCopy(path.join(dir, 'web'), 'x')).cwd, path.join(path.dirname(dir), '.worktrees/proj/x/web'));
});

test('ignored .env files come along, and nothing else that git ignores', async () => {
  const dir = repo();
  write(dir, '.env.local', 'KEY=1\n');
  write(dir, 'web/.env', 'KEY=2\n');
  fs.chmodSync(path.join(dir, '.env.local'), 0o600);
  write(dir, 'node_modules/x/.env', 'no\n');
  const { cwd } = await makeCopy(dir, 'x');
  assert.equal(fs.readFileSync(path.join(cwd, '.env.local'), 'utf8'), 'KEY=1\n');
  assert.equal(fs.statSync(path.join(cwd, '.env.local')).mode & 0o777, 0o600);
  assert.equal(fs.readFileSync(path.join(cwd, 'web/.env'), 'utf8'), 'KEY=2\n');
  assert.equal(fs.existsSync(path.join(cwd, 'node_modules')), false);
  assert.equal(git(cwd, 'status', '--porcelain'), '');
});

test('no copy without a repo, or before the first commit', async () => {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-copies-'));
  await assert.rejects(makeCopy(top, 'x'), e => e.code === 'no_copy');
  git(top, 'init', '-q');
  await assert.rejects(makeCopy(top, 'x'), e => e.code === 'no_copy');
  assert.deepEqual(await listCopies(top), { repo: false });
  assert.deepEqual(await listCopies('/nope'), { repo: false });
});

test('lists the copies with what is not in the shared branch yet', async () => {
  const dir = repo();
  assert.deepEqual(await listCopies(dir), { repo: true, branch: 'main', files: 0, copies: [] });
  const { cwd } = await makeCopy(dir, 'x');
  write(cwd, 'new.txt', 'n\n');
  commit(cwd, 'work');
  write(cwd, 'more.txt', 'n\n');
  write(dir, 'a.txt', 'edited\n');
  git(dir, 'worktree', 'add', '-q', '-b', 'mine', path.join(path.dirname(dir), 'elsewhere'));
  const l = await listCopies(cwd);
  assert.deepEqual(l, { repo: true, branch: 'main', files: 1, copies: [{ name: 'x', path: cwd, branch: 'x', files: 1, commits: 1 }] }, 'only the ones Whistle made');
  assert.deepEqual(await copyState(cwd), { name: 'x', path: cwd, branch: 'x', files: 1, commits: 1, into: 'main', folder: dir });
  await assert.rejects(copyState(dir), e => e.code === 'not_found');
});

test('a copy goes only when everything in it is in the shared branch', async () => {
  const dir = repo();
  const { cwd } = await makeCopy(dir, 'x');
  write(cwd, 'new.txt', 'n\n');
  await assert.rejects(removeCopy(cwd), e => e.code === 'copy_in_use' && /1 file/.test(e.message));
  commit(cwd, 'work');
  await assert.rejects(removeCopy(cwd), e => e.code === 'copy_in_use' && /1 commit /.test(e.message));
  assert.ok(fs.existsSync(path.join(cwd, 'new.txt')));
  git(dir, 'merge', '-q', 'x');
  await removeCopy(path.join(cwd, 'web'));
  assert.equal(fs.existsSync(cwd), false);
  assert.equal(git(dir, 'branch', '--list', 'x'), '');
  assert.ok(fs.existsSync(path.join(dir, 'new.txt')));
  await assert.rejects(removeCopy(dir), e => e.code === 'not_found', 'never the shared folder');
  assert.ok(fs.existsSync(dir));
});

test('commits made on a detached head count too', async () => {
  const dir = repo();
  const { cwd } = await makeCopy(dir, 'x');
  git(cwd, 'checkout', '-q', '--detach');
  write(cwd, 'n.txt', 'n\n');
  commit(cwd, 'loose');
  assert.equal((await copyState(cwd)).commits, 1);
  await assert.rejects(removeCopy(cwd), e => e.code === 'copy_in_use');
});
