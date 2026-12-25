// Files an answer mentions that are really on this Mac, so the phone can open them,
// and reading one to show it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { HerdrError } from './herdr.js';
import { mentions } from '../public/md.js';

const MAX_BYTES = 25 * 1024 * 1024;
const LINE = /(?::\d+(?:[-:]\d+)*|#L\d+(?:-L?\d+)?)$/; // src/a.js:12, src/a.js#L12

const isFile = p => { try { return fs.statSync(p).isFile(); } catch { return false; } };

function repoRoot(dir) {
  for (let d = dir; d; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.git'))) return d;
    if (d === path.dirname(d)) return null;
  }
  return null;
}

// For each turn, { what the answer says: the file's full path }. Only files that exist,
// so nothing links to a dead end. A bare name goes to the file the agent changed.
export function findDocs(turns, { cwd }) {
  const roots = [...new Set([cwd, cwd && repoRoot(cwd)].filter(Boolean))];
  const everChanged = new Set(turns.flatMap(t => Object.keys(t.files || {})));
  const known = new Map();
  const there = p => { if (!known.has(p)) known.set(p, isFile(p)); return known.get(p); };

  const find = (said, changed) => {
    const p = said.replace(LINE, '').replace(/^~(?=\/)/, os.homedir());
    if (path.isAbsolute(p)) return there(p) ? path.normalize(p) : null;
    const rel = path.normalize(p);
    for (const set of [changed, everChanged]) {
      const fits = [...set].filter(f => f.endsWith(`/${rel}`) && there(f));
      if (fits.length === 1) return fits[0];
    }
    return roots.map(r => path.resolve(r, rel)).find(there) ?? null;
  };

  return turns.map(t => {
    const docs = {};
    for (const said of mentions(t.answer)) {
      if (said.length > 1000 || said.includes('://') || said.includes('\0') || !/\/|\.\w{1,8}(?:[:#]|$)/.test(said)) continue;
      const file = find(said, new Set(Object.keys(t.files || {})));
      if (file) docs[said] = file;
    }
    return docs;
  });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

export function readDoc(file) {
  let stat;
  try { stat = fs.statSync(file); } catch { /* gone */ }
  if (!stat?.isFile()) throw new HerdrError('not_found', `${path.basename(file)} isn't there any more.`);
  if (stat.size > MAX_BYTES) throw new HerdrError('bad_doc', `${path.basename(file)} is too big to open here.`);
  let body;
  try { body = fs.readFileSync(file); } catch (e) { throw new HerdrError('bad_doc', `Couldn't read ${path.basename(file)}: ${e.code}`); }
  const type = TYPES[path.extname(file).toLowerCase()];
  if (!type && body.subarray(0, 8000).includes(0)) throw new HerdrError('bad_doc', `Whistle can't show this kind of file.`);
  return { type: type || 'text/plain; charset=utf-8', body };
}
