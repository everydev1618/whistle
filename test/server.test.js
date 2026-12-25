import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { EventEmitter } from 'node:events';
import { createServer, exposureError, appVersion } from '../src/server.js';
import { HerdrError } from '../src/herdr.js';

class FakeHub extends EventEmitter {
  sent = [];
  agents() { return [{ id: 'default/w1:p1', status: 'done', title: 'Slider' }]; }
  async detail(id) {
    if (id !== 'default/w1:p1') return null;
    return { agent: this.agents()[0], transcript: { title: 'Slider', turns: [], pending: null } };
  }
  async prompt(id, text) {
    if (text === 'blocked') throw new HerdrError('agent_blocked', 'agent is waiting on a question');
    if (text === 'menu') throw new HerdrError('menu_open', 'Claude has a menu open in that tab');
    this.sent.push(['prompt', id, text]);
  }
  async keys(id, keys) { this.sent.push(['keys', id, keys]); }
  async rename(id, name) {
    if (id !== 'default/w1:p1') throw new HerdrError('not_found', 'no agent');
    this.sent.push(['rename', id, name]);
  }
  async closeAgent(id, opts) {
    if (id !== 'default/w1:p1') throw new HerdrError('not_found', 'no agent');
    this.sent.push(['closeAgent', id, ...(opts?.removeCopy ? ['removeCopy'] : [])]);
    return opts?.removeCopy ? { removed: true } : {};
  }
  async copies(spaceId) { return { repo: true, branch: 'main', files: 0, copies: [], spaceId }; }
  async copyState(id) {
    if (id !== 'default/w1:p1') throw new HerdrError('not_found', 'no agent');
    return { name: 'x', others: 0 };
  }
  enqueue(id, text) {
    if (id !== 'default/w1:p1') throw new HerdrError('not_found', 'no agent');
    if (!text.trim()) throw new HerdrError('bad_queue', 'message is empty');
    this.sent.push(['queue', id, text]);
    return { id: 'q1', text, at: 't' };
  }
  unqueue(id, itemId) { return id === 'default/w1:p1' && itemId === 'q1'; }
  spaces() { return [{ id: 'default/w1', label: 'proj' }]; }
  async newSpace(opts) {
    if (opts.cwd === '/nope') throw new HerdrError('bad_folder', 'no such folder');
    this.sent.push(['space', opts]);
    return { spaceId: 'default/w5', id: 'default/w5:p1' };
  }
  async closeSpace(spaceId) {
    if (spaceId !== 'default/w1') throw new HerdrError('not_found', 'no space');
    this.sent.push(['close', spaceId]);
  }
  async newAgent(spaceId, opts) {
    if (spaceId !== 'default/w1') throw new HerdrError('not_found', 'no space');
    if (opts.prompt === 'slow') throw new HerdrError('agent_not_ready', 'still starting');
    this.sent.push(['new', spaceId, opts]);
    return { id: 'default/w1:p9' };
  }
}

class FakeFolders {
  made = [];
  list() { return [{ name: 'whistle', path: '/code/whistle', git: true, mtime: 1 }]; }
  async repos() { return [{ full: 'me/hop', name: 'hop', owner: 'me', description: '', private: false, pushedAt: 't', local: null }]; }
  async create(name) { if (name === 'taken') throw new HerdrError('bad_folder', 'already there'); this.made.push(['create', name]); return `/code/${name}`; }
  async clone(full) { this.made.push(['clone', full]); return `/code/${full.split('/')[1]}`; }
}

