import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stripVTControlCharacters } from 'node:util';
import { renderPlist, nodeFor, qrText, serveState, setup } from '../src/setup.js';

const HOME = '/Users/sam';
const ROOT = '/Users/sam/Code/whistle';
const PLIST = `${ROOT}/deploy/ai.whistle.server.plist`;
const INSTALLED = `${HOME}/Library/LaunchAgents/ai.whistle.server.plist`;
const MODEL = `${HOME}/.config/whistle/models/ggml-large-v3-turbo-q5_0.bin`;
const HOST = 'my-mac.tail1234.ts.net';
const tsStatus = (over = {}) => ({ BackendState: 'Running', CertDomains: [HOST], Self: { DNSName: `${HOST}.`, UserID: 7 }, User: { 7: { LoginName: 'sam@example.com' } }, ...over });
const serving = proxy => ({ Web: { [`${HOST}:443`]: { Handlers: { '/': { Proxy: proxy } } } } });

// A Mac with everything in place and Whistle not installed yet. Override what a test is about.
function mac(over = {}) {
  const files = new Map([[`${HOME}/.config/herdr/herdr.sock`, ''], [`${HOME}/Code`, ''], [`${ROOT}/node_modules`, ''], [MODEL, ''], ...Object.entries(over.files || {})]);
  for (const f of over.missing || []) files.delete(f);
  const bins = { node: '/opt/homebrew/bin/node', herdr: '/opt/homebrew/bin/herdr', claude: `${HOME}/.local/bin/claude`, tailscale: '/usr/local/bin/tailscale', 'whisper-cli': '/opt/homebrew/bin/whisper-cli', ffmpeg: '/opt/homebrew/bin/ffmpeg', ...over.bins };
  const said = [], live = [];
  let serve = over.serve || {};
  const sys = {
    platform: 'darwin', home: HOME, root: ROOT, uid: 501, version: '22.1.0', execPath: '/opt/homebrew/Cellar/node/22.1.0/bin/node', env: {},
    which: n => bins[n] || null,
    exists: p => files.has(p),
    write: (p, text) => files.set(p, text),
    say: line => said.push(line),
    confirm: async () => true,
    sessions: async dir => (files.has(`${dir}/herdr.sock`) ? ['default'] : []),
    portBusy: async () => false,
    fetchStatus: async () => 200,
    run: async (cmd, args) => {
      const line = [path.basename(cmd), ...args].join(' ');
      if (line === 'tailscale status --json') return { code: 0, out: JSON.stringify(over.status || tsStatus()) };
      if (line === 'tailscale serve status --json') return { code: 0, out: JSON.stringify(serve) };
      if (line === 'claude auth status') return { code: over.signedOut ? 1 : 0, out: '' };
      if (line.startsWith('launchctl print')) return { code: over.loaded ? 0 : 113, out: '' };
      if (line.startsWith('plutil')) return { code: 0, out: files.get(args.at(-1)) };
      if (cmd === 'osascript') return { code: 1, out: '' };
      throw new Error(`unexpected: ${line}`);
    },
    live: async (cmd, args) => {
      live.push([path.basename(cmd), ...args].join(' '));
      if (args[0] === 'serve') serve = serving('http://127.0.0.1:7717');
      return over.fail === live.at(-1) ? 1 : 0;
    },
    ...over.sys,
  };
  return { sys, files, live, text: () => said.join('\n') };
}
const DEPLOY = 'sh scripts/deploy.sh';
const SERVE = 'tailscale serve --bg 7717';
const existing = (env = {}) => JSON.stringify({ WorkingDirectory: ROOT, EnvironmentVariables: { PORT: '7717', WHISTLE_ALLOWED_USERS: 'sam@example.com', ...env } });

test('a fresh Mac gets a filled-in plist, a deploy, tailscale serve and the phone address', async () => {
  const m = mac();
  assert.equal(await setup(m.sys), 0);
  const plist = m.files.get(PLIST);
  assert.match(plist, /<key>WHISTLE_ALLOWED_USERS<\/key><string>sam@example\.com<\/string>/);
  assert.match(plist, /<key>WorkingDirectory<\/key><string>\/Users\/sam\/Code\/whistle<\/string>/);
  assert.match(plist, /\/Users\/sam\/\.local\/bin/);
  assert.doesNotMatch(plist, /YOU|paste-token|YourOrg/);
  assert.deepEqual(m.live, [DEPLOY, SERVE]);
  assert.match(m.text(), new RegExp(`https://${HOST}`));
});

test('--check reports and changes nothing', async () => {
  const m = mac();
  const before = m.files.size;
  assert.equal(await setup(m.sys, ['--check']), 0);
  assert.deepEqual(m.live, []);
  assert.equal(m.files.size, before);
});

