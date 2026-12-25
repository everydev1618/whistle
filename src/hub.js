// Keeps the live picture of every herdr agent and routes phone actions to the
// right herdr session. Emits 'change' events for the event stream.
//
// Each poll lists agents on every session, then enriches each one from its
// Claude transcript (re-parsed only when the file changes) and, when blocked,
// from the question on its screen. A finished agent's screen is also checked for a
// menu herdr didn't flag (say /auto-mode-setup), which makes it blocked too.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { rpc as defaultRpc, listAllAgents, HerdrError } from './herdr.js';
import { findTranscript, readEntries } from './claude.js';
import { parseTranscript } from './transcript.js';
import { parseQuestionScreen, menuOnScreen, menuScreen } from './screen.js';

const readQuestion = text => parseQuestionScreen(text) ?? menuScreen(text);
import { suggest, mergeSuggestions } from './suggest.js';
import { DEFAULT_VOCAB } from './vocab.js';
import { diffAgents } from './state.js';
import { searchDocs, searchable } from './search.js';
import { findDocs } from './docs.js';
import { copyOf, homeFolder, makeCopy, listCopies, copyState, removeCopy } from './copies.js';

const EMPTY = { lastPrompt: null, summary: null, live: null, steps: 0, files: 0, endedAt: null, question: null, suggestions: [] };

const clip = (s, n) => (s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s);
const plain = s => s.replace(/^\s*(?:[-*+]|\d+\.)\s+/gm, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();

const FINISHED = new Set(['done', 'idle']);
const HANDOFF_MS = 60_000;

// `model` is the list of next steps from the model, if any have landed.
export function summarize(agent, transcript, question, { vocab = DEFAULT_VOCAB, model = null } = {}) {
  const rules = suggest({ status: agent.status, question, transcript, cwd: agent.cwd, vocab });
  const suggestions = model && !question ? mergeSuggestions(rules, model) : rules;
  const last = transcript?.turns?.at(-1);
  if (!last) return { ...EMPTY, question, suggestions };
  const lastPara = last.answer.split(/\n\s*\n/).at(-1) || '';
  const running = [...last.steps].reverse().find(s => s.ok === null) || last.steps.at(-1);
  return {
    lastPrompt: clip(plain(last.prompt), 140),
    summary: lastPara ? clip(plain(lastPara), 220) : null,
    live: agent.status === 'working' && running ? running.label : null,
    steps: last.steps.length,
    files: Object.keys(last.files).length,
    endedAt: last.endedAt ?? null,
    question,
    suggestions,
  };
}

// herdr agent names: a lowercase letter first, then [a-z0-9_-], at most 32. The tab
// part is lowercased too, since tab ids go t9, tA, tB… once a space has had ten tabs.
function agentName(label, tabId) {
  const slug = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^[^a-z]+|-+$/g, '').slice(0, 24) || 'agent';
  return `${slug}-t${tabId.split(':t')[1]}`.toLowerCase();
}

export class Hub extends EventEmitter {
  #raw = new Map();     // id -> agent as herdr reports it
  #extra = new Map();   // id -> summary fields
  #tx = new Map();      // id -> { path, mtimeMs, transcript }
  #questions = new Map(); // id -> question parsed off the screen
  #menus = new Set();     // ids herdr calls done/idle that have a menu open
  #screenAt = new Map();  // id -> when a finished agent's screen was last checked
  #texts = new Map();     // transcript path -> { mtimeMs, texts } for search
  #sessions = [];
  #spaces = [];
  #polling = null;
  #timer = null;
  #running = false;
  #nudged = false;

  #handoff = new Map(); // id -> { sentAt, sawWorking } after sending a queued message
  #noAgentSince = new Map(); // id -> when a queued-for pane was first seen with herdr's launch still pending

