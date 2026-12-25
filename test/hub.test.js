import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Hub } from '../src/hub.js';
import { HerdrError } from '../src/herdr.js';
import { Queue } from '../src/queue.js';

const sessions = [{ name: 'default', socket: 'd.sock' }, { name: 'work', socket: 'w.sock' }];

const WAIT = { until: ['working', 'blocked'], timeout_ms: 8000 };

function fakeRpc(state) {
  const calls = [];
  const fn = async (socket, method, params) => {
    calls.push([socket, method, params]);
    if (method === 'agent.list') return { agents: state[socket] || [] };
    if (method === 'workspace.list') return { workspaces: state.spaces?.[socket] || [] };
    if (method === 'pane.list') return { panes: (state[socket] || []).filter(a => a.workspace_id === params.workspace_id) };
    if (method === 'workspace.create') return { workspace: { workspace_id: 'w5' }, tab: { tab_id: `w5:t${state.tab || '1'}` }, root_pane: { pane_id: 'w5:p1' } };
    if (method === 'workspace.close' || method === 'pane.rename' || method === 'pane.close') return { ok: true };
    if (method === 'tab.create') return { tab: { tab_id: `${params.workspace_id}:t${state.tab || '9'}` }, root_pane: { pane_id: `${params.workspace_id}:p9` } };
    if (method === 'agent.start') {
      fn.onStart?.();
      if (state.busy > 0) { state.busy--; throw new HerdrError('agent_pane_busy', 'not an available shell'); }
      return { agent: { pane_id: params.pane_id, launch_pending: true } };
    }
    if (method === 'agent.get') {
      if (state.neverStarts) throw new HerdrError('agent_not_found', `agent target ${params.target} not found`);
      if (state.blocked) return { agent: { agent_status: 'blocked', interactive_ready: false } };
      const ready = !(state.loading > 0);
      if (!ready) state.loading--;
      return { agent: { agent_status: ready ? 'idle' : 'unknown', interactive_ready: ready } };
    }
    if (method === 'pane.process_info') return { process_info: { foreground_processes: [{ pid: 7, argv0: 'claude', argv: ['claude'] }] } };
    if (method === 'agent.prompt' && params.wait && state.stalls > 0) { state.stalls--; throw new HerdrError('agent_prompt_stalled', 'no working state seen'); }
    if (method === 'agent.prompt' || method === 'agent.send_keys' || method === 'pane.send_text') return { ok: true };
    if (method === 'agent.read') return { read: { text: fn.screen || '' } };
    throw new HerdrError('not_found', method);
  };
  fn.calls = calls;
  return fn;
}
const raw = (pane, status) => ({ pane_id: pane, workspace_id: pane.split(':')[0], agent: 'claude', agent_status: status, terminal_title_stripped: 'T', cwd: '/x/proj' });

test('poll emits changes between polls', async () => {
  const state = { 'd.sock': [raw('w1:p1', 'working')] };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: '/nowhere' });
  const events = [];
  hub.on('change', e => events.push(e));
  await hub.poll();
  assert.deepEqual(events.map(e => [e.type, e.agent.id]), [['added', 'default/w1:p1']]);
  state['d.sock'] = [raw('w1:p1', 'done')];
  await hub.poll();
  assert.deepEqual(events.at(-1), { type: 'changed', agent: hub.agents()[0], from: 'working' });
  assert.deepEqual(hub.sessions(), [{ name: 'default', running: true }, { name: 'work', running: true }]);
});

test('prompt and keys go to the socket of the agent\'s own session, targeting its pane', async () => {
  const rpc = fakeRpc({ 'w.sock': [raw('w2:p3', 'idle')] });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere' });
  await hub.poll();
  await hub.prompt('work/w2:p3', 'push it');
  await hub.keys('work/w2:p3', ['esc']);
  const sent = rpc.calls.findIndex(c => c[1] === 'agent.prompt');
  assert.deepEqual(rpc.calls.slice(sent - 1).filter(c => c[1].startsWith('agent.') && c[1] !== 'agent.list'), [
    ['w.sock', 'agent.read', { target: 'w2:p3', source: 'visible' }],
    ['w.sock', 'agent.prompt', { target: 'w2:p3', text: 'push it' }],
    ['w.sock', 'agent.send_keys', { target: 'w2:p3', keys: ['esc'] }],
  ]);
  await assert.rejects(hub.prompt('nope/w9:p9', 'x'), e => e.code === 'not_found');
});

