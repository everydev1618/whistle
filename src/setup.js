// `npm run setup`: checks this Mac has what Whistle needs, writes the LaunchAgent plist,
// deploys, and puts Whistle on the tailnet. Everything is checked before anything changes,
// and running it again is safe: a plist you already have is kept as it is.
// `sys` is every touch with the outside (see scripts/setup.js), so tests can fake a Mac.
import path from 'node:path';

const LABEL = 'ai.whistle.server';
const MIN_NODE = 22;
const MODEL = 'ggml-large-v3-turbo-q5_0.bin';
const MODEL_URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${MODEL}`;
const PLACEHOLDERS = ['/Users/YOU', 'you@example.com', 'paste-token-here'];
const USAGE = `Usage: npm run setup -- [options]
  --check          only check this Mac, change nothing
  --yes            don't ask before making changes
  --user <login>   the Tailscale login to let in (default: this Mac's)`;

const xml = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const json = s => { try { return JSON.parse(s); } catch { return null; } };

export function renderPlist({ node, root, home, env }) {
  const log = xml(path.join(home, 'Library', 'Logs', 'whistle.log'));
  const vars = Object.entries(env).map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Written by \`npm run setup\`. Edit it, then \`npm run deploy\`. Settings: docs/how-it-works.md -->
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key><array><string>${xml(node)}</string><string>src/main.js</string></array>
  <key>WorkingDirectory</key><string>${xml(root)}</string>
  <key>EnvironmentVariables</key>
  <dict>
${vars}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${log}</string>
  <key>StandardErrorPath</key><string>${log}</string>
</dict>
</plist>
`;
}

// Homebrew's link outlives upgrades; the Cellar path it points to doesn't. Version managers
// (fnm, nvm) put short-lived paths on PATH, so for those use the binary that's running.
export const nodeFor = (onPath, execPath) => (['/opt/homebrew/bin/node', '/usr/local/bin/node'].includes(onPath) ? onPath : execPath);

// What the Mac's https address points at now: nothing, Whistle, or something else.
export function serveState(serve, host, port) {
  const by = serve?.Web?.[`${host}:443`]?.Handlers?.['/'];
  if (!by) return { kind: 'free' };
  if ([`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(by.Proxy)) return { kind: 'ours' };
  return { kind: 'taken', by: by.Proxy || by.Path || 'something else' };
}

// Rows of 1s and 0s (1 is black) as half blocks, always black on white so it scans in dark terminals.
export function qrText(bits) {
  const rows = bits.trim().split('\n');
  if (!rows.every(r => /^[01]+$/.test(r))) return '';
  const blank = '0'.repeat(rows[0].length + 6);
  const all = [blank, blank, ...rows.map(r => `000${r}000`), blank, blank];
  if (all.length % 2) all.push(blank);
  const out = [];
  for (let y = 0; y < all.length; y += 2) {
    const line = [...all[y]].map((top, x) => ({ 11: '█', 10: '▀', '01': '▄', '00': ' ' })[top + all[y + 1][x]]).join('');
    out.push(`\x1b[38;5;16;48;5;231m${line}\x1b[0m`);
  }
  return out.join('\n');
}

// macOS can make QR codes itself, which saves a dependency.
const QR_JXA = `ObjC.import('AppKit'); ObjC.import('CoreImage');
function run(argv) {
  const f = $.CIFilter.filterWithName('CIQRCodeGenerator');
  f.setValueForKey($(argv[0]).dataUsingEncoding($.NSUTF8StringEncoding), 'inputMessage');
  f.setValueForKey($('L'), 'inputCorrectionLevel');
  const b = $.NSBitmapImageRep.alloc.initWithCIImage(f.outputImage), n = Number(b.pixelsWide), rows = [];
  for (let y = 0; y < n; y++) { let r = ''; for (let x = 0; x < n; x++) r += b.colorAtXY(x, y).redComponent < 0.5 ? '1' : '0'; rows.push(r); }
  return rows.join('\\n');
}`;

function parseArgs(args) {
  const o = { check: false, yes: false, user: '' };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--check') o.check = true;
    else if (args[i] === '--yes') o.yes = true;
    else if (args[i] === '--user' && args[i + 1] && !args[i + 1].startsWith('-')) o.user = args[++i];
    else return null;
  }
  return o;
}

// Looks at everything and changes nothing. `stop` in the plan means setup can't go on.
async function inspect(sys, opts) {
  const lines = [];
  const plan = { lines, stop: false };
  const ok = text => lines.push(`✓ ${text}`);
  const add = (mark, text, fixes) => lines.push([`${mark} ${text}`, ...fixes.map(f => `    ${f}`)].join('\n'));
  const warn = (text, ...fixes) => add('!', text, fixes);
  const bad = (text, ...fixes) => { plan.stop = true; add('✗', text, fixes); };

  if (sys.platform !== 'darwin') { bad('Whistle runs on a Mac, next to your agents.'); return plan; }

  const file = path.join(sys.root, 'deploy', `${LABEL}.plist`);
  const installed = path.join(sys.home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  const readPlist = async p => json((await sys.run('plutil', ['-convert', 'json', '-o', '-', p])).out);
  const have = sys.exists(file) ? await readPlist(file) : null;
  const kept = sys.exists(file);

  // Node
  if (Number(sys.version.split('.')[0]) >= MIN_NODE) ok(`Node ${sys.version}`);
  else bad(`Node ${sys.version} is too old. Whistle needs Node ${MIN_NODE} or newer.`, 'brew install node');

  // The settings Whistle will run with: the plist you have, or the one we'd write.
  const env = have?.EnvironmentVariables || {
    PORT: sys.env.PORT || '7717',
    ...(sys.env.HERDR_CONFIG_DIR ? { HERDR_CONFIG_DIR: sys.env.HERDR_CONFIG_DIR } : {}),
    ...(sys.env.WHISTLE_CODE_DIR ? { WHISTLE_CODE_DIR: sys.env.WHISTLE_CODE_DIR } : {}),
    ...(sys.env.CLAUDE_CONFIG_DIR ? { WHISTLE_CLAUDE_CONFIG_DIR: sys.env.CLAUDE_CONFIG_DIR } : {}),
  };
  plan.port = Number(env.PORT || 7717);
  if (!Number.isInteger(plan.port) || plan.port < 1 || plan.port > 65535) bad(`PORT is ${env.PORT}, which is not a port number.`);

  // herdr
  const herdr = sys.which('herdr');
  if (!herdr) bad('herdr is not installed. Your agents run in it.', 'Get it from https://herdr.dev');
  else {
    const dir = env.HERDR_CONFIG_DIR || path.join(sys.home, '.config', 'herdr');
    const running = await sys.sessions(dir);
    if (running.length) ok(`herdr is running (${running.join(', ')})`);
    else warn(`herdr is not running (looked in ${dir}). Whistle will be empty until it is.`, 'Start it with: herdr');
  }

  // Claude Code
  const claude = sys.which('claude');
  if (!claude) bad('Claude Code is not installed.', 'Get it from https://claude.com/claude-code');
  else if (env.CLAUDE_CODE_OAUTH_TOKEN || (await sys.run(claude, ['auth', 'status'])).code === 0) ok('Claude Code is signed in');
  else warn('Claude Code is not signed in, so there will be no reply suggestions.', 'claude auth login');

  // Tailscale
  const tailscale = plan.tailscale = sys.which('tailscale');
  let login = '';
  if (!tailscale) bad('Tailscale is not installed, or its command line tool is not on your PATH.', 'Get it from https://tailscale.com/download, on this Mac and your phone');
  else {
    const st = json((await sys.run(tailscale, ['status', '--json'])).out);
    if (st?.BackendState !== 'Running') bad('Tailscale is not connected.', 'Open the Tailscale app and sign in, or run: tailscale up');
    else {
      plan.host = (st.Self?.DNSName || '').replace(/\.$/, '');
      login = st.User?.[st.Self?.UserID]?.LoginName || '';
      if (!plan.host || !st.CertDomains?.length) bad('HTTPS is off for your tailnet. The phone needs it for the mic and notifications.', 'Turn on MagicDNS and HTTPS Certificates at https://login.tailscale.com/admin/dns');
      else {
        ok('Tailscale is connected, with HTTPS');
        plan.serve = serveState(json((await sys.run(tailscale, ['serve', 'status', '--json'])).out), plan.host, plan.port);
        if (plan.serve.kind === 'taken') bad(`https://${plan.host} already goes to ${plan.serve.by}. Setup won't replace it.`, 'See it with: tailscale serve status', 'If you no longer need it: tailscale serve reset (this clears everything served from this Mac)');
      }
    }
  }

  // Who gets in
  if (kept) {
    const text = JSON.stringify(have);
    const left = PLACEHOLDERS.filter(p => text.includes(p));
    if (!have) bad(`${file} can't be read.`, `See what's wrong with: plutil -lint "${file}"`);
    else if (left.length) bad(`deploy/${LABEL}.plist still has example values: ${left.join(', ')}`, 'Fill them in, or delete the file and setup will write a new one.');
    else if (opts.user) bad(`--user only works for a new plist, and you already have deploy/${LABEL}.plist.`, 'Change WHISTLE_ALLOWED_USERS in it instead.');
    else {
      ok(`Keeping your settings in deploy/${LABEL}.plist`);
      if (!env.WHISTLE_ALLOWED_USERS) warn('WHISTLE_ALLOWED_USERS is not set, so anyone on your tailnet can drive your agents.', `Set it in deploy/${LABEL}.plist`);
    }
  } else {
    const other = sys.exists(installed) ? (await readPlist(installed))?.WorkingDirectory || 'somewhere else' : '';
    if (other) bad(`Whistle is already installed on this Mac, from ${other}.`, 'Run setup there, or to start over from this folder, delete:', installed);
    const user = opts.user || (login.includes('@') ? login : '');
    if (user) ok(`Only ${user} will be let in`);
    else if (login) bad("This Mac is tagged in Tailscale, so it doesn't say who you are.", 'npm run setup -- --user <your Tailscale login>');
    // launchd starts with a bare PATH, so spell out where the tools are.
    const node = nodeFor(sys.which('node'), sys.execPath);
    const dirs = [claude, herdr, sys.which('gh'), sys.which('whisper-cli'), sys.which('ffmpeg'), node].filter(Boolean).map(p => path.dirname(p));
    const PATH = [...new Set([...dirs, '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin'])].join(':');
    plan.write = { file, text: renderPlist({ node, root: sys.root, home: sys.home, env: { ...env, WHISTLE_ALLOWED_USERS: user, PATH } }) };
  }

  // A stray `npm start` would keep the port, and the LaunchAgent would never come up.
  const loaded = (await sys.run('launchctl', ['print', `gui/${sys.uid}/${LABEL}`])).code === 0;
  if (!loaded && await sys.portBusy(plan.port)) bad(`Port ${plan.port} is in use.`, 'If npm start is still running, stop it with Ctrl-C.', 'Or pick another port: PORT=7718 npm run setup');

  // Nice to have
  const code = env.WHISTLE_CODE_DIR || path.join(sys.home, 'Code');
  if (!sys.exists(code)) warn(`There is no ${code}, where New space looks for your projects.`, `Set WHISTLE_CODE_DIR${kept ? ' in the plist' : ', for example: WHISTLE_CODE_DIR=~/dev npm run setup'}`);
  if (env.WHISTLE_VOICE !== 'off') {
    const model = env.WHISTLE_WHISPER_MODEL || path.join(env.WHISTLE_STATE_DIR || path.join(sys.home, '.config', 'whistle'), 'models', MODEL);
    const tools = sys.which(env.WHISTLE_WHISPER_BIN || 'whisper-cli') && sys.which('ffmpeg');
    if (tools && sys.exists(model)) ok('Voice is ready');
    else warn("Voice is optional and won't work yet. To turn it on:",
      ...(tools ? [] : ['brew install whisper-cpp ffmpeg']),
      ...(sys.exists(model) ? [] : [`mkdir -p "${path.dirname(model)}"`, `curl -L -o "${model}" ${MODEL_URL}`]));
  }
  return plan;
}

export async function setup(sys, args = []) {
  const opts = parseArgs(args);
  if (!opts) { sys.say(USAGE); return 1; }

  sys.say('Checking this Mac\n');
  const plan = await inspect(sys, opts);
  for (const l of plan.lines) sys.say(l);
  if (plan.stop) { sys.say('\nNothing was changed. Fix what is marked ✗, then run npm run setup again.'); return 1; }

  const url = `https://${plan.host}`;
  const install = !sys.exists(path.join(sys.root, 'node_modules'));
  sys.say(`\n${opts.check ? 'Ready. npm run setup will' : 'Setup will'}:`);
  if (install) sys.say('  - run npm install');
  if (plan.write) sys.say(`  - write deploy/${LABEL}.plist`);
  sys.say('  - test Whistle, then start it now and at every login');
  if (plan.serve.kind === 'free') sys.say(`  - serve it at ${url}, on your tailnet only`);
  if (opts.check) return 0;
  if (!opts.yes && !await sys.confirm('\nGo ahead? [Y/n] ')) { sys.say('Nothing was changed.'); return 1; }

  if (install && await sys.live('npm', ['install'])) { sys.say('\n✗ npm install failed. Whistle was not installed.'); return 1; }
  if (plan.write) sys.write(plan.write.file, plan.write.text);
  if (await sys.live('sh', ['scripts/deploy.sh'])) { sys.say('\n✗ Whistle did not start; the reason is above. Then run npm run setup again.'); return 1; }
  if (plan.serve.kind === 'free' && await sys.live(plan.tailscale, ['serve', '--bg', String(plan.port)])) {
    sys.say('\n✗ Whistle is running, but tailscale serve failed, so your phone can\'t reach it yet. Then run npm run setup again.');
    return 1;
  }

  // The first visit can be slow, while Tailscale gets the certificate.
  const status = await sys.fetchStatus(url);
  if (status === 403) {
    sys.say(`\n✗ ${url} works, but Whistle turned this Mac's Tailscale login away.\n    Check WHISTLE_ALLOWED_USERS in deploy/${LABEL}.plist, then: npm run deploy`);
    return 1;
  }
  if (status !== 200) sys.say(`\n! Whistle is running, but ${url} didn't answer from this Mac yet. A new certificate can take a minute. Try it on your phone.`);

  const qr = await sys.run('osascript', ['-l', 'JavaScript', '-e', QR_JXA, url]);
  if (qr.code === 0) sys.say(`\n${qrText(qr.out)}`);
  sys.say(`
${status === 200 ? '✓ Whistle is ready. ' : ''}On your phone, with Tailscale connected:
  1. Open ${url} in Safari
  2. Share → Add to Home Screen, then open it from there
  3. Tap the bell to hear when an agent needs you`);
  return 0;
}
