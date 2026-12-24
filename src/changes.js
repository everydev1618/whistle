// What a push from this folder would send: commits that aren't on the remote yet,
// edits that aren't committed, and new files. Read from git rather than the
// transcript, so files changed by a shell command or another agent show up too.
// Only ever reads: no fetch, no index refresh, no diff programs from git config.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { HerdrError } from './herdr.js';

export const MAX_FILES = 300;
export const MAX_PATCH_LINES = 2000;
const MAX_COMMITS = 50;
const MAX_COUNTED = 1024 * 1024; // new files bigger than this don't get their lines counted
const DIFF = ['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '-M', '--src-prefix=a/', '--dst-prefix=b/'];

function git(cwd, args, { ok = [0] } = {}) {
  return new Promise((resolve, reject) => {
    // Literal pathspecs, so a file named "new[1].txt" isn't a pattern.
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_LITERAL_PATHSPECS: '1', GIT_TERMINAL_PROMPT: '0' };
    execFile('git', args, { cwd, env, timeout: 10_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err || ok.includes(err.code)) return resolve(String(stdout));
      const why = err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'the diff is too big to show here' : err.killed ? 'git took too long' : String(stderr || err.message).trim().split('\n')[0];
      reject(new HerdrError('git_failed', `Couldn't read the changes: ${why}`));
    });
  });
}
const tryGit = (cwd, args) => git(cwd, args).then(s => s.trim(), () => null);

async function findRoot(cwd) {
  try { if (!cwd || !fs.statSync(cwd).isDirectory()) return null; } catch { return null; }
  return tryGit(cwd, ['rev-parse', '--show-toplevel']);
}

// The commit to compare with: where this branch left what's already on the remote.
async function findBase(root) {
  const [head, remotes] = await Promise.all([tryGit(root, ['rev-parse', '-q', '--verify', 'HEAD']), tryGit(root, ['remote'])]);
  const emptyTree = () => git(root, ['hash-object', '-t', 'tree', '/dev/null']).then(s => s.trim());
  if (!head) return { head, remote: !!remotes, base: await emptyTree() };
  if (!remotes) return { head, remote: false, base: head };
  for (const ref of ['@{upstream}', 'origin/HEAD', 'origin/main', 'origin/master']) {
    const base = await tryGit(root, ['merge-base', 'HEAD', ref]);
    if (base) return { head, remote: true, base };
  }
  return { head, remote: true, base: await emptyTree() }; // nothing was ever pushed
}

// [{ path, status, from? }] for tracked files that differ from the base, then new files ('?').
async function changedFiles(root, base) {
  const [names, fresh] = await Promise.all([
    git(root, [...DIFF, '--name-status', '-z', base]),
    git(root, ['ls-files', '--others', '--exclude-standard', '-z']),
  ]);
  const files = new Map();
  const f = names.split('\0');
  for (let i = 0; i < f.length - 1;) {
    const status = f[i++][0];
    if (status === 'R' || status === 'C') { const from = f[i++], to = f[i++]; files.set(to, { path: to, status, from }); }
    else { const p = f[i++]; files.set(p, { path: p, status }); }
  }
  for (const p of fresh.split('\0').filter(Boolean)) files.set(p, { path: p, status: '?' });
  return [...files.values()];
}

// Map of path -> { added, removed } or { binary } for tracked files.
async function counts(root, base) {
  const out = new Map();
  const f = (await git(root, [...DIFF, '--numstat', '-z', base])).split('\0');
  for (let i = 0; i < f.length - 1;) {
    const [added, removed, name] = f[i++].split('\t');
    let p = name;
    if (!p) { i++; p = f[i++]; } // a rename: empty name, then from and to
    out.set(p, added === '-' ? { binary: true } : { added: Number(added), removed: Number(removed) });
  }
  return out;
}

const lstat = p => { try { return fs.lstatSync(p); } catch { return null; } };

function countNew(file, stat) {
  if (stat?.isSymbolicLink()) return { added: 1 };
  if (!stat?.isFile() || stat.size > MAX_COUNTED) return {};
  let text;
  try { text = fs.readFileSync(file); } catch { return {}; }
  if (text.subarray(0, 8000).includes(0)) return { binary: true };
  const lines = text.toString('latin1').split('\n');
  return { added: lines.at(-1) === '' ? lines.length - 1 : lines.length };
}

export async function listChanges(cwd) {
  const root = await findRoot(cwd);
  if (!root) return { repo: false };
  const { head, base, remote } = await findBase(root);
  const [all, tracked, branch, log, dirty] = await Promise.all([
    changedFiles(root, base),
    counts(root, base),
    tryGit(root, ['symbolic-ref', '-q', '--short', 'HEAD']),
    head && remote ? git(root, ['log', `--max-count=${MAX_COMMITS}`, '--format=%h%x09%s', 'HEAD', '--not', '--remotes']) : '',
    head ? git(root, [...DIFF, '--name-only', '-z', 'HEAD']) : null,
  ]);
  // Fingerprint of what's being shown, so a push can tell if it moved after you looked.
  const rev = crypto.createHash('sha1').update(`${head} ${base}`);
  for (const f of all) {
    const s = lstat(path.join(root, f.path));
    rev.update(`\0${f.status}${f.path}\0${s ? `${s.size} ${s.mtimeMs}` : 'gone'}`);
  }
  const files = all.slice(0, MAX_FILES).map(f => {
    const full = path.join(root, f.path);
    return { ...f, added: 0, removed: 0, ...(f.status === '?' ? countNew(full, lstat(full)) : tracked.get(f.path)) };
  });
  const fresh = all.filter(f => f.status === '?').length;
  return {
    repo: true,
    name: path.basename(root),
    branch,
    remote,
    files,
    more: all.length - files.length,
    commits: log.split('\n').filter(Boolean).map(l => { const [hash, ...s] = l.split('\t'); return { hash, subject: s.join('\t') }; }),
    uncommitted: dirty === null ? all.length : dirty.split('\0').filter(Boolean).length + fresh,
    rev: rev.digest('hex').slice(0, 16),
  };
}

// The patch for one file. Only files that listChanges would show can be asked for.
export async function fileChanges(cwd, file) {
  const root = await findRoot(cwd);
  if (!root) throw new HerdrError('not_found', "This folder isn't a git repo.");
  const { base } = await findBase(root);
  const f = (await changedFiles(root, base)).find(x => x.path === file);
  if (!f) throw new HerdrError('not_found', 'That file has no changes any more.');
  let patch = '';
  if (f.status !== '?') patch = await git(root, [...DIFF, base, '--', ...(f.from ? [f.from] : []), f.path]);
  // --no-index exits 1 when the files differ. A new folder here is a nested repo: nothing to show.
  else if (!f.path.endsWith('/')) patch = await git(root, [...DIFF, '--no-index', '--', '/dev/null', f.path], { ok: [0, 1] });
  const lines = patch.split('\n');
  const truncated = lines.length > MAX_PATCH_LINES + 1;
  return {
    path: f.path,
    patch: truncated ? lines.slice(0, MAX_PATCH_LINES).join('\n') : patch,
    truncated,
    binary: /^Binary files .* differ$/m.test(lines.slice(0, 12).filter(l => !/^[+\- ]/.test(l)).join('\n')),
  };
}