test('agents carry a summary, the live step and buttons from their transcript, and a question when blocked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-hub-'));
  fs.mkdirSync(path.join(dir, 'sessions'));
  fs.mkdirSync(path.join(dir, 'projects', '-x-proj'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', '7.json'), JSON.stringify({ sessionId: 's1', cwd: '/x/proj' }));
  const file = path.join(dir, 'projects', '-x-proj', 's1.jsonl');
  const write = entries => fs.writeFileSync(file, entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  write([
    { type: 'user', message: { content: 'make a slider' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'npm run build' } }] } },
  ]);
  const state = { 'd.sock': [raw('w1:p1', 'working')] };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: dir });
  const events = [];
  hub.on('change', e => events.push(e));
  await hub.poll();
  let [a] = hub.agents();
  assert.equal(a.live, 'Ran npm run build');
  assert.equal(a.lastPrompt, 'make a slider');

  write([
    { type: 'user', message: { content: 'make a slider' } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a', name: 'Bash', input: { command: 'npm run build' } }] } },
    { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'a', content: 'ok' }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Slider works.\n\nWant me to push?' }] } },
  ]);
  state['d.sock'] = [raw('w1:p1', 'done')];
  await hub.poll();
  [a] = hub.agents();
  assert.equal(a.summary, 'Want me to push?');
  assert.equal(a.live, null);
  assert.deepEqual(a.suggestions.map(s => s.label), ['Yes, push', 'No']);
  assert.equal(events.at(-1).agent.summary, 'Want me to push?');

  const screen = fs.readFileSync(new URL('./fixtures/question-screen.txt', import.meta.url), 'utf8');
  rpc.screen = screen;
  state['d.sock'] = [raw('w1:p1', 'blocked')];
  await hub.poll();
  [a] = hub.agents();
  assert.equal(a.question.question, 'Which color?');
  assert.deepEqual(a.suggestions.map(s => s.keys), [['1'], ['2'], ['3']]);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('detail reads the pane\'s transcript', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-hub-'));
  fs.mkdirSync(path.join(dir, 'sessions'));
  fs.mkdirSync(path.join(dir, 'projects', '-x-proj'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', '7.json'), JSON.stringify({ sessionId: 's1', cwd: '/x/proj' }));
  fs.writeFileSync(path.join(dir, 'projects', '-x-proj', 's1.jsonl'), [
    { type: 'ai-title', aiTitle: 'Slider' },
    { type: 'user', message: { content: 'go' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc({ 'd.sock': [raw('w1:p1', 'done')] }), claudeDir: dir });
  await hub.poll();
  const d = await hub.detail('default/w1:p1');
  assert.equal(d.agent.id, 'default/w1:p1');
  assert.equal(d.transcript.title, 'Slider');
  assert.equal(d.transcript.turns[0].answer, 'done');
  assert.deepEqual(d.transcript.turns[0].docs, {});
  assert.equal(await hub.detail('default/w9:p9'), null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('finished agents get next steps from the model, merged after the rule buttons once they land', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-hub-'));
  fs.mkdirSync(path.join(dir, 'sessions'));
  fs.mkdirSync(path.join(dir, 'projects', '-x-proj'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', '7.json'), JSON.stringify({ sessionId: 's1', cwd: '/x/proj' }));
  fs.writeFileSync(path.join(dir, 'projects', '-x-proj', 's1.jsonl'), [
    { type: 'user', message: { content: 'go' } },
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Done. Does it look right?' }] } },
  ].map(e => JSON.stringify(e)).join('\n') + '\n');
  const asked = [];
  let land;
  const nextSteps = {
    get(key, ctx, onReady) {
      asked.push({ key, ctx });
      if (!land) { land = onReady; return null; }
      return [{ label: 'Add tests', text: 'add tests' }];
    },
  };
  const state = { 'd.sock': [raw('w1:p1', 'working')] };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: dir, nextSteps, vocab: { push: 'push it', deploy: 'deploy', deployByProject: {}, examples: ['yes'] } });
  const events = [];
  hub.on('change', e => events.push(e));
  await hub.poll();
  assert.equal(asked.length, 0, 'not while working');

  state['d.sock'] = [raw('w1:p1', 'done')];
  await hub.poll();
  assert.equal(asked.length, 1);
  assert.equal(asked[0].ctx.turn.answer, 'Done. Does it look right?');
  assert.deepEqual(asked[0].ctx.existing.map(s => s.text), ['yes', 'no']);
  assert.deepEqual(asked[0].ctx.vocab.examples, ['yes']);
  assert.equal(asked[0].ctx.project, 'proj');
  assert.deepEqual(hub.agents()[0].suggestions.map(s => s.label), ['Yes', 'No']);

  land();
  assert.deepEqual(hub.agents()[0].suggestions.map(s => s.label), ['Yes', 'No', 'Add tests']);
  assert.deepEqual(events.at(-1).agent.suggestions.map(s => s.label), ['Yes', 'No', 'Add tests']);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('summaries read as plain text, without markdown list markers', async () => {
  const { summarize } = await import('../src/hub.js');
  const t = { turns: [{ prompt: 'p', steps: [], answer: 'Intro.\n\n- This week: 15 hours.\n- Vidya has not approved.', files: {} }] };
  assert.equal(summarize({ status: 'done' }, t, null).summary, 'This week: 15 hours. Vidya has not approved.');
});

test('a queued message waits while working and is sent when the turn ends, one per turn', async () => {
  const { Queue } = await import('../src/queue.js');
  const queue = new Queue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-hq-')), 'q.json'));
  const state = { 'd.sock': [raw('w1:p1', 'working')] };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', queue });
  const events = [];
  hub.on('change', e => events.push(e));
  await hub.poll();
  hub.enqueue('default/w1:p1', 'push it');
  hub.enqueue('default/w1:p1', 'then deploy');
  assert.deepEqual(hub.agents()[0].queue.map(i => i.text), ['push it', 'then deploy']);
  assert.deepEqual(events.at(-1).agent.queue.map(i => i.text), ['push it', 'then deploy']);
  const prompts = () => rpc.calls.filter(c => c[1] === 'agent.prompt').map(c => c[2].text);

  await hub.poll();
  assert.deepEqual(prompts(), [], 'not while working');

  state['d.sock'] = [raw('w1:p1', 'done')];
  await hub.poll();
  assert.deepEqual(prompts(), ['push it']);
  assert.deepEqual(hub.agents()[0].queue.map(i => i.text), ['then deploy']);

  await hub.poll();
  assert.deepEqual(prompts(), ['push it'], 'waits for the agent to pick it up before sending the next');

  state['d.sock'] = [raw('w1:p1', 'working')];
  await hub.poll();
  state['d.sock'] = [raw('w1:p1', 'idle')];
  await hub.poll();
  assert.deepEqual(prompts(), ['push it', 'then deploy']);
  assert.deepEqual(hub.agents()[0].queue, []);
});

test('queued messages wait while the agent asks a question, can be cancelled, and need a known agent', async () => {
  const { Queue } = await import('../src/queue.js');
  const queue = new Queue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-hq-')), 'q.json'));
  const state = { 'd.sock': [raw('w1:p1', 'blocked')] };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', queue });
  await hub.poll();
  const item = hub.enqueue('default/w1:p1', 'push it');
  await hub.poll();
  assert.equal(rpc.calls.filter(c => c[1] === 'agent.prompt').length, 0);
  assert.equal(hub.unqueue('default/w1:p1', item.id), true);
  assert.deepEqual(hub.agents()[0].queue, []);
  assert.throws(() => hub.enqueue('nope/w9:p9', 'x'), e => e.code === 'not_found');
});

test('picks up a new transcript after /clear even when the status does not change', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-hub-'));
  fs.mkdirSync(path.join(dir, 'sessions'));
  fs.mkdirSync(path.join(dir, 'projects', '-x-proj'), { recursive: true });
  const session = id => fs.writeFileSync(path.join(dir, 'sessions', '7.json'), JSON.stringify({ sessionId: id, cwd: '/x/proj' }));
  const transcript = (id, entries) => fs.writeFileSync(path.join(dir, 'projects', '-x-proj', `${id}.jsonl`), entries.map(e => JSON.stringify(e)).join('\n') + '\n');
  session('s1');
  transcript('s1', [{ type: 'user', message: { content: 'old work' } }, { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } }]);
  const state = { 'd.sock': [raw('w1:p1', 'idle')] };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: dir, recheckMs: 0 });
  await hub.poll();
  assert.equal(hub.agents()[0].lastPrompt, 'old work');
  session('s2');
  transcript('s2', [{ type: 'user', message: { content: '<command-name>/clear</command-name>' } }]);
  await hub.poll();
  assert.equal(hub.agents()[0].lastPrompt, null);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('spaces come from every session, and a change in them is announced', async () => {
  const state = { 'd.sock': [raw('w1:p1', 'idle')], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'proj', number: 1, tab_count: 1 }] } };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: '/nowhere' });
  const events = [];
  hub.on('change', e => events.push(e));
  await hub.poll();
  assert.deepEqual(hub.spaces().map(s => [s.id, s.label]), [['default/w1', 'proj']]);
  assert.equal(events.filter(e => e.type === 'spaces').length, 1);
  await hub.poll();
  assert.equal(events.filter(e => e.type === 'spaces').length, 1, 'no event when nothing moved');
  state.spaces['w.sock'] = [{ workspace_id: 'w4', label: 'other', number: 1, tab_count: 1 }];
  await hub.poll();
  const last = events.filter(e => e.type === 'spaces').at(-1);
  assert.deepEqual(last.spaces.map(s => s.id), ['default/w1', 'work/w4']);
});

test('a new agent opens a tab in the space, in its folder, starts Claude and sends the first prompt', async () => {
  const state = { 'w.sock': [{ ...raw('w2:p1', 'idle'), cwd: '/code/demo' }], spaces: { 'w.sock': [{ workspace_id: 'w2', label: 'demo', number: 1, tab_count: 1 }] } };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  const r = await hub.newAgent('work/w2', { label: 'Pricing page', prompt: 'make the pricing page' });
  assert.deepEqual(r, { id: 'work/w2:p9' });
  const made = rpc.calls.filter(c => ['tab.create', 'agent.start', 'agent.prompt'].includes(c[1]));
  assert.ok(rpc.calls.some(c => c[1] === 'agent.get'), 'checks Claude is ready before prompting');
  assert.deepEqual(made, [
    ['w.sock', 'tab.create', { workspace_id: 'w2', cwd: '/code/demo', label: 'Pricing page' }],
    ['w.sock', 'agent.start', { name: 'pricing-page-t9', kind: 'claude', pane_id: 'w2:p9', timeout_ms: 60000 }],
    ['w.sock', 'agent.prompt', { target: 'w2:p9', text: 'make the pricing page', wait: WAIT }],
  ]);
});

test('a new agent with no name is named from its prompt; with no prompt either, the tab stays unnamed and nothing is sent', async () => {
  const state = { 'd.sock': [], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'proj', number: 1, tab_count: 0 }] } };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.newAgent('default/w1', { label: '', prompt: '' });
  const create = rpc.calls.find(c => c[1] === 'tab.create');
  assert.deepEqual(create[2], { workspace_id: 'w1' }, 'no folder known, so herdr picks; no tab name, so Claude\'s title shows');
  assert.equal(rpc.calls.find(c => c[1] === 'agent.start')[2].name, 'agent-t9');
  assert.equal(rpc.calls.some(c => c[1] === 'agent.prompt'), false);
  await hub.newAgent('default/w1', { prompt: 'Fix the login bug on mobile please' });
  assert.equal(rpc.calls.filter(c => c[1] === 'tab.create').at(-1)[2].label, 'Fix the login bug');
  await assert.rejects(hub.newAgent('default/w7', {}), e => e.code === 'not_found');
});

