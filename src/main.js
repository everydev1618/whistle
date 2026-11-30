import os from 'node:os';
import path from 'node:path';
import { Hub } from './hub.js';
import { findSessions } from './herdr.js';
import { createServer, exposureError } from './server.js';
import { findClaudeDirs } from './claude.js';
import { loadVocab } from './vocab.js';
import { NextSteps, runClaude } from './nextsteps.js';
import { Prefs } from './prefs.js';
import { Marks } from './marks.js';
import { Queue } from './queue.js';
import { Uploads } from './uploads.js';
import { Folders, foldersFromEnv } from './folders.js';
import { Transcriber } from './transcribe.js';
import { Router, ROUTE_SYSTEM, ROUTE_SCHEMA } from './route.js';
import { Notifier } from './notify.js';

const home = os.homedir();
const herdrDir = process.env.HERDR_CONFIG_DIR || path.join(home, '.config', 'herdr');
const claudeDir = process.env.WHISTLE_CLAUDE_DIRS ? process.env.WHISTLE_CLAUDE_DIRS.split(',') : findClaudeDirs(home);
const port = Number(process.env.PORT || 7717);
const host = process.env.HOST || '127.0.0.1';
const exposure = exposureError({ host, allowRemote: process.env.WHISTLE_ALLOW_REMOTE === '1' });
if (exposure) { console.error(exposure); process.exit(1); }
const stateDir = process.env.WHISTLE_STATE_DIR || path.join(home, '.config', 'whistle');
// New spaces live under ~/Code; see foldersFromEnv for more folders and per-owner clone folders.
const codeRoot = process.env.WHISTLE_CODE_DIR || path.join(home, 'Code');
const folders = new Folders({ root: codeRoot, ...foldersFromEnv(process.env, codeRoot) });
const allowedUsers = (process.env.WHISTLE_ALLOWED_USERS || '').split(',').map(s => s.trim()).filter(Boolean);

// Next-step buttons from Haiku via the `claude` CLI. WHISTLE_NEXT_STEPS=off turns them off.
const nextSteps = process.env.WHISTLE_NEXT_STEPS === 'off' ? null : new NextSteps({
  file: path.join(stateDir, 'nextsteps.json'),
  run: prompt => runClaude(prompt, { bin: process.env.WHISTLE_CLAUDE_BIN || 'claude', configDir: process.env.WHISTLE_CLAUDE_CONFIG_DIR }),
});

// Hold-to-talk runs whisper.cpp here. WHISTLE_VOICE=off turns it off.
const transcriber = process.env.WHISTLE_VOICE === 'off' ? null : new Transcriber({
  model: process.env.WHISTLE_WHISPER_MODEL || path.join(stateDir, 'models', 'ggml-large-v3-turbo-q5_0.bin'),
  whisper: process.env.WHISTLE_WHISPER_BIN || 'whisper-cli',
});

const hub = new Hub({ sessions: () => findSessions(herdrDir), claudeDir, vocab: loadVocab(claudeDir), nextSteps, queue: new Queue(path.join(stateDir, 'queue.json')) });
setInterval(() => { hub.vocab = loadVocab(claudeDir); }, 10 * 60 * 1000).unref();
hub.start();

// Push notifications when an agent asks you something or finishes. WHISTLE_PUSH=off turns them off.
const notifier = process.env.WHISTLE_PUSH === 'off' ? null : new Notifier({
  file: path.join(stateDir, 'push.json'),
  keys: Notifier.loadKeys(path.join(stateDir, 'vapid.json')),
  subject: process.env.WHISTLE_PUSH_SUBJECT || 'https://github.com/everydev1618/whistle',
});
if (notifier) hub.on('change', ev => { notifier.observe(ev).catch(e => console.error('push failed:', e.message)); });

// The home-screen mic asks Haiku where what you said should go. Off with voice or next steps.
const router = !transcriber || process.env.WHISTLE_NEXT_STEPS === 'off' ? null : new Router({
  hub, folders,
  run: prompt => runClaude(prompt, { bin: process.env.WHISTLE_CLAUDE_BIN || 'claude', configDir: process.env.WHISTLE_CLAUDE_CONFIG_DIR, system: ROUTE_SYSTEM, schema: ROUTE_SCHEMA, timeoutMs: 30000 }),
});

createServer({ hub, folders, allowedUsers, prefs: new Prefs(path.join(stateDir, 'prefs.json')), marks: new Marks(path.join(stateDir, 'marks.json')), uploads: new Uploads(path.join(stateDir, 'uploads')), transcriber, router, notifier }).listen(port, host, () => {
  console.log(`whistle on http://${host}:${port}  herdr=${herdrDir}  claude=${claudeDir}  users=${allowedUsers.join(',') || 'any'}  next-steps=${nextSteps ? 'on' : 'off'}  push=${notifier ? 'on' : 'off'}`);
});