test('saying no changes nothing', async () => {
  const m = mac({ sys: { confirm: async () => false } });
  assert.equal(await setup(m.sys), 1);
  assert.deepEqual(m.live, []);
  assert.ok(!m.files.has(PLIST));
});

test('--yes does not ask', async () => {
  const m = mac({ sys: { confirm: async () => assert.fail('asked') } });
  assert.equal(await setup(m.sys, ['--yes']), 0);
});

test('an unknown option stops instead of installing', async () => {
  const m = mac();
  assert.equal(await setup(m.sys, ['--chekc']), 1);
  assert.deepEqual(m.live, []);
});

test('everything missing is listed at once, each with its fix, before anything changes', async () => {
  const m = mac({ bins: { herdr: null, claude: null, tailscale: null } });
  assert.equal(await setup(m.sys), 1);
  assert.match(m.text(), /herdr\.dev/);
  assert.match(m.text(), /claude\.com\/claude-code/);
  assert.match(m.text(), /tailscale\.com/);
  assert.deepEqual(m.live, []);
  assert.ok(!m.files.has(PLIST));
});

test('an old Node, a signed-out Tailscale and HTTPS turned off each stop setup', async () => {
  for (const [over, says] of [
    [{ sys: { version: '20.9.0' } }, /Node 22/],
    [{ status: tsStatus({ BackendState: 'NeedsLogin' }) }, /tailscale up/],
    [{ status: tsStatus({ CertDomains: null }) }, /admin\/dns/],
    [{ sys: { platform: 'linux' } }, /Mac/],
  ]) {
    const m = mac(over);
    assert.equal(await setup(m.sys), 1);
    assert.match(m.text(), says);
    assert.deepEqual(m.live, []);
  }
});

test('missing voice tools, a stopped herdr and a signed-out Claude only warn', async () => {
  const m = mac({ bins: { 'whisper-cli': null }, missing: [MODEL, `${HOME}/.config/herdr/herdr.sock`], signedOut: true });
  assert.equal(await setup(m.sys), 0);
  assert.match(m.text(), /brew install whisper-cpp/);
  assert.match(m.text(), /curl -L/);
  assert.match(m.text(), /herdr is not running/);
  assert.match(m.text(), /claude auth login/);
  assert.deepEqual(m.live, [DEPLOY, SERVE]);
});

test('a named herdr session counts as running', async () => {
  const m = mac({ missing: [`${HOME}/.config/herdr/herdr.sock`], sys: { sessions: async () => ['work'] } });
  await setup(m.sys, ['--check']);
  assert.doesNotMatch(m.text(), /herdr is not running/);
});

test('a tagged Mac has no login of its own, so setup asks for --user', async () => {
  const status = tsStatus({ User: { 7: { LoginName: 'tagged-devices' } } });
  const m = mac({ status });
  assert.equal(await setup(m.sys), 1);
  assert.match(m.text(), /--user/);
  const n = mac({ status });
  assert.equal(await setup(n.sys, ['--user', 'sam@example.com']), 0);
  assert.match(n.files.get(PLIST), /sam@example\.com/);
});

test('an existing plist is kept as it is', async () => {
  const kept = existing({ CLAUDE_CODE_OAUTH_TOKEN: 'secret' });
  const m = mac({ files: { [PLIST]: kept }, loaded: true, serve: serving('http://127.0.0.1:7717'), sys: { portBusy: async () => true } });
  assert.equal(await setup(m.sys), 0);
  assert.equal(m.files.get(PLIST), kept);
  assert.deepEqual(m.live, [DEPLOY]); // already served
  assert.doesNotMatch(m.text(), /secret/);
});

test('--user does not quietly do nothing when there is already a plist', async () => {
  const m = mac({ files: { [PLIST]: existing() } });
  assert.equal(await setup(m.sys, ['--user', 'kim@example.com']), 1);
  assert.match(m.text(), /WHISTLE_ALLOWED_USERS/);
  assert.deepEqual(m.live, []);
});

test('an existing plist with example values left in stops setup', async () => {
  const m = mac({ files: { [PLIST]: existing({ CLAUDE_CODE_OAUTH_TOKEN: 'paste-token-here' }) } });
  assert.equal(await setup(m.sys), 1);
  assert.match(m.text(), /paste-token-here/);
  assert.deepEqual(m.live, []);
});

test('an existing plist that lets anyone in gets a warning', async () => {
  const m = mac({ files: { [PLIST]: existing({ WHISTLE_ALLOWED_USERS: '' }) } });
  await setup(m.sys, ['--check']);
  assert.match(m.text(), /anyone on your tailnet/);
});