test('herdr agent names stay lowercase once tab ids pass 9 (t9, tA, tB…)', async () => {
  const state = { 'd.sock': [], spaces: { 'd.sock': [{ workspace_id: 'wM', label: 'everydev', number: 2, tab_count: 9 }] }, tab: 'A' };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.newAgent('default/wM', { label: 'Community' });
  assert.equal(rpc.calls.find(c => c[1] === 'agent.start')[2].name, 'community-ta');
  state.tab = 'B';
  await hub.newSpace({ cwd: os.tmpdir(), label: 'Pricing' });
  assert.equal(rpc.calls.filter(c => c[1] === 'agent.start').at(-1)[2].name, 'pricing-tb');
});

test('a brainstorm starts Claude in plan mode, so it can only talk until you approve', async () => {
  const state = { 'd.sock': [], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'proj', number: 1, tab_count: 0 }] } };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.newAgent('default/w1', { label: 'Brainstorm', prompt: 'what if', plan: true });
  assert.deepEqual(rpc.calls.filter(c => c[1] === 'agent.start').at(-1)[2].args, ['--permission-mode', 'plan']);
  await hub.newSpace({ cwd: os.tmpdir(), prompt: 'what if', plan: true });
  assert.deepEqual(rpc.calls.filter(c => c[1] === 'agent.start').at(-1)[2].args, ['--permission-mode', 'plan']);
  await hub.newAgent('default/w1', { prompt: 'fix it' });
  assert.equal(rpc.calls.filter(c => c[1] === 'agent.start').at(-1)[2].args, undefined, 'a task starts the usual way');
});

