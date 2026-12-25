// An agent's own copy of a project: a git worktree on its own branch, so agents in one
// space don't edit the same files. Copies sit next to the project, in
// .worktrees/<project>/<name>, which tells from the path alone what they belong to.
// A copy is only ever removed when all its work is in the branch the project is on.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { HerdrError } from './herdr.js';

const DIR = '.worktrees';
const n = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

// { name, root, folder } for a path in a copy, or null. folder is the same place in the project.
export function copyOf(cwd) {
  const m = (cwd || '').match(/^(.*)\/\.worktrees\/([^/]+)\/([^/]+)(\/.*)?$/);
  return m && { name: m[3], root: `${m[1]}/${DIR}/${m[2]}/${m[3]}`, folder: `${m[1]}/${m[2]}${m[4] || ''}` };
}
export const homeFolder = cwd => copyOf(cwd)?.folder ?? cwd;

function git(cwd, args, { timeout = 10_000 } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' };
    execFile('git', args, { cwd, env, timeout, maxBuffer: 32 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve(String(stdout));
      const said = String(stderr || err.message).trim().split('\n');
      reject(new HerdrError('git_failed', err.killed ? 'git took too long' : (said.find(l => /^(fatal|error):/.test(l)) || said[0]).replace(/^(fatal|error): /, '')));
    });
  });
}
const tryGit = (cwd, args) => git(cwd, args).then(s => s.trim(), () => null);

// The project's own checkout, whichever copy or subfolder you ask from.
async function findProject(cwd) {
  const from = homeFolder(cwd);
  try { if (!from || !fs.statSync(from).isDirectory()) return null; } catch { return null; }
  const root = await tryGit(from, ['rev-parse', '--show-toplevel']);
  if (!root) return null;
  const head = await tryGit(root, ['rev-parse', '-q', '--verify', 'HEAD']);
  const branch = await tryGit(root, ['symbolic-ref', '-q', '--short', 'HEAD']);
  return { root, head, branch, sub: path.relative(root, fs.realpathSync(from)) };
}

const dirty = async cwd => (await git(cwd, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'])).split('\0').filter(Boolean).length;

async function read(root, project) {
  const [branch, files, commits] = await Promise.all([
    tryGit(root, ['symbolic-ref', '-q', '--short', 'HEAD']),
    dirty(root),
    git(root, ['rev-list', '--count', 'HEAD', '--not', project.head]).then(Number),
  ]);
  return { name: path.basename(root), path: root, branch, files, commits };
}

// Settings git ignores, which the project usually can't run without.
async function copyEnv(from, to) {
  const ignored = (await git(from, ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'])).split('\0');
  for (const f of ignored) {
    if (!/^\.env[^/]*$/.test(path.basename(f)) || f.endsWith('/') || !fs.lstatSync(path.join(from, f)).isFile()) continue;
    fs.mkdirSync(path.dirname(path.join(to, f)), { recursive: true });
    fs.copyFileSync(path.join(from, f), path.join(to, f), fs.constants.COPYFILE_EXCL); // keeps the file's mode
  }
}

export async function makeCopy(cwd, label) {
  const project = await findProject(cwd);
  if (!project) throw new HerdrError('no_copy', "This space's folder isn't a git repo, so it can't be copied.");
  if (!project.head) throw new HerdrError('no_copy', 'Nothing is committed here yet, so there is nothing to copy.');
  const slug = String(label).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '') || 'agent';
  const parent = path.join(path.dirname(project.root), DIR, path.basename(project.root));
  const taken = new Set((await git(project.root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).split('\n'));
  let name = slug;
  for (let i = 2; taken.has(name) || fs.existsSync(path.join(parent, name)); i++) name = `${slug}-${i}`;
  const root = path.join(parent, name);
  fs.mkdirSync(parent, { recursive: true });
  await git(project.root, ['worktree', 'add', '-q', '-b', name, root, project.head], { timeout: 30_000 });
  // Still a good copy without these; the agent will say what's missing.
  await copyEnv(project.root, root).catch(e => console.error(`.env files not copied to ${root}: ${e.message}`));
  const inside = path.join(root, project.sub);
  return { name, branch: name, cwd: fs.existsSync(inside) ? inside : root };
}

export async function listCopies(cwd) {
  const project = await findProject(cwd);
  if (!project?.head) return { repo: false };
  const listed = (await git(project.root, ['worktree', 'list', '--porcelain'])).split('\n').filter(l => l.startsWith('worktree ')).map(l => l.slice(9));
  const parent = path.join(path.dirname(project.root), DIR, path.basename(project.root));
  const ours = listed.filter(p => path.dirname(p) === parent && fs.existsSync(p));
  const [files, copies] = await Promise.all([dirty(project.root), Promise.all(ours.map(p => read(p, project).catch(() => null)))]);
  return { repo: true, branch: project.branch, files, copies: copies.filter(Boolean) };
}

// What a copy holds that the project's branch (`into`) doesn't have.
export async function copyState(cwd) {
  const copy = copyOf(cwd);
  const project = copy && fs.existsSync(copy.root) ? await findProject(copy.root) : null;
  if (!project) throw new HerdrError('not_found', "This agent isn't in its own copy.");
  return { ...await read(copy.root, project), into: project.branch, folder: project.root };
}

export async function removeCopy(cwd) {
  const c = await copyState(cwd);
  if (c.files || c.commits) {
    const left = [c.commits && n(c.commits, 'commit'), c.files && n(c.files, 'file')].filter(Boolean).join(' and ');
    throw new HerdrError('copy_in_use', `${left} not in ${c.into || 'the project'} yet, so the copy stays.`);
  }
  // Neither is forced, so git has the last word on both.
  await git(c.folder, ['worktree', 'remove', c.path], { timeout: 30_000 });
  if (c.branch) await tryGit(c.folder, ['branch', '-d', c.branch]);
}