  constructor({ sessions, rpc = defaultRpc, claudeDir, intervalMs = 1500, vocab = DEFAULT_VOCAB, nextSteps = null, queue = null, recheckMs = 10_000, pauseMs = 300, nudgeMs = 150, detectMs = 8000, staleLaunchMs = 5 * 60_000, copies = { make: makeCopy, list: listCopies, state: copyState, remove: removeCopy } }) {
    super();
    this.gitCopies = copies;
    this.nudgeMs = nudgeMs;
    this.pauseMs = pauseMs;
    this.detectMs = detectMs;
    this.staleLaunchMs = staleLaunchMs;
    this.recheckMs = recheckMs;
    this.queue = queue;
    this.vocab = vocab;
    this.nextSteps = nextSteps;
    this.listSessions = sessions;
    this.rpc = rpc;
    this.claudeDir = claudeDir;
    this.intervalMs = intervalMs;
  }

  // The agent as the phone sees it: blocked while a menu is open, whatever herdr says.
  #view(id) {
    const a = this.#raw.get(id);
    return a && this.#menus.has(id) ? { ...a, status: 'blocked' } : a;
  }
  #merged(id) { return { ...this.#view(id), ...(this.#extra.get(id) || EMPTY), queue: this.queue?.list(id) ?? [] }; }
  agents() { return [...this.#raw.keys()].map(id => this.#merged(id)); }
  sessions() { return this.#sessions; }
  spaces() { return this.#spaces; }

  poll() {
    // Never run two polls at once; a caller during a poll waits for that one.
    this.#polling ||= this.#pollOnce().finally(() => { this.#polling = null; });
    return this.#polling;
  }

  async #pollOnce() {
    const { agents, sessions, spaces = [] } = await listAllAgents(this.listSessions(), this.rpc);
    const events = diffAgents(this.#raw, agents);
    this.#raw = new Map(agents.map(a => [a.id, a]));
    this.#sessions = sessions;
    if (JSON.stringify(spaces) !== JSON.stringify(this.#spaces)) {
      this.#spaces = spaces;
      this.emit('change', { type: 'spaces', spaces });
    }
    const moved = new Set(events.filter(e => e.agent).map(e => e.agent.id));
    for (const e of events) if (e.type === 'removed') { this.#extra.delete(e.id); this.#tx.delete(e.id); this.#questions.delete(e.id); this.#menus.delete(e.id); this.#screenAt.delete(e.id); }

    const enriched = await Promise.all(agents.map(a => this.#enrich(a, moved.has(a.id)).catch(() => false)));
    for (const e of events) this.emit('change', e.agent ? { ...e, agent: this.#merged(e.agent.id) } : e);
    agents.forEach((a, i) => {
      if (enriched[i] && !moved.has(a.id)) this.emit('change', { type: 'changed', agent: this.#merged(a.id), from: a.status });
    });
    if (this.queue) await this.#drain(agents, sessions);
  }

  // Sends the next queued message to each agent that has finished its turn. After a
  // send, waits until the agent has been seen working (or a minute has passed)
  // before sending another, so two messages never land in the same turn.
  async #drain(agents, sessions) {
    const running = new Set(sessions.filter(s => s.running).map(s => s.name));
    const live = new Set(agents.map(a => a.id));
    for (const id of this.queue.ids()) if (!running.has(id.split('/')[0])) live.add(id);
    for (const id of this.queue.prune(live)) console.error(`dropped queued messages for ${id}: agent is gone`);

    // A launch that never got Claude running (say the shell ate the command) leaves a
    // pane herdr still lists as pending. Its queue would wait forever, so give up on it.
    const now = Date.now();
    for (const a of agents) {
      if (!a.launchPending || !this.queue.list(a.id).length) { this.#noAgentSince.delete(a.id); continue; }
      const since = this.#noAgentSince.get(a.id) ?? now;
      this.#noAgentSince.set(a.id, since);
      if (now - since < this.staleLaunchMs) continue;
      for (const item of this.queue.list(a.id)) this.queue.remove(a.id, item.id);
      this.#noAgentSince.delete(a.id);
      console.error(`dropped queued messages for ${a.id}: Claude never started in it`);
      this.emit('change', { type: 'changed', agent: this.#merged(a.id), from: a.status });
    }

    for (const a of agents) {
      const h = this.#handoff.get(a.id);
      if (a.status === 'working') { if (h) h.sawWorking = true; continue; }
      if (a.status !== 'done' && a.status !== 'idle') continue;
      if (this.#menus.has(a.id)) continue; // typing would land in the menu
      const next = this.queue.list(a.id)[0];
      if (!next) { this.#handoff.delete(a.id); continue; }
      if (h && !h.sawWorking && now - h.sentAt < HANDOFF_MS) continue;
      try {
        await this.prompt(a.id, next.text);
        this.queue.remove(a.id, next.id);
        this.#handoff.set(a.id, { sentAt: now, sawWorking: false });
        this.emit('change', { type: 'changed', agent: this.#merged(a.id), from: a.status });
      } catch (e) {
        console.error(`could not send queued message to ${a.id}: ${e.message}`);
        this.#handoff.set(a.id, { sentAt: now, sawWorking: false }); // retry in a minute
      }
    }
  }

  enqueue(id, text) {
    if (!this.queue) throw new HerdrError('not_found', 'Queueing is not enabled.');
    if (!this.#raw.has(id)) throw new HerdrError('not_found', `No agent ${id}`);
    let item;
    try { item = this.queue.add(id, text); } catch (e) { throw new HerdrError('bad_queue', e.message); }
    this.emit('change', { type: 'changed', agent: this.#merged(id), from: this.#raw.get(id).status });
    return item;
  }

  unqueue(id, itemId) {
    if (!this.queue?.remove(id, itemId)) return false;
    if (this.#raw.has(id)) this.emit('change', { type: 'changed', agent: this.#merged(id), from: this.#raw.get(id).status });
    return true;
  }

  // Returns true when the summary fields changed.
  async #enrich(agent, statusMoved) {
    const socket = this.#socketFor(agent);
    let tx = this.#tx.get(agent.id);
    if (!tx || statusMoved || Date.now() - tx.checkedAt >= this.recheckMs) {
      // The pane may now host a different Claude session (e.g. after /clear, which
      // doesn't always change the status), so look again every so often.
      const info = await this.rpc(socket, 'pane.process_info', { pane_id: agent.paneId });
      const found = findTranscript({ processInfo: info.process_info, claudeDir: this.claudeDir });
      if (!tx || tx.path !== found?.path) tx = { path: found?.path ?? null, mtimeMs: -1, transcript: null };
      tx.checkedAt = Date.now();
      this.#tx.set(agent.id, tx);
    }
    if (tx.path) {
      const { mtimeMs } = fs.statSync(tx.path);
      if (mtimeMs !== tx.mtimeMs) { tx.transcript = parseTranscript(readEntries(tx.path)); tx.mtimeMs = mtimeMs; }
    }
    let question = null;
    const hadMenu = this.#menus.has(agent.id);
    if (agent.status === 'blocked') {
      this.#menus.delete(agent.id);
      question = readQuestion(await this.#screen(socket, agent));
    } else if (!FINISHED.has(agent.status)) {
      this.#menus.delete(agent.id);
    } else if (statusMoved || hadMenu || Date.now() - (this.#screenAt.get(agent.id) ?? 0) >= this.recheckMs) {
      // Reading every idle screen each poll is too many calls, so only when the turn
      // just ended, every recheck, and each poll while a menu is open (to see it close).
      this.#screenAt.set(agent.id, Date.now());
      const text = await this.#screen(socket, agent);
      if (menuOnScreen(text)) { this.#menus.add(agent.id); question = readQuestion(text); }
      else this.#menus.delete(agent.id);
    } else {
      question = this.#questions.get(agent.id) ?? null;
    }
    this.#questions.set(agent.id, question);
    const changed = this.#summarize(agent.id);
    return changed || hadMenu !== this.#menus.has(agent.id);
  }

  async #screen(socket, agent) {
    const r = await this.rpc(socket, 'agent.read', { target: agent.paneId, source: 'visible' });
    return r.read?.text ?? r.text ?? '';
  }

  // Recomputes the summary fields from what is cached; true when they changed.
  #summarize(id) {
    const agent = this.#view(id);
    if (!agent) return false;
    const tx = this.#tx.get(id);
    const question = this.#questions.get(id) ?? null;
    const model = this.#modelSteps(agent, tx, question);
    const next = summarize(agent, tx?.transcript, question, { vocab: this.vocab, model });
    const prev = this.#extra.get(id);
    this.#extra.set(id, next);
    return JSON.stringify(prev) !== JSON.stringify(next);
  }

  #modelSteps(agent, tx, question) {
    const transcript = tx?.transcript;
    const turn = transcript?.turns?.at(-1);
    if (!this.nextSteps || question || !FINISHED.has(agent.status) || !turn?.answer) return null;
    const key = `${tx.path}#${transcript.totalTurns}#${turn.answer.length}`;
    const ctx = {
      project: agent.project,
      turn,
      existing: suggest({ status: agent.status, question, transcript, cwd: agent.cwd, vocab: this.vocab }),
      vocab: this.vocab,
    };
    return this.nextSteps.get(key, ctx, () => {
      const now = this.#raw.get(agent.id);
      if (now && this.#summarize(agent.id)) this.emit('change', { type: 'changed', agent: this.#merged(agent.id), from: now.status });
    });
  }

  start() {
    this.#running = true;
    this.#tick();
  }

  #tick = () => {
    this.#timer = null;
    this.#nudged = false;
    this.poll().catch(e => console.error('poll failed:', e.message)).finally(() => {
      if (this.#running) this.#timer = setTimeout(this.#tick, this.#nudged ? this.nudgeMs : this.intervalMs);
    });
  };

  // After the phone does something, look again soon so the new status shows up
  // within a beat instead of after the full interval. One loop only: if a poll is
  // in flight, the loop picks the short delay when it finishes.
  #nudge() {
    if (!this.#running) return;
    this.#nudged = true;
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = setTimeout(this.#tick, this.nudgeMs); }
  }

  stop() { this.#running = false; clearTimeout(this.#timer); }

  #socketFor(agent) {
    const session = this.listSessions().find(s => s.name === agent.session);
    if (!session) throw new HerdrError('unreachable', `herdr session ${agent.session} is gone`);
    return session.socket;
  }

  #target(id) {
    const agent = this.#raw.get(id);
    if (!agent) throw new HerdrError('not_found', `No agent ${id}`);
    return { agent, socket: this.#socketFor(agent) };
  }

  // Searches every agent's whole conversation, not just the turns the phone loads. The first
  // search reads them all (they can be tens of MB); after that only the ones that changed.
  async search(q) {
    const labels = new Map(this.#spaces.map(s => [s.id, s.label]));
    const docs = [], used = new Set();
    for (const a of this.#raw.values()) {
      const file = this.#tx.get(a.id)?.path;
      let texts = [];
      if (file) {
        used.add(file);
        try {
          const { mtimeMs } = fs.statSync(file);
          let have = this.#texts.get(file);
          if (have?.mtimeMs !== mtimeMs) {
            await new Promise(r => setImmediate(r)); // let other requests in between big files
            have = { mtimeMs, texts: searchable(parseTranscript(readEntries(file), { maxTurns: Infinity }).turns) };
            this.#texts.set(file, have);
          }
          texts = have.texts;
        } catch { /* transcript gone; its name can still match */ }
      }
      docs.push({ id: a.id, title: a.title, place: `${labels.get(a.spaceId) || ''} ${a.project} ${a.claudeTitle || ''}`, texts });
    }
    for (const f of this.#texts.keys()) if (!used.has(f)) this.#texts.delete(f);
    return searchDocs(docs, q);
  }

  // all: every turn, for opening an old one from search. Otherwise the last 20.
  async detail(id, { all = false } = {}) {
    if (!this.#raw.has(id)) return null;
    const { agent, socket } = this.#target(id);
    const info = await this.rpc(socket, 'pane.process_info', { pane_id: agent.paneId });
    const found = findTranscript({ processInfo: info.process_info, claudeDir: this.claudeDir });
    const transcript = found ? parseTranscript(readEntries(found.path), all ? { maxTurns: Infinity } : {}) : null;
    if (transcript) findDocs(transcript.turns, { cwd: agent.cwd }).forEach((docs, i) => { transcript.turns[i].docs = docs; });
    return { agent: this.#merged(id), sessionId: found?.sessionId ?? null, transcript };
  }

  // A finished agent can still have a menu open that herdr didn't flag. Text typed
  // into it is lost, so look first and refuse, showing the agent as waiting on you.
  async prompt(id, text) {
    const { agent, socket } = this.#target(id);
    if (FINISHED.has(agent.status)) {
      let screen = '';
      try { screen = await this.#screen(socket, agent); } catch { /* can't look; send anyway */ }
      if (menuOnScreen(screen)) {
        this.#menus.add(id);
        this.#screenAt.set(id, Date.now());
        this.#questions.set(id, readQuestion(screen));
        this.#summarize(id);
        this.emit('change', { type: 'changed', agent: this.#merged(id), from: agent.status });
        throw new HerdrError('menu_open', "Claude has a menu open in that tab, so this wasn't sent. Answer or dismiss it first.");
      }
    }
    await this.rpc(socket, 'agent.prompt', { target: agent.paneId, text });
    this.#nudge();
  }

  #space(spaceId) {
    const space = this.#spaces.find(s => s.id === spaceId);
    if (!space) throw new HerdrError('not_found', `No space ${spaceId}`);
    return space;
  }

  // The folder a space's agents share, even when the first one is in its own copy.
  async #folderOf(space) {
    const { panes = [] } = await this.rpc(this.#socketFor(space), 'pane.list', { workspace_id: space.workspaceId });
    const shared = panes.filter(p => p.cwd && !copyOf(p.cwd));
    return homeFolder((shared.find(p => p.agent) || shared[0] || panes.find(p => p.agent) || panes[0])?.cwd);
  }

  async copies(spaceId) { return this.gitCopies.list(await this.#folderOf(this.#space(spaceId))); }

  // What an agent's copy holds, and how many other agents are in it.
  async copyState(id) {
    const { agent } = this.#target(id);
    const root = copyOf(agent.cwd)?.root;
    if (!root) throw new HerdrError('not_found', "This agent isn't in its own copy.");
    const others = [...this.#raw.values()].filter(a => a.id !== id && copyOf(a.cwd)?.root === root).length;
    return { ...await this.gitCopies.state(agent.cwd), others };
  }

  // Opens a tab in the space, in the folder its agents already work in, starts
  // Claude there and sends the first prompt. Returns the new agent's id.
  // plan: start Claude in plan mode (a brainstorm), so it can't change anything until you approve.
  // copy: { make: true } gives it its own copy of the project, { name } puts it in one that's there.
  async newAgent(spaceId, { label = '', prompt = '', plan = false, copy = null } = {}) {
    const space = this.#space(spaceId);
    const socket = this.#socketFor(space);
    // With nothing to name it from, the tab stays unnamed, so the title is Claude's own once it has one.
    const named = label.trim() || prompt.trim().split(/\s+/).slice(0, 4).join(' ');
    const name = named || 'agent';
    let cwd = await this.#folderOf(space);
    if (copy?.make) cwd = (await this.gitCopies.make(cwd, name)).cwd;
    else if (copy) {
      const there = (await this.gitCopies.list(cwd)).copies?.find(c => c.name === copy.name);
      if (!there) throw new HerdrError('not_found', `The copy ${copy.name} is gone.`);
      cwd = there.path;
    }
    let made;
    try { made = await this.rpc(socket, 'tab.create', { workspace_id: space.workspaceId, ...(cwd ? { cwd } : {}), ...(named ? { label: named } : {}) }); } catch (e) {
      if (copy?.make) await this.gitCopies.remove(cwd).catch(() => {}); // nobody is in it
      throw e;
    }
    const pane = made.root_pane.pane_id;
    return { id: `${space.session}/${pane}`, ...await this.#launch(socket, `${space.session}/${pane}`, agentName(name, made.tab.tab_id), pane, prompt, plan) };
  }

  // Opens a new herdr workspace in a folder on this Mac and starts Claude in it.
  // Goes to the default session unless told otherwise. Returns the space and agent ids.
  async newSpace({ session = '', label = '', cwd = '', prompt = '', plan = false } = {}) {
    const dir = cwd.trim().replace(/^~(?=$|\/)/, os.homedir());
    let isDir = false;
    try { isDir = !!dir && fs.statSync(dir).isDirectory(); } catch { /* missing */ }
    if (!isDir) throw new HerdrError('bad_folder', `No folder ${cwd || '(empty)'} on this Mac.`);
    const all = this.listSessions();
    const s = session ? all.find(x => x.name === session) : all.find(x => x.name === 'default') || all[0];
    if (!s) throw new HerdrError('not_found', `No herdr session ${session || 'running'}`);
    const name = label.trim() || path.basename(path.resolve(dir));
    const made = await this.rpc(s.socket, 'workspace.create', { label: name, cwd: dir, focus: false });
    const pane = made.root_pane.pane_id;
    const id = `${s.name}/${pane}`;
    return { spaceId: `${s.name}/${made.workspace.workspace_id}`, id, ...await this.#launch(s.socket, id, agentName(name, made.tab.tab_id), pane, prompt, plan) };
  }

  // Closes the herdr workspace, which ends every pane in it.
  async closeSpace(spaceId) {
    const space = this.#space(spaceId);
    await this.rpc(this.#socketFor(space), 'workspace.close', { workspace_id: space.workspaceId });
    this.poll().catch(() => {});
  }

  // Starts Claude and sends the first prompt. If Claude stops on a question while
  // starting (e.g. "trust this folder?"), the prompt waits in the queue until it's
  // answered, and the result says { waiting: true } so the phone can show it.
  async #launch(socket, id, name, pane, prompt, plan = false) {
    const text = prompt.trim();
    try {
      await this.#startClaude(socket, name, pane, plan);
    } catch (e) {
      if (e.code !== 'agent_not_ready' || (text && !this.queue)) throw e;
      await this.poll().catch(() => {});
      if (text) this.queue.add(id, text);
      return { waiting: true };
    }
    if (text) await this.#firstPrompt(socket, pane, text);
    this.poll().catch(() => {});
    return {};
  }

  // Claude can call itself ready and still drop what's typed while it finishes starting,
  // so have herdr watch for it to get to work (it gives up after 5s) and try again if it
  // doesn't. Slash commands go once: many never show as working.
  async #firstPrompt(socket, pane, text) {
    if (/^[/!]/.test(text)) return this.rpc(socket, 'agent.prompt', { target: pane, text });
    const start = text.split('\n')[0].slice(0, 20).trim();
    for (let tries = 0; tries < 3; tries++) {
      // Typed but not sent (or sent, and slow to show it): Enter does no harm, a second copy would.
      const screen = tries ? await this.#screen(socket, { paneId: pane }).catch(() => '') : '';
      if (screen.includes(start) || screen.includes('[Pasted text')) {
        await this.rpc(socket, 'agent.send_keys', { target: pane, keys: ['enter'] });
        return;
      }
      try {
        return await this.rpc(socket, 'agent.prompt', { target: pane, text, wait: { until: ['working', 'blocked'], timeout_ms: 8000 } });
      } catch (e) {
        if (e.code !== 'agent_prompt_stalled') throw e;
        console.error(`first message to ${pane} did not land (try ${tries + 1})`);
      }
    }
    throw new HerdrError('prompt_lost', "Claude started, but your message didn't reach it. Open the new tab and send it there.");
  }

  // herdr won't start an agent until the new tab's shell is at its prompt, and
  // agent.start returns before Claude is up, so wait on both. herdr sees Claude within
  // a second when it starts; if it hasn't after detectMs, the shell never ran it (say
  // a prompt from the shell ate the command), so say what's on the screen instead of
  // waiting out the full 30s.
  async #startClaude(socket, name, pane, plan = false) {
    const pause = () => new Promise(r => setTimeout(r, this.pauseMs));
    for (let i = 0; ; i++) {
      try { await this.rpc(socket, 'agent.start', { name, kind: 'claude', pane_id: pane, timeout_ms: 60_000, ...(plan ? { args: ['--permission-mode', 'plan'] } : {}) }); break; } catch (e) {
        if (e.code !== 'agent_pane_busy' || i >= 50) throw e;
        await pause();
      }
    }
    const started = Date.now();
    let seen = false;
    for (let i = 0; i < 100; i++) {
      const { agent } = await this.rpc(socket, 'agent.get', { target: pane }).catch(() => ({}));
      if (agent?.interactive_ready) return;
      if (agent?.agent_status === 'blocked') throw new HerdrError('agent_not_ready', 'Claude stopped on a question while starting.');
      seen ||= !!agent?.agent || (!!agent?.agent_status && agent.agent_status !== 'unknown');
      if (!seen && Date.now() - started >= this.detectMs) throw await this.#didNotStart(socket, pane);
      await pause();
    }
    throw new HerdrError('agent_not_ready', 'Claude did not finish starting.');
  }

  async #didNotStart(socket, pane) {
    let tail = '';
    try {
      const r = await this.rpc(socket, 'agent.read', { target: pane, source: 'visible' });
      tail = (r?.read?.text || '').split('\n').map(l => l.trimEnd()).filter(Boolean).slice(-3).join(' / ');
    } catch { /* screen unreadable */ }
    return new HerdrError('agent_did_not_start', `Claude didn't start in the new tab.${tail ? ` Its screen: ${clip(tail, 200)}` : ''}`);
  }

  // Names the agent by labelling its herdr pane, so herdr shows the name too. Empty clears it.
  async rename(id, name) {
    const { agent, socket } = this.#target(id);
    await this.rpc(socket, 'pane.rename', { pane_id: agent.paneId, label: name.trim() || null });
    this.#nudge();
  }

  // Ends the agent's Claude session by closing its pane; herdr drops the tab with its last pane.
  // removeCopy: also remove its copy of the project. Refuses, closing nothing, if that would
  // lose work or pull the folder out from under another agent.
  async closeAgent(id, { removeCopy: remove = false } = {}) {
    const { agent, socket } = this.#target(id);
    if (remove) {
      const c = await this.copyState(id);
      if (c.files || c.commits || c.others) throw new HerdrError('copy_in_use', 'Something changed in its copy since you looked, so nothing was closed. Try again.');
    }
    await this.rpc(socket, 'pane.close', { pane_id: agent.paneId });
    this.#nudge();
    if (!remove) return {};
    await new Promise(r => setTimeout(r, this.pauseMs)); // let what ran there stop first
    try { await this.gitCopies.remove(agent.cwd); return { removed: true }; } catch (e) { return { removed: false, why: e.message }; }
  }

  // The pane as it looks right now, with colors. `lines` asks for scrollback as well; herdr may
  // scroll the app in the pane to collect it, so that's for when you ask, never for polling.
  async screen(id, { lines } = {}) {
    const { agent, socket } = this.#target(id);
    const r = await this.rpc(socket, 'agent.read', { target: agent.paneId, ...(lines ? { source: 'recent', lines } : { source: 'visible' }), format: 'ansi' });
    return { text: r.read?.text ?? '' };
  }

  // Types into the pane as if at the keyboard: no Enter, and no check for an open menu,
  // since the terminal view shows you where it lands.
  async type(id, text) {
    const { agent, socket } = this.#target(id);
    await this.rpc(socket, 'pane.send_text', { pane_id: agent.paneId, text });
    this.#nudge();
  }

  async keys(id, keys) {
    const { agent, socket } = this.#target(id);
    await this.rpc(socket, 'agent.send_keys', { target: agent.paneId, keys });
    this.#nudge();
  }
}