test('a new agent waits for the tab\'s shell, then for Claude to be ready, before the first prompt', async () => {
  const state = { 'd.sock': [], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'proj', number: 1, tab_count: 0 }] }, busy: 2, loading: 3 };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.newAgent('default/w1', { prompt: 'go' });
  const order = rpc.calls.map(c => c[1]).filter(m => ['agent.start', 'agent.get', 'agent.prompt'].includes(m));
  assert.deepEqual(order, ['agent.start', 'agent.start', 'agent.start', 'agent.get', 'agent.get', 'agent.get', 'agent.get', 'agent.prompt']);
});

test('a new agent that stops on a question at startup queues the first prompt for after it is answered', async () => {
  const state = { 'd.sock': [], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'proj', number: 1, tab_count: 0 }] }, blocked: true };
  const rpc = fakeRpc(state);
  const queue = new Queue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-q-')), 'q.json'));
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0, queue });
  await hub.poll();
  rpc.onStart = () => state['d.sock'].push(raw('w1:p9', 'blocked'));
  assert.deepEqual(await hub.newAgent('default/w1', { prompt: 'go' }), { id: 'default/w1:p9', waiting: true });
  assert.equal(rpc.calls.some(c => c[1] === 'agent.prompt'), false);
  assert.deepEqual(queue.list('default/w1:p9').map(i => i.text), ['go']);
});

test('without a queue, a blocked start still reports it so the prompt is not lost silently', async () => {
  const state = { 'd.sock': [], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'proj', number: 1, tab_count: 0 }] }, blocked: true };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await assert.rejects(hub.newAgent('default/w1', { prompt: 'go' }), e => e.code === 'agent_not_ready');
  assert.deepEqual(await hub.newAgent('default/w1', {}), { id: 'default/w1:p9', waiting: true }, 'nothing to lose without a prompt');
});

test('a new agent whose Claude never starts fails fast with what is on the screen, and queues nothing', async () => {
  const state = { 'd.sock': [], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'proj', number: 1, tab_count: 0 }] }, neverStarts: true };
  const rpc = fakeRpc(state);
  rpc.screen = "[oh-my-zsh] Would you like to update? [Y/n] claude\n\n m2 ➜  proj laude\nzsh: command not found: laude\n m2 ➜  proj git:(main)\n\n";
  const queue = new Queue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-q-')), 'q.json'));
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 1, detectMs: 30, queue });
  await hub.poll();
  const t0 = Date.now();
  await assert.rejects(hub.newAgent('default/w1', { prompt: 'go' }), e => {
    assert.equal(e.code, 'agent_did_not_start');
    assert.match(e.message, /command not found: laude/);
    assert.doesNotMatch(e.message, /oh-my-zsh/, 'only the last few lines');
    return true;
  });
  assert.ok(Date.now() - t0 < 1000, 'gives up soon after herdr fails to see Claude');
  assert.deepEqual(queue.ids(), []);
  assert.equal(rpc.calls.some(c => c[1] === 'agent.prompt'), false);
});