test('an install from another folder is not replaced', async () => {
  const m = mac({ files: { [INSTALLED]: JSON.stringify({ WorkingDirectory: '/Users/sam/old/whistle' }) } });
  assert.equal(await setup(m.sys), 1);
  assert.match(m.text(), /\/Users\/sam\/old\/whistle/);
  assert.deepEqual(m.live, []);
});

test('a port someone else is using (say, npm start) stops setup', async () => {
  const m = mac({ sys: { portBusy: async () => true } });
  assert.equal(await setup(m.sys), 1);
  assert.match(m.text(), /7717/);
  assert.match(m.text(), /npm start/);
});

test('something else already served at the Mac address is left alone', async () => {
  const m = mac({ serve: serving('http://127.0.0.1:3000') });
  assert.equal(await setup(m.sys), 1);
  assert.match(m.text(), /127\.0\.0\.1:3000/);
  assert.deepEqual(m.live, []);
});

test('npm install runs first when its tools are missing', async () => {
  const m = mac({ missing: [`${ROOT}/node_modules`] });
  assert.equal(await setup(m.sys), 0);
  assert.deepEqual(m.live, ['npm install', DEPLOY, SERVE]);
});

test('a failed deploy stops before the phone address is opened up', async () => {
  const m = mac({ fail: DEPLOY });
  assert.equal(await setup(m.sys), 1);
  assert.deepEqual(m.live, [DEPLOY]);
});

test('a 403 over the phone address says which setting to fix', async () => {
  const m = mac({ sys: { fetchStatus: async () => 403 } });
  assert.equal(await setup(m.sys), 1);
  assert.match(m.text(), /WHISTLE_ALLOWED_USERS/);
});

test('PORT, HERDR_CONFIG_DIR, WHISTLE_CODE_DIR and CLAUDE_CONFIG_DIR carry over into the plist', async () => {
  const m = mac({ files: { '/x/herdr/herdr.sock': '', '/x/dev': '' }, sys: { env: { PORT: '7800', HERDR_CONFIG_DIR: '/x/herdr', WHISTLE_CODE_DIR: '/x/dev', CLAUDE_CONFIG_DIR: '/x/claude' }, fetchStatus: async () => 200 } });
  await setup(m.sys);
  const plist = m.files.get(PLIST);
  for (const [k, v] of [['PORT', '7800'], ['HERDR_CONFIG_DIR', '/x/herdr'], ['WHISTLE_CODE_DIR', '/x/dev'], ['WHISTLE_CLAUDE_CONFIG_DIR', '/x/claude']]) assert.ok(plist.includes(`<key>${k}</key><string>${v}</string>`), k);
  assert.ok(m.live.includes('tailscale serve --bg 7800'));
});

test('the plist is one macOS can read, even with odd characters in a path', { skip: process.platform !== 'darwin' }, () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-setup-')), 'a.plist');
  fs.writeFileSync(file, renderPlist({ node: '/n/node', root: '/Users/sam/R&D <x>', home: HOME, env: { PORT: '7717' } }));
  const j = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' }));
  assert.equal(j.WorkingDirectory, '/Users/sam/R&D <x>');
  assert.deepEqual(j.ProgramArguments, ['/n/node', 'src/main.js']);
  assert.equal(j.Label, 'ai.whistle.server');
  assert.equal(j.KeepAlive, true);
});

test('Node is the Homebrew link, which survives upgrades, or else the one running', () => {
  assert.equal(nodeFor('/opt/homebrew/bin/node', '/opt/homebrew/Cellar/node/22.1.0/bin/node'), '/opt/homebrew/bin/node');
  assert.equal(nodeFor('/run/fnm_multishells/1/bin/node', '/Users/sam/.fnm/v22/bin/node'), '/Users/sam/.fnm/v22/bin/node');
  assert.equal(nodeFor(null, '/x/node'), '/x/node');
});

test('serveState tells free, ours and taken apart', () => {
  assert.equal(serveState({}, HOST, 7717).kind, 'free');
  assert.equal(serveState(null, HOST, 7717).kind, 'free');
  assert.equal(serveState(serving('http://127.0.0.1:7717'), HOST, 7717).kind, 'ours');
  assert.equal(serveState(serving('http://localhost:7717'), HOST, 7717).kind, 'ours');
  assert.deepEqual(serveState(serving('http://127.0.0.1:77170'), HOST, 7717), { kind: 'taken', by: 'http://127.0.0.1:77170' });
});

test('the QR code is drawn two rows to a line, black on white, with a quiet edge', () => {
  const plain = stripVTControlCharacters(qrText('10\n01\n')).split('\n');
  assert.deepEqual(plain, ['        ', '   ▀▄   ', '        ']);
  assert.equal(qrText('nonsense'), '');
});
