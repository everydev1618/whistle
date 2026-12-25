// Run with `npm run setup`. The steps are in src/setup.js; this is how they reach the real Mac.
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { findSessions, listAllAgents } from '../src/herdr.js';
import { setup } from '../src/setup.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// The Mac app keeps its command line tool inside itself.
const ELSEWHERE = { tailscale: ['/Applications/Tailscale.app/Contents/MacOS/Tailscale'] };
// npm puts node_modules/.bin folders on PATH; they'd end up in the plist.
const dirs = (process.env.PATH || '').split(path.delimiter).filter(d => path.isAbsolute(d) && !/node_modules|node-gyp-bin/.test(d));

function which(name) {
  if (path.isAbsolute(name)) return fs.existsSync(name) ? name : null;
  for (const p of [...dirs.map(d => path.join(d, name)), ...(ELSEWHERE[name] || [])]) {
    try { fs.accessSync(p, fs.constants.X_OK); if (fs.statSync(p).isFile()) return p; } catch { /* not here */ }
  }
  return null;
}

const start = (cmd, args, opts) => new Promise(resolve => {
  const child = spawn(cmd, args, { cwd: root, ...opts });
  let out = '';
  child.stdout?.on('data', d => { out += d; });
  child.on('error', () => resolve({ code: 127, out }));
  child.on('close', code => resolve({ code: code ?? 1, out }));
});

const sys = {
  platform: process.platform,
  home: os.homedir(),
  root,
  uid: process.getuid?.(),
  version: process.versions.node,
  execPath: process.execPath,
  env: process.env,
  which,
  exists: p => fs.existsSync(p),
  write: (p, text) => fs.writeFileSync(p, text, { mode: 0o600 }), // you may add a token to it
  say: line => console.log(line),
  run: (cmd, args) => start(cmd, args, { stdio: ['ignore', 'pipe', 'ignore'], timeout: 20_000 }),
  live: async (cmd, args) => (await start(cmd, args, { stdio: 'inherit' })).code,
  sessions: async dir => (await listAllAgents(findSessions(dir))).sessions.filter(s => s.running).map(s => s.name),
  portBusy: port => new Promise(resolve => {
    const c = net.connect({ port, host: '127.0.0.1' });
    c.on('connect', () => { c.destroy(); resolve(true); });
    c.on('error', () => resolve(false));
  }),
  fetchStatus: async url => { try { return (await fetch(url, { signal: AbortSignal.timeout(30_000) })).status; } catch { return 0; } },
  confirm: async question => {
    if (!process.stdin.isTTY) { console.log('\nNo terminal to ask in. To go ahead without asking: npm run setup -- --yes'); return false; }
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { return /^(y(es)?)?$/i.test((await rl.question(question)).trim()); } catch { return false; } finally { rl.close(); }
  },
};

process.exitCode = await setup(sys, process.argv.slice(2));