test('a new space whose Claude never starts says so too', async () => {
  const state = { 'd.sock': [], neverStarts: true };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 1, detectMs: 10 });
  await assert.rejects(hub.newSpace({ cwd: os.tmpdir(), prompt: 'build it' }), e => e.code === 'agent_did_not_start');
});

test('queued messages for a pane where Claude never showed up are dropped after a while', async () => {
  const queue = new Queue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-q-')), 'q.json'));
  queue.add('default/w1:p2', 'check for activity');
  queue.add('default/w1:p1', 'push it');
  const pending = { pane_id: 'w1:p2', workspace_id: 'w1', agent_status: 'unknown', launch_pending: true, cwd: '/x/proj' };
  const state = { 'd.sock': [raw('w1:p1', 'working'), pending] };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: '/nowhere', queue, staleLaunchMs: 0 });
  await hub.poll();
  await hub.poll();
  assert.deepEqual(queue.ids(), ['default/w1:p1'], 'a working agent keeps its queue');
});

test('a pane that only briefly has no agent keeps its queue', async () => {
  const queue = new Queue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-q-')), 'q.json'));
  queue.add('default/w1:p2', 'go');
  const state = { 'd.sock': [{ pane_id: 'w1:p2', workspace_id: 'w1', agent_status: 'unknown', cwd: '/x/proj' }] };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: '/nowhere', queue });
  await hub.poll();
  await hub.poll();
  assert.deepEqual(queue.ids(), ['default/w1:p2']);
});

test('a new space whose Claude stops on the trust prompt comes back waiting, prompt queued', async () => {
  const state = { 'd.sock': [], blocked: true };
  const rpc = fakeRpc(state);
  const queue = new Queue(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-q-')), 'q.json'));
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0, queue });
  rpc.onStart = () => state['d.sock'].push(raw('w5:p1', 'blocked'));
  assert.deepEqual(await hub.newSpace({ cwd: os.tmpdir(), prompt: 'build it' }), { spaceId: 'default/w5', id: 'default/w5:p1', waiting: true });
  assert.deepEqual(queue.list('default/w5:p1').map(i => i.text), ['build it']);
});

test('a new space opens a herdr workspace in the folder, starts Claude and sends the first prompt', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-space-'));
  const rpc = fakeRpc({ 'w.sock': [] });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  const r = await hub.newSpace({ session: 'work', label: 'Pricing', cwd: dir, prompt: 'make the pricing page' });
  assert.deepEqual(r, { spaceId: 'work/w5', id: 'work/w5:p1' });
  const made = rpc.calls.filter(c => ['workspace.create', 'agent.start', 'agent.prompt'].includes(c[1]));
  assert.deepEqual(made, [
    ['w.sock', 'workspace.create', { label: 'Pricing', cwd: dir, focus: false }],
    ['w.sock', 'agent.start', { name: 'pricing-t1', kind: 'claude', pane_id: 'w5:p1', timeout_ms: 60000 }],
    ['w.sock', 'agent.prompt', { target: 'w5:p1', text: 'make the pricing page', wait: WAIT }],
  ]);
});

test('a new space is named after its folder, goes to the default session, and expands ~', async () => {
  const rpc = fakeRpc({});
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  const r = await hub.newSpace({ cwd: '~' });
  assert.equal(r.spaceId, 'default/w5');
  const create = rpc.calls.find(c => c[1] === 'workspace.create');
  assert.deepEqual(create, ['d.sock', 'workspace.create', { label: path.basename(os.homedir()), cwd: os.homedir(), focus: false }]);
  assert.equal(rpc.calls.some(c => c[1] === 'agent.prompt'), false, 'no prompt, nothing sent');
});

test('a new space refuses a folder that does not exist, or an unknown session', async () => {
  const rpc = fakeRpc({});
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await assert.rejects(hub.newSpace({ cwd: '/no/such/folder' }), e => e.code === 'bad_folder');
  await assert.rejects(hub.newSpace({ cwd: '' }), e => e.code === 'bad_folder');
  await assert.rejects(hub.newSpace({ cwd: os.tmpdir(), session: 'nope' }), e => e.code === 'not_found');
  assert.equal(rpc.calls.some(c => c[1] === 'workspace.create'), false);
});

test('deleting a space closes its herdr workspace', async () => {
  const state = { 'w.sock': [], spaces: { 'w.sock': [{ workspace_id: 'w2', label: 'old', number: 1, tab_count: 1 }] } };
  const rpc = fakeRpc(state);
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.closeSpace('work/w2');
  assert.deepEqual(rpc.calls.find(c => c[1] === 'workspace.close'), ['w.sock', 'workspace.close', { workspace_id: 'w2' }]);
  await assert.rejects(hub.closeSpace('work/w9'), e => e.code === 'not_found');
});