let hub, folders, server, base;
before(async () => {
  hub = new FakeHub();
  folders = new FakeFolders();
  server = createServer({ hub, folders, allowedUsers: [], log: () => {} });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

const post = (p, body, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });

test('GET /api/agents lists agents', async () => {
  const r = await fetch(base + '/api/agents');
  assert.equal(r.status, 200);
  assert.deepEqual((await r.json()).agents.map(a => a.id), ['default/w1:p1']);
});

test('GET /api/agents/:id returns the transcript, 404 for unknown', async () => {
  const r = await fetch(base + '/api/agents/' + encodeURIComponent('default/w1:p1'));
  assert.equal((await r.json()).transcript.title, 'Slider');
  assert.equal((await fetch(base + '/api/agents/' + encodeURIComponent('nope/w9:p9'))).status, 404);
});

test('POST prompt sends text to the agent', async () => {
  const r = await post('/api/agents/' + encodeURIComponent('default/w1:p1') + '/prompt', { text: 'push it' });
  assert.equal(r.status, 202);
  assert.deepEqual(hub.sent.at(-1), ['prompt', 'default/w1:p1', 'push it']);
});

test('POST prompt rejects empty text and maps a blocked agent to 409', async () => {
  assert.equal((await post('/api/agents/' + encodeURIComponent('default/w1:p1') + '/prompt', { text: '  ' })).status, 400);
  const r = await post('/api/agents/' + encodeURIComponent('default/w1:p1') + '/prompt', { text: 'blocked' });
  assert.equal(r.status, 409);
  assert.equal((await r.json()).error.code, 'agent_blocked');
  const m = await post('/api/agents/' + encodeURIComponent('default/w1:p1') + '/prompt', { text: 'menu' });
  assert.equal(m.status, 409);
  assert.equal((await m.json()).error.code, 'menu_open');
});

test('POST keys sends key presses', async () => {
  const r = await post('/api/agents/' + encodeURIComponent('default/w1:p1') + '/keys', { keys: ['esc'] });
  assert.equal(r.status, 202);
  assert.deepEqual(hub.sent.at(-1), ['keys', 'default/w1:p1', ['esc']]);
});

test('GET /api/events streams a snapshot, then changes', async () => {
  const ctrl = new AbortController();
  const r = await fetch(base + '/api/events', { signal: ctrl.signal });
  assert.equal(r.headers.get('content-type'), 'text/event-stream');
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let text = '';
  const readUntil = async (s) => { while (!text.includes(s)) text += dec.decode((await reader.read()).value); };
  await readUntil('event: snapshot');
  hub.emit('change', { type: 'changed', agent: { id: 'default/w1:p1', status: 'working' }, from: 'done' });
  await readUntil('event: change');
  assert.match(text, /"status":"working"/);
  ctrl.abort();
});

test('only allowed tailnet users get in when a list is set', async t => {
  const locked = createServer({ hub, allowedUsers: ['alice@github'] });
  t.after(() => locked.close()); // even if a check fails, or the run hangs on it
  await new Promise(r => locked.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${locked.address().port}/api/agents`;
  assert.equal((await fetch(url)).status, 403);
  assert.equal((await fetch(url, { headers: { 'tailscale-user-login': 'someone@else' } })).status, 403);
  assert.equal((await fetch(url, { headers: { 'tailscale-user-login': 'alice@github' } })).status, 200);
  // Deploy checks this without being anyone, so it gives away the app version and nothing else.
  const health = await fetch(new URL('/api/health', url));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true, version: appVersion() });
  assert.equal((await fetch(new URL('/api/health', url), { method: 'POST' })).status, 403);
  assert.equal((await fetch(new URL('/', url))).status, 403, 'the page itself still needs a login');
});

test('POST queue holds a message for later, DELETE cancels it', async () => {
  const p = '/api/agents/' + encodeURIComponent('default/w1:p1') + '/queue';
  let r = await post(p, { text: 'push it' });
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { id: 'q1', text: 'push it', at: 't' });
  assert.deepEqual(hub.sent.at(-1), ['queue', 'default/w1:p1', 'push it']);
  assert.equal((await post(p, { text: ' ' })).status, 400);
  assert.equal((await post(p, { text: 5 })).status, 400);
  assert.equal((await post('/api/agents/' + encodeURIComponent('nope/w9:p9') + '/queue', { text: 'x' })).status, 404);
  assert.equal((await fetch(base + p + '/q1', { method: 'DELETE' })).status, 200);
  assert.equal((await fetch(base + p + '/zz', { method: 'DELETE' })).status, 404);
});

test('app files tell browsers to check for a newer version every time', async () => {
  const r = await fetch(base + '/app.js');
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
});

test('the app version is a fingerprint of the app files, and changes when one changes', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { appVersion } = await import('../src/server.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-ver-'));
  fs.mkdirSync(path.join(dir, 'sub'));
  fs.writeFileSync(path.join(dir, 'app.js'), 'one');
  fs.writeFileSync(path.join(dir, 'sub', 'x.css'), 'a');
  const v1 = appVersion(dir);
  assert.match(v1, /^[0-9a-f]{12}$/);
  assert.equal(appVersion(dir), v1);
  fs.writeFileSync(path.join(dir, 'sub', 'x.css'), 'b');
  assert.notEqual(appVersion(dir), v1);
});

test('the event stream and agent list carry the app version', async () => {
  const r = await fetch(base + '/api/agents');
  assert.match((await r.json()).version, /^[0-9a-f]{12}$/);
  const ctrl = new AbortController();
  const res = await fetch(base + '/api/events', { signal: ctrl.signal });
  const reader = res.body.getReader();
  let text = '';
  while (!text.includes('\n\n')) text += new TextDecoder().decode((await reader.read()).value);
  ctrl.abort();
  const data = JSON.parse(text.split('\n').find(l => l.startsWith('data: ')).slice(6));
  assert.match(data.version, /^[0-9a-f]{12}$/);
});

test('every prompt, key press and queued message is logged with the agent and who sent it', async () => {
  const lines = [];
  const s = createServer({ hub, allowedUsers: [], log: l => lines.push(l) });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const b = `http://127.0.0.1:${s.address().port}/api/agents/` + encodeURIComponent('default/w1:p1');
  const h = { 'content-type': 'application/json', 'tailscale-user-login': 'me@x.com' };
  try {
    await fetch(b + '/prompt', { method: 'POST', headers: h, body: JSON.stringify({ text: '/clear' }) });
    await fetch(b + '/keys', { method: 'POST', headers: h, body: JSON.stringify({ keys: ['esc'] }) });
    await fetch(b + '/queue', { method: 'POST', headers: h, body: JSON.stringify({ text: 'push it' }) });
  } finally { s.close(); }
  assert.deepEqual(lines, [
    'me@x.com → default/w1:p1 prompt "/clear"',
    'me@x.com → default/w1:p1 keys esc',
    'me@x.com → default/w1:p1 queue "push it"',
  ]);
});

test('a failed launch is logged with who tried and why', async () => {
  const lines = [];
  const s = createServer({ hub, allowedUsers: [], log: l => lines.push(l) });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}/api/spaces/` + encodeURIComponent('default/w1') + '/agents';
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', 'tailscale-user-login': 'me@x.com' }, body: JSON.stringify({ prompt: 'slow' }) });
    assert.equal(r.status, 409);
  } finally { s.close(); }
  assert.deepEqual(lines, ['me@x.com POST /api/spaces/default%2Fw1/agents failed: agent_not_ready still starting']);
});

test('POST /api/uploads saves an image and returns its path on this Mac', async () => {
  const saved = [];
  const uploads = { save: (buf, type) => { if (type === 'image/heic') throw new HerdrError('bad_image', 'no heic'); saved.push([buf.toString(), type]); return '/state/uploads/s.png'; } };
  const s = createServer({ hub, allowedUsers: [], uploads, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}/api/uploads`;
  try {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'img' });
    assert.equal(r.status, 201);
    assert.deepEqual(await r.json(), { path: '/state/uploads/s.png' });
    assert.deepEqual(saved, [['img', 'image/png']]);
    assert.equal((await fetch(url, { method: 'POST', headers: { 'content-type': 'image/heic' }, body: 'x' })).status, 400);
  } finally { s.close(); }
});