test('renaming an agent labels its herdr pane; an empty name clears it', async () => {
  const rpc = fakeRpc({ 'w.sock': [raw('w2:p3', 'idle')] });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere' });
  await hub.poll();
  await hub.rename('work/w2:p3', '  Pricing page  ');
  assert.deepEqual(rpc.calls.filter(c => c[1] === 'pane.rename').at(-1), ['w.sock', 'pane.rename', { pane_id: 'w2:p3', label: 'Pricing page' }]);
  await hub.rename('work/w2:p3', '   ');
  assert.deepEqual(rpc.calls.filter(c => c[1] === 'pane.rename').at(-1), ['w.sock', 'pane.rename', { pane_id: 'w2:p3', label: null }]);
  await assert.rejects(hub.rename('work/w2:p9', 'x'), e => e.code === 'not_found');
});

test('closing an agent closes its herdr pane (and its tab, when it is the only pane)', async () => {
  const rpc = fakeRpc({ 'w.sock': [raw('w2:p3', 'idle')] });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere' });
  await hub.poll();
  await hub.closeAgent('work/w2:p3');
  assert.deepEqual(rpc.calls.find(c => c[1] === 'pane.close'), ['w.sock', 'pane.close', { pane_id: 'w2:p3' }]);
  await assert.rejects(hub.closeAgent('work/w2:p9'), e => e.code === 'not_found');
});

test('after a prompt or keys, the running hub polls right away instead of waiting out the interval', async () => {
  const rpc = fakeRpc({ 'd.sock': [raw('w1:p1', 'idle')] });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', intervalMs: 60_000, nudgeMs: 20 });
  const lists = () => rpc.calls.filter(c => c[1] === 'agent.list').length;
  hub.start();
  try {
    while (!hub.agents().length) await new Promise(r => setTimeout(r, 5));
    const before = lists();
    await hub.prompt('default/w1:p1', 'push it');
    await new Promise(r => setTimeout(r, 120));
    assert.ok(lists() > before, 'polled after the prompt');
    const afterPrompt = lists();
    await hub.keys('default/w1:p1', ['esc']);
    await new Promise(r => setTimeout(r, 120));
    assert.ok(lists() > afterPrompt, 'polled after the keys');
  } finally { hub.stop(); }
});

const MENU = '  Teach auto mode about your environment?\n\n  ❯ Also scan shell history     off\n    Continue\n\n  ↑/↓ to navigate · Space to toggle · Esc to cancel\n';
const IDLE = '❯ \n─────\n  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt\n';

test('a finished agent with a menu open is waiting on you, and finished again once it closes', async () => {
  const state = { 'd.sock': [raw('w1:p1', 'done')] };
  const rpc = fakeRpc(state);
  rpc.screen = MENU;
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', recheckMs: 0 });
  await hub.poll();
  assert.equal(hub.agents()[0].status, 'blocked');
  // Its options can't be read as buttons, so the phone gets the menu as shown and its keys.
  const q = hub.agents()[0].question;
  assert.equal(q.header, 'Teach auto mode about your environment?');
  assert.ok(q.screen.includes('❯ Also scan shell history     off'));
  assert.deepEqual(q.options.map(o => o.label), ['↑', '↓', 'Space', 'Enter']);
  rpc.screen = IDLE;
  const events = [];
  hub.on('change', e => events.push(e));
  await hub.poll();
  assert.equal(hub.agents()[0].status, 'done');
  assert.equal(events.at(-1).agent.status, 'done');
});

test('a menu that opens after the turn ended is noticed on the next recheck', async () => {
  const state = { 'd.sock': [raw('w1:p1', 'done')] };
  const rpc = fakeRpc(state);
  rpc.screen = IDLE;
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', recheckMs: 0 });
  await hub.poll();
  assert.equal(hub.agents()[0].status, 'done');
  rpc.screen = MENU;
  await hub.poll();
  assert.equal(hub.agents()[0].status, 'blocked');
});

test('idle screens are not read on every poll, only when the status moves or on the recheck', async () => {
  const state = { 'd.sock': [raw('w1:p1', 'done')] };
  const rpc = fakeRpc(state);
  rpc.screen = IDLE;
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', recheckMs: 60_000 });
  await hub.poll();
  const reads = () => rpc.calls.filter(c => c[1] === 'agent.read').length;
  const before = reads();
  await hub.poll();
  await hub.poll();
  assert.equal(reads(), before);
});

test('a prompt is never typed into a menu: it fails, says why, and the agent shows as waiting on you', async () => {
  const state = { 'd.sock': [raw('w1:p1', 'done')] };
  const rpc = fakeRpc(state);
  rpc.screen = IDLE;
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', recheckMs: 60_000 });
  await hub.poll();
  rpc.screen = MENU;
  const events = [];
  hub.on('change', e => events.push(e));
  await assert.rejects(hub.prompt('default/w1:p1', 'push it'), e => e.code === 'menu_open' && /menu/i.test(e.message));
  assert.equal(rpc.calls.filter(c => c[1] === 'agent.prompt').length, 0);
  assert.equal(hub.agents()[0].status, 'blocked');
  assert.equal(events.at(-1).agent.status, 'blocked');
});

test('a queued message waits while a menu is open instead of being typed into it', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-q-'));
  const queue = new Queue(path.join(dir, 'q.json'));
  const state = { 'd.sock': [raw('w1:p1', 'working')] };
  const rpc = fakeRpc(state);
  rpc.screen = IDLE;
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', queue, recheckMs: 0 });
  await hub.poll();
  hub.enqueue('default/w1:p1', 'push it');
  rpc.screen = MENU;
  state['d.sock'] = [raw('w1:p1', 'done')];
  await hub.poll();
  assert.equal(rpc.calls.filter(c => c[1] === 'agent.prompt').length, 0);
  assert.equal(queue.list('default/w1:p1').length, 1);
});

const launchCalls = rpc => rpc.calls.filter(c => ['agent.prompt', 'agent.send_keys'].includes(c[1])).map(c => c[2].text ?? c[2].keys.join());

test('a first prompt Claude dropped while starting is sent again', async () => {
  const rpc = fakeRpc({ spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'a' }] }, stalls: 1 });
  rpc.screen = '❯ Try "write a test"\n  ⏵⏵ auto mode on';
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.newAgent('default/w1', { prompt: 'write the post' });
  assert.deepEqual(launchCalls(rpc), ['write the post', 'write the post']);
});

test('a first prompt left sitting in the composer gets Enter, not a second copy', async () => {
  const rpc = fakeRpc({ spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'a' }] }, stalls: 1 });
  rpc.screen = '❯ write the post\n  ⏵⏵ auto mode on';
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.newAgent('default/w1', { prompt: 'write the post' });
  assert.deepEqual(launchCalls(rpc), ['write the post', 'enter']);
});

test('a first prompt that never lands says so instead of looking sent', async () => {
  const rpc = fakeRpc({ spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'a' }] }, stalls: 99 });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await assert.rejects(hub.newAgent('default/w1', { prompt: 'write the post' }), e => e.code === 'prompt_lost');
  assert.equal(launchCalls(rpc).length, 3);
});

test('a slash command as the first prompt is sent once, since many never show as working', async () => {
  const rpc = fakeRpc({ spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'a' }] }, stalls: 99 });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0 });
  await hub.poll();
  await hub.newAgent('default/w1', { prompt: '/model opus' });
  assert.deepEqual(launchCalls(rpc), ['/model opus']);
});

test('the terminal view reads the visible screen in color, and older lines only when asked', async () => {
  const rpc = fakeRpc({ 'w.sock': [raw('w2:p3', 'idle')] });
  rpc.screen = '\x1b[31mhi';
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere' });
  await hub.poll();
  rpc.calls.length = 0;
  assert.deepEqual(await hub.screen('work/w2:p3'), { text: '\x1b[31mhi' });
  await hub.screen('work/w2:p3', { lines: 400 });
  assert.deepEqual(rpc.calls, [
    ['w.sock', 'agent.read', { target: 'w2:p3', source: 'visible', format: 'ansi' }],
    ['w.sock', 'agent.read', { target: 'w2:p3', source: 'recent', lines: 400, format: 'ansi' }],
  ]);
  await assert.rejects(hub.screen('work/gone'), e => e.code === 'not_found');
});

test('typing goes to the pane as is, without Enter, even with a menu open', async () => {
  const rpc = fakeRpc({ 'w.sock': [raw('w2:p3', 'idle')] });
  const hub = new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere' });
  await hub.poll();
  rpc.calls.length = 0;
  await hub.type('work/w2:p3', 'my own answer ');
  assert.deepEqual(rpc.calls, [['w.sock', 'pane.send_text', { pane_id: 'w2:p3', text: 'my own answer ' }]]);
  await assert.rejects(hub.type('work/gone', 'x'), e => e.code === 'not_found');
});

test('search covers whole conversations, follows new messages, and detail can return every turn', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-hub-'));
  fs.mkdirSync(path.join(dir, 'sessions'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'projects', '-x-proj'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'sessions', '7.json'), JSON.stringify({ sessionId: 's1', cwd: '/x/proj' }));
  const file = path.join(dir, 'projects', '-x-proj', 's1.jsonl');
  const say = (i, text) => JSON.stringify({ type: 'user', timestamp: `2026-12-01T10:00:${String(i).padStart(2, '0')}Z`, message: { content: text } }) + '\n';
  fs.writeFileSync(file, Array.from({ length: 30 }, (_, i) => say(i, i ? `message ${i}` : 'the walrus one')).join(''));
  const state = { 'd.sock': [raw('w1:p1', 'idle')], spaces: { 'd.sock': [{ workspace_id: 'w1', label: 'Tides' }] } };
  const hub = new Hub({ sessions: () => sessions, rpc: fakeRpc(state), claudeDir: dir });
  await hub.poll();
  const r = await hub.search('walrus');
  assert.deepEqual(r.terms, ['walrus']);
  assert.deepEqual(r.results.map(x => [x.id, x.hits.map(h => h.text)]), [['default/w1:p1', ['the walrus one']]]);
  assert.equal((await hub.search('tides')).results.length, 1, 'by the name of its space');
  assert.equal((await hub.search('narwhal')).results.length, 0);
  fs.appendFileSync(file, say(40, 'a narwhal'));
  assert.equal((await hub.search('narwhal')).results.length, 1);
  assert.equal((await hub.detail('default/w1:p1')).transcript.turns.length, 20);
  assert.equal((await hub.detail('default/w1:p1', { all: true })).transcript.turns.length, 31);
});