test('an upload cut off partway is one line in the log', async () => {
  let logged;
  const line = new Promise(r => { logged = r; });
  const s = createServer({ hub, allowedUsers: [], uploads: { save: () => assert.fail('saved half an image') }, log: logged });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  try {
    const conn = net.connect(s.address().port, '127.0.0.1');
    conn.write('POST /api/uploads HTTP/1.1\r\nhost: x\r\ncontent-type: image/png\r\ncontent-length: 100\r\n\r\nhalf');
    setTimeout(() => conn.destroy(), 50);
    assert.equal(await line, 'local POST /api/uploads cut off before it all arrived');
  } finally { s.close(); }
});

test('GET /api/uploads/:name shows a screenshot, or 404 once it is cleared out', async () => {
  const uploads = { read: name => (name === 's.png' ? { type: 'image/png', body: Buffer.from('img') } : null) };
  const s = createServer({ hub, allowedUsers: [], uploads, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${s.address().port}/api/uploads/`;
  try {
    const r = await fetch(url + 's.png');
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/png');
    assert.match(r.headers.get('cache-control'), /private.*immutable/);
    assert.equal(await r.text(), 'img');
    assert.equal((await fetch(url + 'gone.png')).status, 404);
  } finally { s.close(); }
});

test('the agent list and event stream carry the spaces', async () => {
  assert.deepEqual((await (await fetch(base + '/api/agents')).json()).spaces, [{ id: 'default/w1', label: 'proj' }]);
});

test('POST /api/spaces/:id/agents starts a new agent in that space', async () => {
  const p = '/api/spaces/' + encodeURIComponent('default/w1') + '/agents';
  const r = await post(p, { label: 'Pricing', prompt: 'go' });
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { id: 'default/w1:p9' });
  assert.deepEqual(hub.sent.at(-1), ['new', 'default/w1', { label: 'Pricing', prompt: 'go' }]);
  assert.equal((await post(p, { label: 5 })).status, 400);
  assert.equal((await post('/api/spaces/' + encodeURIComponent('default/w7') + '/agents', {})).status, 404);
  assert.equal((await post(p, { prompt: 'slow' })).status, 409);
});

test('POST /api/spaces makes a new space', async () => {
  const r = await post('/api/spaces', { session: 'default', label: 'Pricing', cwd: '/code/x', prompt: 'go' });
  assert.equal(r.status, 201);
  assert.deepEqual(await r.json(), { spaceId: 'default/w5', id: 'default/w5:p1' });
  assert.deepEqual(hub.sent.at(-1), ['space', { session: 'default', label: 'Pricing', cwd: '/code/x', prompt: 'go' }]);
  assert.equal((await post('/api/spaces', { cwd: 5 })).status, 400);
  assert.equal((await post('/api/spaces', { cwd: '/nope' })).status, 400);
});

test('a new agent or space can start in plan mode', async () => {
  const p = '/api/spaces/' + encodeURIComponent('default/w1') + '/agents';
  await post(p, { label: 'Brainstorm', prompt: 'what if', plan: true });
  assert.deepEqual(hub.sent.at(-1), ['new', 'default/w1', { label: 'Brainstorm', prompt: 'what if', plan: true }]);
  await post(p, { prompt: 'go', plan: 'yes' });
  assert.deepEqual(hub.sent.at(-1), ['new', 'default/w1', { label: '', prompt: 'go' }], 'only true counts');
  await post('/api/spaces', { session: 'default', cwd: '/code/x', prompt: 'what if', plan: true });
  assert.deepEqual(hub.sent.at(-1), ['space', { session: 'default', label: '', cwd: '/code/x', prompt: 'what if', plan: true }]);
});

test('GET /api/folders and /api/repos list where a new space can live', async () => {
  assert.deepEqual((await (await fetch(base + '/api/folders')).json()).folders.map(f => f.name), ['whistle']);
  assert.deepEqual((await (await fetch(base + '/api/repos')).json()).repos.map(r => r.full), ['me/hop']);
});

test('POST /api/spaces can start a new repo or clone one first', async () => {
  let r = await post('/api/spaces', { label: 'Big Idea', init: true, prompt: '' });
  assert.equal(r.status, 201);
  assert.deepEqual(folders.made.at(-1), ['create', 'Big Idea']);
  assert.deepEqual(hub.sent.at(-1), ['space', { session: '', label: 'Big Idea', cwd: '/code/Big Idea', prompt: '' }]);
  r = await post('/api/spaces', { clone: 'me/hop' });
  assert.equal(r.status, 201);
  assert.deepEqual(folders.made.at(-1), ['clone', 'me/hop']);
  assert.equal(hub.sent.at(-1)[1].cwd, '/code/hop');
  assert.equal((await post('/api/spaces', { label: 'taken', init: true })).status, 400);
  assert.equal((await post('/api/spaces', { clone: 7 })).status, 400);
});

test('DELETE /api/spaces/:id closes the space', async () => {
  const del = id => fetch(base + '/api/spaces/' + encodeURIComponent(id), { method: 'DELETE' });
  assert.equal((await del('default/w1')).status, 200);
  assert.deepEqual(hub.sent.at(-1), ['close', 'default/w1']);
  assert.equal((await del('default/w7')).status, 404);
});

test('PATCH /api/agents/:id renames it, DELETE closes it', async () => {
  const at = id => base + '/api/agents/' + encodeURIComponent(id);
  const patch = (id, body) => fetch(at(id), { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal((await patch('default/w1:p1', { name: 'Pricing' })).status, 200);
  assert.deepEqual(hub.sent.at(-1), ['rename', 'default/w1:p1', 'Pricing']);
  assert.equal((await patch('default/w1:p1', { name: 7 })).status, 400);
  assert.equal((await patch('default/w1:p1', { name: 'x'.repeat(81) })).status, 400);
  assert.equal((await patch('default/w7:p1', { name: 'x' })).status, 404);
  assert.equal((await fetch(at('default/w1:p1'), { method: 'DELETE' })).status, 200);
  assert.deepEqual(hub.sent.at(-1), ['closeAgent', 'default/w1:p1']);
  assert.equal((await fetch(at('default/w7:p1'), { method: 'DELETE' })).status, 404);
});

test('POST /api/transcribe turns audio into text, 503 when voice is off', async () => {
  const seen = [];
  const transcriber = { async transcribe(buf, type) { seen.push([buf.toString(), type]); return 'Ship it.'; } };
  const s = createServer({ hub: new FakeHub(), transcriber, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}/api/transcribe`;
  try {
    const r = await fetch(at, { method: 'POST', headers: { 'content-type': 'audio/mp4' }, body: 'aac' });
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { text: 'Ship it.' });
    assert.deepEqual(seen, [['aac', 'audio/mp4']]);
  } finally { s.close(); }
  const off = await fetch(base + '/api/transcribe', { method: 'POST', headers: { 'content-type': 'audio/mp4' }, body: 'aac' });
  assert.equal(off.status, 503);
  assert.equal((await off.json()).error.code, 'voice_off');
});

test('POST /api/transcribe maps bad audio to 400', async () => {
  const transcriber = { async transcribe() { throw new HerdrError('bad_audio', 'Send audio.'); } };
  const s = createServer({ hub: new FakeHub(), transcriber, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  try {
    const r = await fetch(`http://127.0.0.1:${s.address().port}/api/transcribe`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x' });
    assert.equal(r.status, 400);
  } finally { s.close(); }
});

test('POST /api/route says where spoken words should go, 503 when routing is off', async () => {
  const seen = [];
  const router = { async route(text, opts = {}) { seen.push(opts.brainstorm ? [text, 'brainstorm'] : text); return { kind: 'space', spaceId: 'default/w1', where: 'proj', label: '', prompt: 'fix it' }; } };
  const s = createServer({ hub: new FakeHub(), router, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}/api/route`;
  const postTo = body => fetch(at, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const r = await postTo({ text: 'in proj fix it' });
    assert.equal(r.status, 200);
    assert.equal((await r.json()).spaceId, 'default/w1');
    assert.deepEqual(seen, ['in proj fix it']);
    await postTo({ text: 'what if', brainstorm: true });
    assert.deepEqual(seen.at(-1), ['what if', 'brainstorm']);
    assert.equal((await postTo({ text: '  ' })).status, 400);
  } finally { s.close(); }
  const off = await post('/api/route', { text: 'fix it' });
  assert.equal(off.status, 503);
  assert.equal((await off.json()).error.code, 'route_off');
});

test('refuses to listen beyond this Mac unless told to, since the login header can be faked there', () => {
  for (const host of ['127.0.0.1', 'localhost', '::1', '127.0.0.2']) assert.equal(exposureError({ host }), null);
  for (const host of ['0.0.0.0', '::', '100.64.1.2', 'my-mac.local']) assert.match(exposureError({ host }), /WHISTLE_ALLOW_REMOTE/);
  assert.equal(exposureError({ host: '0.0.0.0', allowRemote: true }), null);
});

test('push: the key, subscribe, presence, a test push, unsubscribe; 503 when push is off', async () => {
  const calls = [];
  const subs = new Map();
  const notifier = {
    publicKey: 'PUBKEY',
    count: user => [...subs.values()].filter(u => u === user).length,
    subscribe(user, sub) { if (!sub?.endpoint?.startsWith('https://')) throw new Error('push endpoint must be https'); subs.set(sub.endpoint, user); },
    unsubscribe(endpoint) { subs.delete(endpoint); },
    presence(user, visible) { calls.push(['presence', user, visible]); },
    async test(user) { calls.push(['test', user]); return 1; },
  };
  const s = createServer({ hub: new FakeHub(), notifier, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}/api/push`;
  const me = { 'content-type': 'application/json', 'tailscale-user-login': 'me@github' };
  const postTo = (p, body) => fetch(at + p, { method: 'POST', headers: me, body: JSON.stringify(body) });
  try {
    assert.deepEqual(await (await fetch(at, { headers: me })).json(), { key: 'PUBKEY', subscribed: false });
    const sub = { endpoint: 'https://web.push.apple.com/x', keys: { p256dh: 'p', auth: 'a' } };
    assert.equal((await postTo('/subscribe', sub)).status, 201);
    assert.equal((await (await fetch(at, { headers: me })).json()).subscribed, true);
    assert.equal((await postTo('/subscribe', { endpoint: 'http://nope' })).status, 400);
    assert.equal((await postTo('/presence', { visible: true })).status, 200);
    assert.equal((await postTo('/test', {})).status, 200);
    assert.deepEqual(calls, [['presence', 'me@github', true], ['test', 'me@github']]);
    assert.equal((await postTo('/unsubscribe', { endpoint: sub.endpoint })).status, 200);
    assert.equal((await (await fetch(at, { headers: me })).json()).subscribed, false);
  } finally { s.close(); }
  const off = await fetch(base + '/api/push');
  assert.equal(off.status, 503);
  assert.equal((await off.json()).error.code, 'push_off');
});

test('a URL that does not parse gets a 400 instead of taking the server down', async () => {
  const s = createServer({ hub: new FakeHub(), log() {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const get = p => new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: s.address().port, path: p, agent: false, timeout: 1000 }, res => { res.resume(); resolve(res.statusCode); })
      .on('timeout', function () { this.destroy(new Error('no reply')); }).on('error', reject);
  });
  try {
    assert.equal(await get('//'), 400);
    assert.equal(await get('/%'), 400);
    assert.equal(await get('/api/agents/%E0'), 400);
    assert.equal(await get('/'), 200);
  } finally { s.closeAllConnections(); s.close(); }
});

test('GET /api/agents/:id/changes lists what a push would send, or one file of it', async () => {
  const asked = [];
  const changes = {
    list: async cwd => { asked.push(cwd); return { repo: true, files: [] }; },
    file: async (cwd, p) => { asked.push([cwd, p]); if (p === 'nope') throw new HerdrError('not_found', 'not changed'); return { patch: '+x' }; },
  };
  const h = new FakeHub();
  h.agents = () => [{ id: 'default/w1:p1', cwd: '/code/proj' }];
  h.vocab = { push: 'ship it' };
  const s = createServer({ hub: h, changes, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}/api/agents/`;
  const id = encodeURIComponent('default/w1:p1');
  try {
    assert.deepEqual(await (await fetch(`${at}${id}/changes`)).json(), { repo: true, files: [], push: 'ship it' });
    assert.deepEqual(await (await fetch(`${at}${id}/changes?file=${encodeURIComponent('a b&c.txt')}`)).json(), { patch: '+x' });
    assert.deepEqual(asked, ['/code/proj', ['/code/proj', 'a b&c.txt']]);
    assert.equal((await fetch(`${at}${id}/changes?file=nope`)).status, 404);
    assert.equal((await fetch(`${at}gone/changes`)).status, 404);
  } finally { s.close(); }
});

test('the terminal view: read the screen, type into it, and a key herdr does not know is a 400', async () => {
  const asked = [];
  hub.screen = async (id, opts) => { asked.push([id, opts]); return { text: 'hi' }; };
  hub.type = async (id, text) => { asked.push([id, text]); };
  const at = '/api/agents/' + encodeURIComponent('default/w1:p1');
  assert.deepEqual(await (await fetch(`${base}${at}/screen`)).json(), { text: 'hi' });
  await fetch(`${base}${at}/screen?lines=400`);
  await fetch(`${base}${at}/screen?lines=999999`);
  assert.deepEqual(asked.splice(0), [['default/w1:p1', {}], ['default/w1:p1', { lines: 400 }], ['default/w1:p1', { lines: 1000 }]]);
  for (const bad of ['x', '-1', '0', '1.5']) assert.equal((await fetch(`${base}${at}/screen?lines=${bad}`)).status, 400, bad);
  assert.equal((await post(`${at}/type`, { text: ' héllo ' })).status, 202);
  assert.deepEqual(asked.splice(0), [['default/w1:p1', ' héllo ']]);
  for (const text of ['', 5, 'a\nb', 'a\x1b[A', 'x'.repeat(4001)]) assert.equal((await post(`${at}/type`, { text })).status, 400, JSON.stringify(text).slice(0, 20));
  assert.deepEqual(asked, []);
  const keys = hub.keys;
  hub.keys = async () => { throw new HerdrError('invalid_key', 'unsupported key bogus'); };
  try { assert.equal((await post(`${at}/keys`, { keys: ['bogus'] })).status, 400); } finally { hub.keys = keys; }
});

test('GET /api/search searches every agent, and a conversation can be asked for in full', async () => {
  const asked = [];
  const detail = hub.detail;
  hub.search = async q => { asked.push(q); return { terms: ['x'], results: [] }; };
  hub.detail = async (id, opts) => { asked.push([id, opts]); return { agent: {} }; };
  try {
    assert.deepEqual(await (await fetch(`${base}/api/search?q=${encodeURIComponent('caf\u00e9 & "x"')}`)).json(), { terms: ['x'], results: [] });
    assert.equal((await fetch(`${base}/api/search`)).status, 200);
    assert.equal((await fetch(`${base}/api/search?q=${'x'.repeat(300)}`)).status, 400);
    await fetch(`${base}/api/agents/x?turns=all`);
    await fetch(`${base}/api/agents/x`);
    assert.deepEqual(asked, ['caf\u00e9 & "x"', '', ['x', { all: true }], ['x', { all: false }]]);
  } finally { hub.detail = detail; }
});

test('copies: list a space\'s, start an agent in one, read one, and remove it on close', async () => {
  const h = new FakeHub(), s = createServer({ hub: h, log: () => {} });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  const at = `http://127.0.0.1:${s.address().port}/api`, a = encodeURIComponent('default/w1:p1'), w = encodeURIComponent('default/w1');
  const post = copy => fetch(`${at}/spaces/${w}/agents`, { method: 'POST', body: JSON.stringify({ label: 'x', copy }) });
  try {
    assert.equal((await (await fetch(`${at}/spaces/${w}/copies`)).json()).spaceId, 'default/w1');
    assert.equal((await post({ make: true })).status, 201);
    assert.deepEqual(h.sent.at(-1)[2].copy, { make: true });
    assert.equal((await post({ name: 'x' })).status, 201);
    assert.deepEqual(h.sent.at(-1)[2].copy, { name: 'x' });
    for (const bad of ['x', {}, { name: 3 }, { make: 'yes' }]) assert.equal((await post(bad)).status, 400);
    assert.equal((await (await fetch(`${at}/agents/${a}/copy`)).json()).name, 'x');
    const r = await fetch(`${at}/agents/${a}?copy=remove`, { method: 'DELETE' });
    assert.deepEqual(await r.json(), { ok: true, removed: true });
    assert.deepEqual(h.sent.at(-1), ['closeAgent', 'default/w1:p1', 'removeCopy']);
  } finally { s.close(); }
});

test('GET /api/files shows a file, locked down so a page in it can\'t reach Whistle', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-files-'));
  fs.writeFileSync(path.join(dir, 'my mockup.html'), '<p>hi</p>');
  const r = await fetch(`${base}/api/files${dir}/my%20mockup.html`);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), '<p>hi</p>');
  assert.match(r.headers.get('content-type'), /^text\/html/);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /^sandbox /);
  assert.doesNotMatch(csp, /allow-same-origin/);
  assert.match(csp, /connect-src 'none'/);
  assert.match(csp, /form-action 'none'/);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.equal((await fetch(`${base}/api/files${dir}/gone.html`)).status, 404);
});

test('another site, or a page in a sandbox, cannot send anything', async () => {
  const at = '/api/agents/' + encodeURIComponent('default/w1:p1') + '/prompt', n = hub.sent.length;
  for (const origin of ['https://evil.example', 'null']) {
    const r = await post(at, { text: 'hi' }, { origin });
    assert.equal(r.status, 403, origin);
  }
  assert.equal(hub.sent.length, n);
  assert.equal((await post(at, { text: 'hi' }, { origin: base })).status, 202, 'the app itself');
});