const copyCwd = '/code/.worktrees/demo/pricing';
function copyHub(over = {}, agents = [{ ...raw('w2:p1', 'idle'), cwd: copyCwd }]) {
  const state = { 'd.sock': agents, spaces: { 'd.sock': [{ workspace_id: 'w2', label: 'demo', number: 1, tab_count: 1 }] } };
  const rpc = fakeRpc(state), did = [];
  const copies = {
    make: async (cwd, name) => { did.push(['make', cwd, name]); return { name: 'pricing-2', branch: 'pricing-2', cwd: '/code/.worktrees/demo/pricing-2' }; },
    list: async cwd => { did.push(['list', cwd]); return { repo: true, branch: 'main', files: 0, copies: [{ name: 'pricing', path: copyCwd, branch: 'pricing', files: 0, commits: 1 }] }; },
    state: async cwd => { did.push(['state', cwd]); return { name: 'pricing', path: copyCwd, branch: 'pricing', files: 0, commits: 0, into: 'main', folder: '/code/demo' }; },
    remove: async cwd => { did.push(['remove', cwd]); },
    ...over,
  };
  return { hub: new Hub({ sessions: () => sessions, rpc, claudeDir: '/nowhere', pauseMs: 0, copies }), rpc, did };
}
const tabCwd = rpc => rpc.calls.find(c => c[1] === 'tab.create')?.[2].cwd;

test('a new agent never lands in another agent\'s copy by default', async () => {
  const { hub, rpc } = copyHub();
  await hub.poll();
  assert.equal(hub.agents()[0].project, 'demo');
  assert.equal(hub.agents()[0].copy, 'pricing');
  await hub.newAgent('default/w2', { label: 'x' });
  assert.equal(tabCwd(rpc), '/code/demo');
});

test('a new agent can get its own copy, or carry on in one that is there', async () => {
  let { hub, rpc, did } = copyHub();
  await hub.poll();
  await hub.newAgent('default/w2', { label: 'Pricing', copy: { make: true } });
  assert.deepEqual(did, [['make', '/code/demo', 'Pricing']]);
  assert.equal(tabCwd(rpc), '/code/.worktrees/demo/pricing-2');

  ({ hub, rpc } = copyHub());
  await hub.poll();
  await hub.newAgent('default/w2', { label: 'x', copy: { name: 'pricing' } });
  assert.equal(tabCwd(rpc), copyCwd);
  await assert.rejects(hub.newAgent('default/w2', { copy: { name: 'gone' } }), e => e.code === 'not_found');
});

test('a copy whose tab never opened is taken away again', async () => {
  const { hub, rpc, did } = copyHub();
  await hub.poll();
  hub.rpc = async (s, m, p) => { if (m === 'tab.create') throw new HerdrError('unreachable', 'down'); return rpc(s, m, p); };
  await assert.rejects(hub.newAgent('default/w2', { copy: { make: true } }), e => e.code === 'unreachable');
  assert.deepEqual(did.at(-1), ['remove', '/code/.worktrees/demo/pricing-2']);
});

test('closing an agent can take its copy with it, but not one that holds work or another agent', async () => {
  let { hub, rpc, did } = copyHub();
  await hub.poll();
  assert.deepEqual(await hub.closeAgent('default/w2:p1', { removeCopy: true }), { removed: true });
  assert.deepEqual(did, [['state', copyCwd], ['remove', copyCwd]]);
  assert.ok(rpc.calls.some(c => c[1] === 'pane.close'));

  ({ hub, rpc, did } = copyHub({ state: async () => ({ files: 2, commits: 0 }) }));
  await hub.poll();
  await assert.rejects(hub.closeAgent('default/w2:p1', { removeCopy: true }), e => e.code === 'copy_in_use');
  assert.equal(rpc.calls.some(c => c[1] === 'pane.close'), false, 'nothing closed');

  ({ hub, rpc, did } = copyHub({}, [{ ...raw('w2:p1', 'idle'), cwd: copyCwd }, { ...raw('w2:p2', 'idle'), cwd: `${copyCwd}/web` }]));
  await hub.poll();
  assert.equal((await hub.copyState('default/w2:p1')).others, 1);
  await assert.rejects(hub.closeAgent('default/w2:p1', { removeCopy: true }), e => e.code === 'copy_in_use');

  ({ hub, rpc, did } = copyHub({ remove: async () => { throw new HerdrError('git_failed', 'busy'); } }));
  await hub.poll();
  assert.deepEqual(await hub.closeAgent('default/w2:p1', { removeCopy: true }), { removed: false, why: 'busy' }, 'closed, but says the copy stayed');
});
