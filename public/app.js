import { mdBlocks } from './md.js';
import { badgeCount, groupAgents, isSeen, isDone, turnKey, spaceTiles, spaceAgents, arrangeSpaces, hasLanded, sendSettled, placeLine, starredAgents, toggleStar } from './herd.js';
import { activity, settle } from './activity.js';
import { marked } from './find.js';
import { ansiRows, rowsHtml } from './term.js';
import { patchRows, changesLine, pushButton } from './diff.js';
import { whereOptions, closeCopy, bringPrompt, holds } from './own.js';
import { Drafts, joined } from './drafts.js';
import { withImages, splitImages, oneLine, uploadShot } from './attach.js';
import { clip, copyClip } from './copy.js';
import { browserSupport, currentSubscription, enable as enablePush, disable as disablePush, worker as pushWorker } from './push.js';
import { recordingType, releaseOutcome, spokenDraft, routeTitle, autoGo, brainstormPrompt, spokenIntent, AUTO_GO_MS, CANCEL_PX } from './voice.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const base = p => (p || '').split('/').pop();

const state = {
  agents: new Map(),
  sessions: [],
  filter: localGet('whistle.filter') || 'all',
  openId: null,
  spaceId: null,       // the space page that's open, or the one the open agent lives in
  spaces: [],
  detail: null,
  showAllTurns: false,
  sent: new Set(),     // agents we just sent to, shown dimmed until herdr reports work
  stopArmed: null,
  marks: {},          // { agentId: { seen, done } } per turn, saved on the server
  hidden: localList('whistle.hidden'), // space ids hidden from home, saved on the server
  starred: localList('whistle.starred'), // agent ids you starred, in order, saved on the server
  showHidden: false,
  details: new Map(),  // agentId -> last detail, so reopening an agent paints at once
  pending: null,       // { id, text, after, at } a message sent but not yet in the transcript
  changes: new Map(),  // agentId -> what a push would send, as last read from git
  reviewId: null,      // the agent whose changes page is open
  review: null,        // that page: { c, open: Set of paths, patches: Map, error }
  termId: null,        // the agent whose terminal is open
  term: null,          // that page: { text, old, timer, busy }
  found: null,         // search on the home screen: { q, terms, results, error }, or null when it's closed
  fromHome: null,      // the agent opened from home (or its search), so Back returns there rather than to the space
  jump: null,          // { id, at } a turn to scroll to once it's here
  hit: null,           // when the turn found by search started, to keep it marked
  wholeId: null,       // the agent whose whole conversation is loaded, not just the last turns
  openStrips: new Set(), // turns whose step list is open, by when they started
};

function localList(k) { try { return JSON.parse(localGet(k)) || []; } catch { return []; } }

function setHidden(list) {
  state.hidden = list;
  localSet('whistle.hidden', JSON.stringify(list));
  fetch('/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ hidden: list }) }).catch(() => {});
  render();
}

function setStarred(list) {
  state.starred = list;
  localSet('whistle.starred', JSON.stringify(list));
  fetch('/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ starred: list }) })
    .then(r => { if (!r.ok) throw new Error(`HTTP ${r.status}`); })
    .catch(e => toast(`Star not saved: ${e.message}`));
  render();
}

function star(id) {
  const was = state.starred, on = !was.includes(id);
  setStarred(toggleStar(was, id, [...state.agents.values()], state.sessions));
  navigator.vibrate?.(8);
  const name = state.agents.get(id)?.title || 'agent';
  if (on) toast(`Starred ${name}`);
  else toast(`Unstarred ${name}`, { label: 'Undo', run: () => setStarred(was) }); // back in its old place
}

// The saved filter, unless its session is gone, then All (the choice stays saved).
function activeFilter() {
  if (state.filter === 'all' || !state.sessions.length) return state.filter;
  return state.sessions.some(s => s.name === state.filter) ? state.filter : 'all';
}

// The filter lives on the server per Tailscale user, so a Safari tab, the home-screen
// app and other devices agree. Local storage is only for a fast first paint.
function setFilter(f, { save = true } = {}) {
  state.filter = f;
  localSet('whistle.filter', f);
  if (save) fetch('/api/prefs', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ filter: f }) }).catch(() => {});
  render();
}

function loadMarks() {
  api('/api/marks').then(m => { state.marks = m; render(); }).catch(() => {});
}

// Optimistic: update locally, then tell the server.
function mark(id, kind) {
  const a = state.agents.get(id);
  if (!a) return;
  const turn = turnKey(a);
  const entry = { ...state.marks[id] };
  if (kind === 'undone') delete entry.done; else entry[kind] = turn;
  state.marks = { ...state.marks, [id]: entry };
  fetch('/api/marks', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, kind, turn }) }).catch(() => {});
}

function markDone(id) {
  const a = state.agents.get(id);
  mark(id, 'seen');
  mark(id, 'done');
  if (state.openId === id) location.hash = spaceHash(a);
  else render();
  toast(`Done with ${a?.title || a?.project || 'agent'}`, { label: 'Undo', run: () => { mark(id, 'undone'); render(); } });
}

function loadPrefs() {
  api('/api/prefs').then(p => {
    if (Array.isArray(p.hidden)) { state.hidden = p.hidden; localSet('whistle.hidden', JSON.stringify(p.hidden)); }
    if (Array.isArray(p.starred)) { state.starred = p.starred; localSet('whistle.starred', JSON.stringify(p.starred)); }
    if (p.filter && p.filter !== state.filter) setFilter(p.filter, { save: false }); else render();
  }).catch(() => {});
}

function localGet(k) { try { return localStorage.getItem(k); } catch { return null; } }
function localSet(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }

// ---------- data ----------
async function api(path, body, { timeoutMs = 0 } = {}) {
  const opts = body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {};
  if (timeoutMs) opts.signal = AbortSignal.timeout(timeoutMs);
  let r;
  try { r = await fetch(path, opts); } catch (e) {
    if (e.name === 'TimeoutError') throw Object.assign(new Error('no answer from the Mac in time. Claude may still be starting; check the space.'), { code: 'timeout' });
    throw e;
  }
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(data.error?.message || `HTTP ${r.status}`), { code: data.error?.code, status: r.status });
  return data;
}

let es = null;
function connect() {
  es?.close();
  es = new EventSource('/api/events');
  es.addEventListener('snapshot', e => {
    const d = JSON.parse(e.data);
    if (!state.version) state.version = d.version;
    else if (d.version && d.version !== state.version) updateReady();
    const was = state.agents;
    state.agents = new Map(d.agents.map(a => [a.id, a]));
    for (const id of state.sent) if (sendSettled(was.get(id), state.agents.get(id))) state.sent.delete(id);
    state.sessions = d.sessions;
    state.spaces = d.spaces || [];
    render();
    // A snapshot comes on every (re)connect, and iOS drops the stream while the phone
    // is locked, so the open conversation may have missed whole answers meanwhile.
    if (state.openId) refreshDetailSoon();
    if (state.reviewId) loadReview();
  });
  es.addEventListener('change', e => {
    const ev = JSON.parse(e.data);
    if (ev.type === 'spaces') { state.spaces = ev.spaces; return render(); }
    if (ev.type === 'removed') state.agents.delete(ev.id);
    else {
      if (sendSettled(state.agents.get(ev.agent.id), ev.agent)) state.sent.delete(ev.agent.id);
      state.agents.set(ev.agent.id, ev.agent);
    }
    render();
    if (state.openId && (ev.agent?.id === state.openId || ev.id === state.openId)) refreshDetailSoon();
  });
  es.onerror = () => { $('#count').textContent = 'Reconnecting…'; };
}

// ---------- updates ----------
// A deploy restarts the server; the stream reconnects with a new app version.
// Reload right away unless you're mid-reply, then offer it instead.
let updatePending = false;
function updateReady() {
  updatePending = true;
  if (safeToReload()) location.reload();
  else toast('Whistle was updated', { label: 'Reload', run: () => location.reload() }, 60_000);
}
const safeToReload = () => $('#rec').hidden && !$('#draft').value.trim() && !$('#t-in').value && !state.found && !anyPics() && document.activeElement?.id !== 'draft' && !document.querySelector('.sheet:not([hidden]),.viewer');

// The home-screen app has no browser pull-to-refresh, so do it here.
function pullToRefresh(scroller) {
  const ptr = $('#ptr');
  let y0 = null, dy = 0;
  scroller.addEventListener('touchstart', e => { y0 = scroller.scrollTop <= 0 ? e.touches[0].clientY : null; dy = 0; }, { passive: true });
  scroller.addEventListener('touchmove', e => {
    if (y0 === null) return;
    dy = Math.max(0, (e.touches[0].clientY - y0) * 0.5);
    if (scroller.scrollTop > 0) { y0 = null; dy = 0; }
    ptr.hidden = dy < 8;
    ptr.style.transform = `translate(-50%, ${Math.min(dy, 90)}px)`;
    ptr.textContent = dy > 70 ? 'Release to refresh' : 'Pull to refresh';
  }, { passive: true });
  scroller.addEventListener('touchend', () => {
    if (y0 === null) return;
    y0 = null;
    if (dy > 70) { ptr.textContent = 'Refreshing…'; location.reload(); } else ptr.hidden = true;
  });
}

// ---------- actions ----------
// Optimistic: the card dims and the toast shows on the tap, and undo if herdr says no.
// In the agent's own conversation there's no toast: your message shows up there itself.
async function act(id, chip) {
  const a = state.agents.get(id);
  navigator.vibrate?.(8);
  state.sent.add(id);
  if (chip.text) showPending(id, chip.text);
  if (!chip.quiet && state.openId !== id) toast(`Sent to ${a?.project || 'agent'}: ${chip.label || chip.text}`);
  render();
  try {
    if (chip.keys) await api(`/api/agents/${encodeURIComponent(id)}/keys`, { keys: chip.keys });
    else await api(`/api/agents/${encodeURIComponent(id)}/prompt`, { text: chip.text });
  } catch (e) {
    state.sent.delete(id);
    if (state.pending?.id === id) state.pending = null;
    render();
    toast(notSent(e));
  }
}

function notSent(e) {
  if (e.code === 'agent_blocked') return 'It is waiting on a question. Answer it first.';
  if (e.code === 'menu_open') return e.message;
  return `Not sent: ${e.message}`;
}

// Your message shows in the conversation the moment you send it. If it still isn't
// in the transcript after 20s and Claude never started working, it was lost on the
// way (say into a menu Whistle couldn't see), so say so rather than just dropping it.
function showPending(id, text) {
  const p = state.pending = { id, text, after: state.agents.get(id)?.endedAt ?? null, at: Date.now() };
  setTimeout(() => {
    if (state.pending !== p) return;
    state.pending = null;
    const seen = state.openId === id && hasLanded(p, state.detail?.transcript?.turns);
    if (state.openId === id && !seen && state.agents.get(id)?.status !== 'working') toast("That message never reached Claude. Check its tab in herdr.");
    render();
  }, 20_000);
}

function stop(id) {
  if (state.stopArmed === id) {
    state.stopArmed = null;
    return act(id, { keys: ['esc'], label: 'Stop' });
  }
  state.stopArmed = id;
  toast('Tap Stop again to interrupt');
  setTimeout(() => { if (state.stopArmed === id) { state.stopArmed = null; render(); } }, 3000);
  render();
}

// /clear throws the conversation away, so it asks first.
function clearSession(id) {
  const a = state.agents.get(id);
  confirmSheet({
    title: 'Start a new session?',
    body: `Clears the conversation in ${a?.project || 'this agent'} (/clear). The agent keeps running in the same pane.`,
    label: 'Clear and start fresh',
    run: async () => {
      try {
        await api(`/api/agents/${encodeURIComponent(id)}/prompt`, { text: '/clear' });
        toast('Started a fresh session');
        // Claude takes a moment to switch transcripts; look a few times.
        for (const ms of [500, 1500, 3000, 6000]) setTimeout(() => { if (state.openId === id) loadDetail(); }, ms);
      } catch (e) {
        toast(e.code === 'agent_blocked' ? 'It is waiting on a question. Answer it first.' : `Not cleared: ${e.message}`);
      }
    },
  });
}

function confirmSheet({ title, body, label, run, danger = true }) {
  closeSheet();
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('div'), { className: 'sheet confirm' });
  sheet.innerHTML = `<b class="ct">${esc(title)}</b><p>${esc(body)}</p>
    <button class="${danger ? 'danger' : 'go'}" data-ok>${esc(label)}</button>
    <button data-cancel>Cancel</button>`;
  scrim.onclick = closeSheet;
  sheet.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    closeSheet();
    if (b.dataset.ok !== undefined) run();
  };
  document.body.append(scrim, sheet);
}

// ---------- herd ----------
// Finished agents read "New" until you've opened them (or seen them in herdr).
const pillText = a => ({ blocked: 'Asking', working: 'Working' }[a.status] || (isSeen(a, state.marks) ? 'Finished' : 'New'));
const pillClass = a => (a.status === 'done' || a.status === 'idle' ? (isSeen(a, state.marks) ? 'idle' : 'done') : a.status);
const pillHtml = a => `<span class="pill ${pillClass(a)}">${pillText(a)}</span>`;
const doneChip = id => `<button class="chip ghost" data-done="${esc(id)}">Done</button>`;

function ago(iso) {
  if (!iso) return '';
  const s = Math.max(0, (Date.now() - Date.parse(iso)) / 1000);
  if (s < 60) return 'now';
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function visible() {
  const f = activeFilter();
  return [...state.agents.values()].filter(a => f === 'all' || a.session === f);
}

// `full` shows what a model button will actually send under its label.
function chipHtml(id, chips, { full = false } = {}) {
  return chips.map((c, i) => {
    const hint = c.hint || (full && c.text && c.text.toLowerCase() !== c.label.toLowerCase() ? c.text : '');
    return `<button class="chip${c.primary ? ' primary' : ''}${c.source === 'model' ? ' model' : ''}" data-act="${esc(id)}" data-i="${i}">${esc(c.label)}${hint ? `<small>${esc(hint)}</small>` : ''}</button>`;
  }).join('');
}

function sessionTag(a) { return a.session !== 'default' ? `<span class="tag">${esc(a.session)}</span>` : ''; }

const inFilter = x => activeFilter() === 'all' || x.session === activeFilter();
// The agent's folder, unless you're in a space of the same name, whose heading already says it.
function projTag(a) {
  const here = state.spaceId && state.spaces.find(x => x.id === state.spaceId)?.label;
  return (here && here.toLowerCase() === a.project.toLowerCase() ? '' : `<span class="proj">${esc(a.project)}</span>`) + (a.copy ? '<span class="tag">Own copy</span>' : '');
}
const spaceHash = a => (a?.spaceId ? `s=${encodeURIComponent(a.spaceId)}` : '');

// ---------- search ----------
// Searches every session, whatever the filter says. Results show as you type.
let findT, findSeq = 0;
function findSoon(ms = 200) { clearTimeout(findT); findT = setTimeout(runFind, ms); }
async function runFind() {
  if (!state.found) return;
  const q = $('#find').value.trim(), seq = ++findSeq;
  if (q.length < 2) { state.found = { q: '', terms: [], results: null }; return render(); }
  let next;
  try { next = { q, ...await api(`/api/search?q=${encodeURIComponent(q)}`, null, { timeoutMs: 15_000 }) }; } catch (e) { next = { q, terms: [], results: null, error: e.code === 'timeout' ? 'No answer from the Mac. Try again.' : `Couldn't search: ${e.message}` }; }
  if (seq !== findSeq || !state.found) return;
  state.found = next;
  $('#found-scroll').scrollTop = 0;
  render();
}
function closeFind() {
  clearTimeout(findT);
  findSeq++;
  state.found = null;
  $('#find').value = '';
  $('#find').blur();
  render();
}

const WHO = { you: 'You', claude: 'Claude', file: 'File' };
function foundHtml() {
  const f = state.found;
  if (f.error) return `<p class="empty">${esc(f.error)}</p>`;
  if (!f.results) return '<p class="empty">Finds agents by name, space, what you or Claude said, and files changed.</p>';
  const here = f.results.filter(r => state.agents.has(r.id));
  if (!here.length) return `<p class="empty">No open agent mentions “${esc(f.q)}”.</p>`;
  return here.map(r => {
    const a = state.agents.get(r.id), space = state.spaces.find(x => x.id === a.spaceId)?.label || a.project;
    return `<article class="card found">
      <div class="meta"><span class="pill ${pillClass(a)}">${esc(pillText(a))}</span>${sessionTag(a)}<span class="proj">${marked(space, f.terms)}</span><span class="ago">${a.endedAt ? ago(a.endedAt) : ''}</span></div>
      <button class="open" data-open="${esc(a.id)}"><h2>${marked(a.title || a.project, f.terms)}</h2></button>
      ${r.hits.map(h => `<button class="fhit" data-open="${esc(a.id)}" data-at="${esc(h.at || '')}"><small>${WHO[h.who]}${h.at ? ` · ${ago(h.at)}` : ''}</small><span>${marked(h.text, f.terms)}</span></button>`).join('')}
      ${r.more ? `<small class="fmore">${r.more} more in this conversation</small>` : ''}
    </article>`;
  }).join('');
}

function renderFind() {
  const on = !!state.found;
  $('#find-x').hidden = !on;
  $('#found-scroll').hidden = !on;
  $('#herd-scroll').hidden = on;
  $('#sessions').hidden = on;
  if (on) $('#found').innerHTML = foundHtml();
}

function renderHerd() {
  renderFind();
  const list = visible();
  // Asking stays on top across every space; everything else is one square per space.
  const { asking, working } = groupAgents(list, state.marks);
  const tiles = spaceTiles(state.spaces.filter(inFilter), list, state.marks);
  const fresh = tiles.reduce((n, t) => n + t.fresh, 0);

  $('#count').textContent = [asking.length && `${asking.length} asking`, fresh && `${fresh} new`, working.length && `${working.length} working`].filter(Boolean).join(' · ') || 'All quiet';

  const counts = new Map();
  for (const sp of state.spaces) counts.set(sp.session, (counts.get(sp.session) || 0) + 1);
  $('#sessions').innerHTML = [{ name: 'all', running: true }, ...state.sessions].map(s => {
    const n = s.name === 'all' ? state.spaces.length : counts.get(s.name) || 0;
    return `<button data-filter="${esc(s.name)}" aria-pressed="${activeFilter() === s.name}" class="${s.running ? '' : 'down'}">${s.name === 'all' ? 'All' : esc(s.name)} · ${n}</button>`;
  }).join('');

  // Active spaces (asking, working, new) are wide rows on top; quiet ones are squares.
  const stars = starredAgents(state.starred, [...state.agents.values()]); // from every session: you picked these yourself
  $('#g-starred').hidden = !stars.length;
  $('#starred').innerHTML = stars.map(starRow).join('');
  const { active, quiet, hidden } = arrangeSpaces(tiles, state.hidden);
  $('#g-asking').hidden = !asking.length;
  $('#asking').innerHTML = asking.map(card).join('');
  $('#g-active').hidden = !active.length;
  $('#active').innerHTML = active.map(t => wide(t, list)).join('');
  $('#quiet-h').textContent = active.length ? 'Quiet' : 'Spaces';
  $('#g-spaces').hidden = !quiet.length && !!(active.length || hidden.length);
  $('#tiles').innerHTML = quiet.map(t => tile(t)).join('') || '<p class="empty">No herdr spaces running.</p>';
  $('#g-hidden').hidden = !hidden.length;
  $('#hidden-t').textContent = `${state.showHidden ? '▾' : '▸'} Hidden · ${hidden.length}`;
  $('#hidden-t').setAttribute('aria-expanded', String(state.showHidden));
  $('#hidden').hidden = !state.showHidden;
  $('#hidden').innerHTML = state.showHidden ? hidden.map(t => tile(t, { dim: true })).join('') : '';
  $('#hint').hidden = tiles.length < 2;
  bindSwipes();
}

const statusSpans = t => [
  t.asking && `<span class="d-ask">${t.asking} asking</span>`,
  t.working && `<span class="d-wk">${t.working} working</span>`,
  t.fresh && `<span class="d-new">${t.fresh} new</span>`,
].filter(Boolean).join('');

// What an agent is asking, doing, or last said.
const nowLine = a => (a.status === 'blocked' ? a.question?.question : a.status === 'working' ? a.live : a.summary);

const STAR = '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linejoin="round" aria-hidden="true"><path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1.1 6.2-5.6-3-5.6 3 1.1-6.2L3 9.6l6.2-.9z"/></svg>';

// A starred conversation on home: tap to jump in, tap the star to take it off.
function starRow(a) {
  const name = a.title || a.project, space = state.spaces.find(x => x.id === a.spaceId)?.label || a.project;
  return `<div class="starred" data-id="${esc(a.id)}">
    <button class="go" data-open="${esc(a.id)}">
      <span class="hd"><b>${esc(name)}</b>${pillHtml(a)}</span>
      <span class="ln">${esc([space, drafts.get(a.id) ? 'Draft' : '', nowLine(a)].filter(Boolean).join(' · '))}</span>
    </button>
    <button class="star" data-star="${esc(a.id)}" aria-label="Unstar ${esc(name)}" aria-pressed="true">${STAR}</button>
  </div>`;
}

// The strip under a conversation's title: every starred one, to go straight from one to the next.
let switchHtml = '';
function renderSwitch(a) {
  const stars = starredAgents(state.starred, [...state.agents.values()]);
  const bar = $('#s-switch'), was = bar.dataset.at;
  const html = stars.map(x => `<button data-open="${esc(x.id)}" class="${pillClass(x)}"${x.id === a.id ? ' aria-current="page"' : ''}><i role="img" aria-label="${esc(pillText(x))}"></i><span>${esc(x.title || x.project)}</span></button>`).join('');
  bar.hidden = !stars.some(x => x.id !== a.id);
  if (html !== switchHtml) bar.innerHTML = switchHtml = html;
  if (was === a.id) return; // same conversation: leave the strip where you scrolled it
  bar.dataset.at = a.id;
  const here = $('[aria-current]', bar);
  if (here) bar.scrollLeft = here.offsetLeft - (bar.clientWidth - here.offsetWidth) / 2;
}

// A wide row for an active space: what's going on, and the agents doing it.
function wide(t, agents) {
  const sp = t.space;
  const u = t.asking ? 'u-ask' : t.working ? 'u-wk' : 'u-new';
  const mine = spaceAgents(agents, sp.id, state.marks).filter(a => a.status === 'blocked' || a.status === 'working' || !isSeen(a, state.marks)).slice(0, 2);
  const line = a => {
    const what = nowLine(a);
    return `<span class="ln"><b>${esc(a.title || a.project)}</b>${what ? ` · ${esc(what)}` : ''}</span>`;
  };
  return `<button class="wide ${u}" data-space="${esc(sp.id)}">
    <span class="hd">${activeFilter() === 'all' && sp.session !== 'default' ? `<span class="tag">${esc(sp.session)}</span>` : ''}<span class="nm">${esc(sp.label)}</span><span class="ft">${t.endedAt ? ago(t.endedAt) : ''}</span></span>
    <span class="st">${statusSpans(t)}</span>
    ${mine.map(line).join('')}
  </button>`;
}

function tile(t, { dim = false } = {}) {
  const sp = t.space;
  const st = statusSpans(t);
  const foot = t.total ? `${t.total} agent${t.total > 1 ? 's' : ''}${t.endedAt ? ` · ${ago(t.endedAt)}` : ''}` : 'No agents';
  return `<button class="tile${t.asking ? ' hot' : ''}${dim ? ' dim' : ''}" data-space="${esc(sp.id)}">
    ${activeFilter() === 'all' && sp.session !== 'default' ? `<span class="tag">${esc(sp.session)}</span>` : ''}
    <span class="nm">${esc(sp.label)}</span>
    <span class="st">${st}</span>
    <span class="ft">${foot}</span>
  </button>`;
}

function workingCard(a) {
  return `<article class="card working" data-id="${esc(a.id)}">
      <div class="meta"><span class="pill working">Working</span>${sessionTag(a)}${projTag(a)}<span class="ago">${a.steps ? `${a.steps} steps` : ''}</span></div>
      <button class="open" data-open="${esc(a.id)}"><h2>${esc(a.title)}</h2></button>
      ${a.live ? `<div class="live"><span>▸</span><span>${esc(a.live)}</span></div>` : ''}
      ${a.queue?.length ? `<div class="next"><span>Next</span><span>${esc(oneLine(a.queue[0].text))}</span>${a.queue.length > 1 ? `<span>+${a.queue.length - 1}</span>` : ''}</div>` : ''}
      ${draftLine(a.id)}
      <div class="bar"><i></i></div>
      <div class="chips"><button class="chip ${state.stopArmed === a.id ? 'warn' : 'ghost'}" data-stop="${esc(a.id)}">${state.stopArmed === a.id ? 'Tap to stop' : 'Stop'}</button></div>
    </article>`;
}

// ---------- space ----------
function renderSpace() {
  const sp = state.spaces.find(x => x.id === state.spaceId);
  const agents = spaceAgents([...state.agents.values()], state.spaceId, state.marks);
  $('#sp-title').textContent = sp?.label || state.spaceId;
  $('#sp-sub').textContent = `${sp?.session ?? ''} · ${agents.length} agent${agents.length === 1 ? '' : 's'}`;
  $('#sp-list').innerHTML = agents.map(a => (a.status === 'working' ? workingCard(a) : card(a))).join('') || '<p class="empty">No agents here yet.</p>';
  bindSwipes();
}

// One tap: Claude starts in the shared folder with nothing sent.
async function quickAgent() {
  const btn = $('#sp-new'), words = $('b', btn);
  btn.disabled = true;
  words.textContent = 'Starting Claude…';
  try { await startAgent(state.spaceId, '', ''); } catch { /* startAgent said why */ }
  btn.disabled = false;
  words.textContent = 'New agent';
}

// The … next to it: name it, give it a first message, or pick where it works.
function newAgentSheet(spaceId) {
  closeSheet();
  const sp = state.spaces.find(x => x.id === spaceId);
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('form'), { className: 'sheet make' });
  sheet.innerHTML = `<b class="ct">New agent in ${esc(sp?.label || 'this space')}</b>
    <label for="na-label">Name</label>
    <input id="na-label" placeholder="e.g. Pricing page (the tab name in herdr)" autocomplete="off" maxlength="40">
    <label for="na-prompt">First message</label>
    <textarea id="na-prompt" placeholder="What should it work on? Leave empty to just start Claude."></textarea>
    <label for="na-where" hidden>Works in</label>
    <select id="na-where" hidden></select>
    <p class="note" id="na-note" hidden></p>
    <button class="go" type="submit">Start Claude</button>
    <button type="button" data-cancel>Cancel</button>`;
  scrim.onclick = closeSheet;
  $('[data-cancel]', sheet).onclick = closeSheet;
  const where = $('#na-where', sheet), note = $('#na-note', sheet);
  api(`/api/spaces/${encodeURIComponent(spaceId)}/copies`).then(list => {
    const options = whereOptions(list, [...state.agents.values()].filter(a => a.spaceId === spaceId));
    if (!options) return; // not a git repo: only the shared folder
    where.innerHTML = options.map(o => `<option value="${esc(o.value)}">${esc(o.label)}</option>`).join('');
    where.onchange = () => { note.textContent = options.find(o => o.value === where.value).note; note.hidden = !note.textContent; };
    where.onchange();
    where.hidden = $('label[for=na-where]', sheet).hidden = false;
  }).catch(() => {});
  sheet.onsubmit = async e => {
    e.preventDefault();
    const go = $('.go', sheet);
    go.disabled = true;
    go.textContent = 'Starting Claude…';
    const copy = where.value === 'new' ? { make: true } : where.value.startsWith('copy:') ? { name: where.value.slice(5) } : null;
    try {
      await startAgent(spaceId, $('#na-label').value, $('#na-prompt').value, closeSheet, { copy });
    } catch {
      go.disabled = false;
      go.textContent = 'Start Claude';
    }
  };
  document.body.append(scrim, sheet);
  $('#na-label').focus();
}

// The server waits up to about 45s for Claude to come up in a new tab; past a minute
// something is wrong (or iOS dropped the request), so stop showing "Starting Claude…".
const LAUNCH_MS = 60_000;

// A new Claude tab in the space, opened once herdr reports it. Throws after telling you why.
async function startAgent(spaceId, label, prompt, started = () => {}, { plan = false, copy = null } = {}) {
  try {
    const { id, waiting } = await api(`/api/spaces/${encodeURIComponent(spaceId)}/agents`, { label, prompt, ...(plan ? { plan } : {}), ...(copy ? { copy } : {}) }, { timeoutMs: LAUNCH_MS });
    started();
    if (waiting) toast(startupNote(prompt), null, 6000);
    else if (prompt.trim()) showPending(id, prompt.trim());
    // The new pane shows up on the next poll; open it once it's here.
    for (let i = 0; i < 20 && !state.agents.has(id); i++) await new Promise(r => setTimeout(r, 250));
    location.hash = `a=${encodeURIComponent(id)}`;
  } catch (err) {
    toast(err.code === 'agent_not_ready' ? 'Claude is waiting on something in the new tab. Open it in herdr.' : `Not started: ${err.message}`, null, err.code === 'agent_did_not_start' ? 10000 : 5000);
    throw err;
  }
}

// Tap the agent's title, or long-press its card: rename it, mark it done, start over, or close it.
function agentMenu(id) {
  const a = state.agents.get(id) || state.detail?.agent;
  if (!a) return;
  closeSheet();
  const finished = a.status === 'done' || a.status === 'idle';
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('div'), { className: 'sheet' });
  sheet.innerHTML = `<b class="sh">${esc(a.title || a.project)}<small>${esc(a.project)} · ${esc(a.session)}/${esc(a.paneId)}</small></b>
    <button data-m="term">Show terminal<small>The tab as it looks in herdr, live, with keys to drive it.</small></button>
    <button data-m="rename">Rename…<small>${a.name ? 'Clear the name to go back to the tab\'s name, or Claude\'s title.' : 'Names the pane, here and in herdr. The herdr tab keeps its own name.'}</small></button>
    <button data-m="star">${state.starred.includes(a.id) ? 'Unstar<small>Take it off your list on home.</small>' : 'Star<small>Keep it on top of home, one tap away.</small>'}</button>
    ${finished && !isDone(a, state.marks) ? '<button data-m="done">Mark done<small>Off your list until it does something new.</small></button>' : ''}
    ${finished ? '<button data-m="clear">New session<small>Clears the conversation (/clear) in the same tab.</small></button>' : ''}
    ${a.copy && a.status !== 'blocked' ? '<button data-m="bring">Bring its work in…<small>Asks it to merge its branch into the shared folder.</small></button>' : ''}
    <button data-m="close" class="del">Close…<small>Ends this Claude session and closes its tab in herdr.</small></button>
    <button data-m="cancel">Cancel</button>`;
  scrim.onclick = closeSheet;
  sheet.onclick = e => {
    const m = e.target.closest('button')?.dataset.m;
    if (!m) return;
    closeSheet();
    if (m === 'term') location.hash = `t=${encodeURIComponent(a.id)}`;
    else if (m === 'rename') renameSheet(a);
    else if (m === 'star') star(a.id);
    else if (m === 'done') markDone(a.id);
    else if (m === 'clear') clearSession(a.id);
    else if (m === 'bring') bringIn(a);
    else if (m === 'close') closeAgent(a);
  };
  document.body.append(scrim, sheet);
}

async function agentCall(id, method, body, query = '') {
  const r = await fetch(`/api/agents/${encodeURIComponent(id)}${query}`, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(data.error?.message || `HTTP ${r.status}`);
  return data;
}

function renameAgent(id, opts) {
  const a = state.agents.get(id);
  if (a) renameSheet(a, opts);
}

// held: opened by a long press, with the finger still down.
function renameSheet(a, { held = false } = {}) {
  closeSheet();
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('form'), { className: 'sheet make' });
  sheet.innerHTML = `<b class="ct">Rename</b>
    <input id="rn-name" value="${esc(a.name || a.title || '')}" placeholder="${esc(a.project)}" autocomplete="off" maxlength="80" enterkeyhint="done">
    <p class="note">Leave it empty to show the tab's name again, or Claude's title if the tab has none.</p>
    <button class="go" type="submit">Save</button>
    <button type="button" data-cancel>Cancel</button>`;
  scrim.onclick = closeSheet;
  $('[data-cancel]', sheet).onclick = closeSheet;
  sheet.onsubmit = async e => {
    e.preventDefault();
    const name = $('#rn-name', sheet).value.trim();
    closeSheet();
    try {
      await agentCall(a.id, 'PATCH', { name });
      toast(name ? `Renamed to ${name}` : 'Name cleared');
    } catch (err) { toast(`Not renamed: ${err.message}`, null, 5000); }
  };
  document.body.append(scrim, sheet);
  const input = $('#rn-name', sheet);
  if (!held) { input.focus(); input.select(); return; }
  // Focusing or selecting text under a held finger brings up iOS's Copy / Select menu. Wait for
  // it to lift, then put the caret at the end.
  const lifted = new AbortController();
  for (const ev of ['pointerup', 'touchend', 'touchcancel']) document.addEventListener(ev, () => {
    lifted.abort();
    if (!input.isConnected) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, { signal: lifted.signal });
}

// Ask an agent in its own copy to merge its branch. The agent does it, so it can sort out conflicts.
async function bringIn(a) {
  let c;
  try { c = await api(copyUrl(a.id)); } catch (e) { return toast(`Couldn't read its copy: ${e.message}`); }
  if (!c.into || !c.branch) return toast(`Can't do that from here: ${c.into ? 'its copy' : 'the shared folder'} isn't on a branch.`, null, 5000);
  if (!holds(c)) return toast(a.status === 'working' ? `Nothing to bring in yet. It's still working.` : `Everything it did is already in ${c.into}.`);
  const queue = state.agents.get(a.id)?.status === 'working';
  confirmSheet({
    title: `Bring ${c.branch} into ${c.into}?`,
    body: `It has ${holds(c)} not in ${c.into}. ${queue ? 'When it finishes this turn, Claude' : 'Claude'} will commit, sort out any conflicts, run the tests and merge into the shared folder. Nothing gets pushed.`,
    label: queue ? 'Queue the merge' : 'Merge it',
    danger: false,
    run: async () => {
      if (!queue) return act(a.id, { text: bringPrompt(c), label: 'merge your branch' });
      try { await api(`/api/agents/${encodeURIComponent(a.id)}/queue`, { text: bringPrompt(c) }); toast('Queued: merge your branch'); } catch (e) { toast(notSent(e)); }
    },
  });
}

const copyUrl = id => `/api/agents/${encodeURIComponent(id)}/copy`;

async function closeAgent(a) {
  let own = null;
  if (a.copy) {
    try { own = closeCopy(await api(copyUrl(a.id))); } catch { own = { remove: false, text: `Its copy, ${a.copy}, stays.` }; }
  }
  confirmSheet({
    title: `Close ${a.title || a.project}?`,
    body: `Ends this Claude session and closes its tab in herdr.${a.status === 'working' ? ' It is still working.' : ''} The conversation stays on disk, so claude --resume can bring it back.${own ? ` ${own.text}` : ''}`,
    label: own?.remove ? 'Close and remove its copy' : 'Close session',
    run: async () => {
      try {
        const r = await agentCall(a.id, 'DELETE', null, own?.remove ? '?copy=remove' : '');
        drafts.set(a.id, '');
        if (state.starred.includes(a.id)) setStarred(state.starred.filter(x => x !== a.id));
        if (state.openId === a.id) location.hash = spaceHash(a);
        toast(r.why ? `Closed, but its copy stayed: ${r.why}` : `Closed ${a.title || a.project}`, null, r.why ? 6000 : undefined);
      } catch (e) { toast(`Not closed: ${e.message}`, null, 5000); }
    },
  });
}

// Long-press a space: hide it from home (Whistle only) or delete it in herdr.
function spaceMenu(spaceId) {
  const sp = state.spaces.find(x => x.id === spaceId);
  if (!sp) return;
  closeSheet();
  const mine = [...state.agents.values()].filter(a => a.spaceId === spaceId);
  const hidden = state.hidden.includes(spaceId);
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('div'), { className: 'sheet' });
  sheet.innerHTML = `<b class="sh">${esc(sp.label)}<small>${esc(sp.session)} · ${mine.length} agent${mine.length === 1 ? '' : 's'}</small></b>
    <button data-m="hide">${hidden ? 'Show on home' : 'Hide from home'}<small>${hidden ? 'Put it back with the other spaces.' : 'Only in Whistle. It keeps running in herdr, and questions still show under Asking you.'}</small></button>
    <button data-m="delete" class="del">Delete space…<small>Closes it in herdr and ends its agents.</small></button>
    <button data-m="cancel">Cancel</button>`;
  scrim.onclick = closeSheet;
  sheet.onclick = e => {
    const m = e.target.closest('button')?.dataset.m;
    if (!m) return;
    closeSheet();
    if (m === 'hide') {
      setHidden(hidden ? state.hidden.filter(x => x !== spaceId) : [...state.hidden, spaceId]);
      if (!hidden) toast(`Hid ${sp.label}`, { label: 'Undo', run: () => setHidden(state.hidden.filter(x => x !== spaceId)) });
    } else if (m === 'delete') deleteSpace(sp, mine);
  };
  document.body.append(scrim, sheet);
}

function deleteSpace(sp, mine) {
  const working = mine.filter(a => a.status === 'working').length;
  confirmSheet({
    title: `Delete ${sp.label}?`,
    body: `Closes the workspace in herdr${mine.length ? ` and ends its ${mine.length} agent${mine.length === 1 ? '' : 's'}` : ''}.${working ? ` ${working} ${working === 1 ? 'is' : 'are'} still working.` : ''} Files on disk are not touched. This can't be undone.`,
    label: 'Delete space',
    run: async () => {
      try {
        await fetch(`/api/spaces/${encodeURIComponent(sp.id)}`, { method: 'DELETE' }).then(async r => { if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message || `HTTP ${r.status}`); });
        if (state.hidden.includes(sp.id)) setHidden(state.hidden.filter(x => x !== sp.id));
        if (state.spaceId === sp.id) location.hash = '';
        toast(`Deleted ${sp.label}`);
      } catch (e) { toast(`Not deleted: ${e.message}`, null, 5000); }
    },
  });
}

// Something said into the home-screen mic: Haiku on the Mac picks where it goes,
// this card shows it. Safe places start by themselves after a moment unless you touch the card.
// `think` is what you picked on the hands-free panel; null means hold-to-talk, so it's a guess
// (yours from the words, then Haiku's) shown on the card where one tap flips it.
function routeSheet(spoken, { think: picked = null } = {}) {
  const heard = spokenIntent(spoken), said = heard.text;
  let think = picked ?? heard.think;
  closeSheet();
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('form'), { className: 'sheet make route' });
  sheet.innerHTML = `<b class="ct" id="rt-title">Working out where that goes…</b>
    <p class="note" id="rt-sub"></p>
    <div class="seg intent" role="group" aria-label="How it goes"><button type="button" data-think="0">Do it</button><button type="button" data-think="1">Think it through</button></div>
    <p class="note" id="rt-think"></p>
    <input id="rt-name" aria-label="Name for the new repo" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="40" hidden>
    <textarea id="rt-prompt" aria-label="Message">${esc(said)}</textarea>
    <div class="else" id="rt-else" hidden>
      <input id="rt-find" type="search" placeholder="Find a space" autocomplete="off" autocapitalize="off" spellcheck="false">
      <div class="picks" id="rt-picks"></div>
      <button type="button" id="rt-newspace">New space…</button>
    </div>
    <button class="go" type="submit" disabled>Start Claude</button>
    <button type="button" id="rt-other">Somewhere else</button>
    <button type="button" data-cancel>Cancel</button>`;
  const go = $('.go', sheet), title = $('#rt-title', sheet), sub = $('#rt-sub', sheet), text = $('#rt-prompt', sheet);
  let route = null, timer = null, closed = false;
  const close = () => { closed = true; stopCountdown(); closeSheet(); };
  scrim.onclick = close;
  $('[data-cancel]', sheet).onclick = close;

  const stopCountdown = () => { clearInterval(timer); timer = null; if (route) go.textContent = 'Start Claude'; };
  const countdown = () => {
    const end = Date.now() + AUTO_GO_MS;
    const tickGo = () => {
      const left = Math.ceil((end - Date.now()) / 1000);
      if (left <= 0) { stopCountdown(); sheet.requestSubmit(); } else go.textContent = `Start Claude · ${left}`;
    };
    tickGo();
    timer = setInterval(tickGo, 200);
  };
  // Touching the card means you want a look first.
  ['pointerdown', 'focusin', 'input'].forEach(ev => sheet.addEventListener(ev, e => { if (e.target !== go) stopCountdown(); }));

  const drawThink = () => {
    sheet.querySelectorAll('[data-think]').forEach(b => b.classList.toggle('on', (b.dataset.think === '1') === think));
    $('#rt-think', sheet).textContent = think ? 'Claude talks it through with you and changes nothing until you say go.' : 'Claude gets on with it.';
  };
  $('.intent', sheet).onclick = e => {
    const b = e.target.closest('[data-think]');
    if (b) { think = picked = b.dataset.think === '1'; drawThink(); } // yours now, so Haiku's guess won't undo it
  };
  drawThink();

  const show = r => {
    route = r;
    if (picked === null && r.think && !think) { think = true; drawThink(); }
    title.textContent = routeTitle(r);
    sub.hidden = !(r.kind === 'init' || r.kind === 'clone');
    sub.textContent = r.kind === 'init' ? 'Makes the folder and runs git init.' : r.kind === 'clone' ? 'Clones it into ~/Code first.' : '';
    text.value = r.prompt;
    name.hidden = r.kind !== 'init';
    if (r.kind === 'init') name.value = r.label || r.where;
    go.disabled = r.kind === 'unsure';
    go.textContent = 'Start Claude';
    if (r.kind === 'unsure') showElse();
    else if (autoGo(r)) countdown();
  };

  const showElse = () => {
    stopCountdown();
    $('#rt-else', sheet).hidden = false;
    $('#rt-other', sheet).hidden = true;
    drawPicks();
  };
  const drawPicks = () => {
    const q = $('#rt-find', sheet).value.trim().toLowerCase();
    const many = state.sessions.length > 1;
    const hits = [...state.spaces].filter(sp => !q || sp.label.toLowerCase().includes(q)).sort((a, b) => a.label.localeCompare(b.label));
    $('#rt-picks', sheet).innerHTML = hits.map(sp => `<button type="button" data-space="${esc(sp.id)}" class="${route?.spaceId === sp.id ? 'on' : ''}"><span>${esc(sp.label)}</span>${many ? `<small>${esc(sp.session)}</small>` : ''}</button>`).join('') || '<p class="note">No spaces match.</p>';
  };
  // A new repo's name can be changed before it's made.
  const name = $('#rt-name', sheet);
  name.oninput = () => {
    if (route?.kind !== 'init') return;
    route = { ...route, label: name.value.trim(), where: slugify(name.value) };
    title.textContent = routeTitle(route);
    go.disabled = !route.where;
  };
  $('#rt-other', sheet).onclick = showElse;
  $('#rt-find', sheet).oninput = drawPicks;
  $('#rt-picks', sheet).onclick = e => {
    const b = e.target.closest('[data-space]');
    if (!b) return;
    const sp = state.spaces.find(x => x.id === b.dataset.space);
    show({ kind: 'space', spaceId: sp.id, where: sp.label, label: route?.kind === 'space' ? route.label : '', prompt: text.value });
    stopCountdown();
    drawPicks();
  };
  $('#rt-newspace', sheet).onclick = () => { const p = think ? brainstormPrompt(text.value) : text.value; close(); newSpaceSheet({ prompt: p, plan: think }); };

  sheet.onsubmit = async e => {
    e.preventDefault();
    if (!route || route.kind === 'unsure' || go.disabled) return;
    stopCountdown();
    const prompt = think ? brainstormPrompt(text.value) : text.value;
    const label = route.label || (think ? 'Brainstorm' : '');
    go.disabled = true;
    go.textContent = route.kind === 'clone' ? 'Cloning…' : 'Starting Claude…';
    try {
      if (route.kind === 'space') await startAgent(route.spaceId, label, prompt, close, { plan: think });
      else await startSpace({ label, prompt, ...(think ? { plan: true } : {}), ...(route.kind === 'folder' ? { cwd: route.cwd } : route.kind === 'init' ? { init: true } : { clone: route.repo }) }, close);
    } catch {
      go.disabled = false;
      go.textContent = 'Start Claude';
    }
  };

  document.body.append(scrim, sheet);
  api('/api/route', { text: said, brainstorm: think })
    .then(r => { if (!closed) show(r); })
    .catch(err => { if (!closed) { show({ kind: 'unsure', label: '', prompt: said }); toast(`Couldn't pick a place: ${err.message}`, null, 4000); } });
}

// Claude stopped on a question while starting (often "trust this folder?").
const startupNote = prompt => `Claude is asking something first.${prompt?.trim() ? ' Your message goes once you answer.' : ''}`;

// Where a new space's code comes from: a folder already on the Mac, a new repo, or a GitHub clone.
const slugify = s => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const tilde = p => p.replace(/^\/Users\/[^/]+/, '~');

// New spaces go to the filtered session, else default, else the first one running.
function defaultSession() {
  const running = state.sessions.filter(s => s.running);
  return activeFilter() !== 'all' ? activeFilter() : running.some(s => s.name === 'default') ? 'default' : running[0]?.name || '';
}

// A new space with Claude in it, opened once herdr reports it. Throws after telling you why.
async function startSpace(body, started = () => {}) {
  try {
    const { id, waiting } = await api('/api/spaces', { session: defaultSession(), ...body }, { timeoutMs: LAUNCH_MS });
    started();
    if (waiting) toast(startupNote(body.prompt), null, 6000);
    else if (body.prompt?.trim()) showPending(id, body.prompt.trim());
    for (let i = 0; i < 20 && !state.agents.has(id); i++) await new Promise(r => setTimeout(r, 250));
    location.hash = `a=${encodeURIComponent(id)}`;
  } catch (err) {
    toast(err.code === 'agent_not_ready' ? 'Claude is waiting on something in the new space. Open it in herdr.' : `Not created: ${err.message}`, null, err.code === 'agent_did_not_start' ? 10000 : 5000);
    throw err;
  }
}

function newSpaceSheet({ prompt = '', plan = false } = {}) {
  closeSheet();
  const running = state.sessions.filter(s => s.running);
  const pick = defaultSession();
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('form'), { className: 'sheet make' });
  sheet.innerHTML = `<b class="ct">New space</b>
    <label for="ns-label">Name</label>
    <input id="ns-label" placeholder="e.g. Lighthouse" autocomplete="off" maxlength="40">
    <label>Code</label>
    <div class="seg" role="tablist">
      <button type="button" data-mode="folder" class="on">Folder</button>
      <button type="button" data-mode="init">New repo</button>
      <button type="button" data-mode="clone">Clone</button>
    </div>
    <input id="ns-find" type="search" placeholder="Find a folder" autocomplete="off" autocapitalize="off" spellcheck="false">
    <div class="picks" id="ns-picks"><p class="note">Loading…</p></div>
    <p class="note" id="ns-note" hidden></p>
    ${running.length > 1 ? `<label for="ns-session">herdr session</label><select id="ns-session">${running.map(s => `<option${s.name === pick ? ' selected' : ''}>${esc(s.name)}</option>`).join('')}</select>` : ''}
    <label for="ns-prompt">First message</label>
    <textarea id="ns-prompt" placeholder="What should Claude work on? Leave empty to just start it.">${esc(prompt)}</textarea>
    <button class="go" type="submit">Create and start Claude</button>
    <button type="button" data-cancel>Cancel</button>`;
  scrim.onclick = closeSheet;
  $('[data-cancel]', sheet).onclick = closeSheet;

  let mode = 'folder', chosen = null, root = '~/Code';
  let folders = null, repos = null, repoErr = '';
  const find = $('#ns-find', sheet), picks = $('#ns-picks', sheet), note = $('#ns-note', sheet), name = $('#ns-label', sheet);

  const draw = () => {
    find.hidden = picks.hidden = mode === 'init';
    note.hidden = mode !== 'init';
    find.placeholder = mode === 'clone' ? 'Find a GitHub repo' : 'Find a folder';
    if (mode === 'init') {
      const slug = slugify(name.value);
      note.textContent = slug ? `Makes ${root}/${slug} and runs git init.` : 'Type a name above. Makes a folder for it in ' + root + ' and runs git init.';
      return;
    }
    const q = find.value.trim().toLowerCase();
    const list = mode === 'clone' ? repos : folders;
    if (!list) { picks.innerHTML = `<p class="note">${esc(repoErr || 'Loading…')}</p>`; return; }
    const hits = list.filter(x => !q || (x.full || x.name).toLowerCase().includes(q) || (x.description || '').toLowerCase().includes(q)).slice(0, 60);
    picks.innerHTML = hits.length ? hits.map(x => mode === 'clone'
      ? `<button type="button" data-pick="${esc(x.full)}" class="${chosen === x.full ? 'on' : ''}"><span>${esc(x.full)}${x.private ? ' <i>private</i>' : ''}</span><small>${x.local ? `Already in ${esc(tilde(x.local))}` : esc(x.description || ago(x.pushedAt))}</small></button>`
      : `<button type="button" data-pick="${esc(x.path)}" class="${chosen === x.path ? 'on' : ''}"><span>${esc(x.name)}</span><small>${x.git ? 'git' : 'not a repo'}</small></button>`).join('')
      : `<p class="note">Nothing matches.</p>`;
  };

  api('/api/folders').then(r => { root = tilde(r.root); folders = r.folders; draw(); }).catch(e => { folders = []; repoErr = e.message; draw(); });
  const loadRepos = () => {
    if (repos) return;
    api('/api/repos').then(r => { repos = r.repos; draw(); }).catch(e => { repoErr = e.message; draw(); });
  };

  $('.seg', sheet).onclick = e => {
    const b = e.target.closest('[data-mode]');
    if (!b) return;
    mode = b.dataset.mode;
    chosen = null;
    find.value = '';
    name.placeholder = 'e.g. Lighthouse';
    sheet.querySelectorAll('.seg button').forEach(x => x.classList.toggle('on', x === b));
    if (mode === 'clone') loadRepos();
    draw();
  };
  picks.onclick = e => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    chosen = chosen === b.dataset.pick ? null : b.dataset.pick;
    if (chosen && !name.value) name.placeholder = chosen.split('/').at(-1);
    draw();
  };
  find.oninput = draw;
  name.oninput = () => { if (mode === 'init') draw(); };

  sheet.onsubmit = async e => {
    e.preventDefault();
    const where = mode === 'init' ? { init: true } : mode === 'clone' ? { clone: chosen || '' } : { cwd: chosen || '' };
    if (mode === 'init' && !slugify(name.value)) { toast('Give the new space a name.'); name.focus(); return; }
    if (mode !== 'init' && !chosen) { toast(mode === 'clone' ? 'Pick a repo to clone.' : 'Pick a folder.'); return; }
    const go = $('.go', sheet);
    go.disabled = true;
    go.textContent = mode === 'clone' && !repos?.find(r => r.full === chosen)?.local ? 'Cloning…' : 'Starting Claude…';
    try {
      await startSpace({ session: $('#ns-session')?.value || pick, label: name.value, prompt: $('#ns-prompt').value, ...where, ...(plan ? { plan } : {}) }, closeSheet);
    } catch {
      go.disabled = false;
      go.textContent = 'Create and start Claude';
    }
  };
  document.body.append(scrim, sheet);
  draw();
  name.focus();
}

function draftLine(id) {
  const text = drafts.get(id);
  return text ? `<div class="next draftline"><span>Draft</span><span>${esc(text.slice(0, 200))}</span></div>` : '';
}

function card(a) {
  const sent = state.sent.has(a.id);
  const body = a.question
    ? `<p class="q">${esc(a.question.question)}</p>`
    : a.summary ? `<p>${esc(a.summary)}</p>` : '';
  const cleared = isDone(a, state.marks);
  const finished = a.status !== 'blocked' && !cleared;
  const chips = sent ? '' : chipHtml(a.id, a.suggestions.slice(0, 3)) + (finished ? doneChip(a.id) : '');
  return `<article class="card${sent ? ' sent' : ''}${cleared ? ' cleared' : ''}" data-id="${esc(a.id)}">
    ${a.suggestions[0] && !sent ? `<div class="swipehint">${esc(a.suggestions[0].label)} ›</div>` : ''}
    ${finished && !sent ? '<div class="swipehint left">‹ Done</div>' : ''}
    <div class="meta">${pillHtml(a)}${sessionTag(a)}${projTag(a)}<span class="ago">${sent ? 'sent' : ago(a.endedAt)}</span></div>
    <button class="open" data-open="${esc(a.id)}"><h2>${esc(a.title)}</h2>${body}</button>
    ${draftLine(a.id)}
    ${chips ? `<div class="chips">${chips}</div>` : ''}
  </article>`;
}

// Swipe right sends the top suggestion; swipe left marks a finished agent done.
function bindSwipes() {
  for (const card of document.querySelectorAll('#asking .card, #sp-list .card:not(.working)')) {
    const id = card.dataset.id;
    const a = state.agents.get(id);
    if (!a || state.sent.has(id)) continue;
    const top = a.suggestions?.[0];
    const canDone = a.status !== 'blocked' && !isDone(a, state.marks);
    if (!top && !canDone) continue;
    const right = $('.swipehint:not(.left)', card), left = $('.swipehint.left', card);
    let x0 = null, y0 = 0, dx = 0;
    card.addEventListener('pointerdown', e => { if (e.target.closest('.chip')) return; x0 = e.clientX; y0 = e.clientY; dx = 0; });
    card.addEventListener('pointermove', e => {
      if (x0 === null) return;
      dx = e.clientX - x0;
      if (dx > 0 && !top) dx = 0;
      if (dx < 0 && !canDone) dx = 0;
      if (!card.classList.contains('dragging')) {
        if (Math.abs(e.clientY - y0) > 12) { x0 = null; return; } // vertical scroll wins
        if (Math.abs(dx) < 10) return;
        card.classList.add('dragging');
        card.setPointerCapture(e.pointerId);
      }
      card.style.transform = `translateX(${dx}px)`;
      for (const [hint, on] of [[right, dx > 0], [left, dx < 0]]) {
        if (!hint) continue;
        hint.style.opacity = on ? Math.min(1, Math.abs(dx) / 110) : 0;
        hint.style.zIndex = on ? 0 : -1;
      }
    });
    const end = () => {
      if (x0 === null) return;
      x0 = null;
      const dragged = card.classList.contains('dragging');
      card.classList.remove('dragging');
      if (dragged && Math.abs(dx) > 110) {
        card.style.transform = `translateX(${dx > 0 ? 110 : -110}%)`;
        card.style.opacity = 0;
        navigator.vibrate?.(10);
        setTimeout(() => (dx > 0 ? act(id, top) : markDone(id)), 180);
      } else {
        card.style.transform = '';
        if (right) right.style.opacity = 0;
        if (left) left.style.opacity = 0;
      }
      if (dragged) { // a mouse clicks right after a drag; a finger doesn't, so don't leave this to eat the next tap
        const swallow = e => e.stopPropagation();
        card.addEventListener('click', swallow, { capture: true });
        setTimeout(() => card.removeEventListener('click', swallow, { capture: true }), 50);
      }
    };
    card.addEventListener('pointerup', end);
    card.addEventListener('pointercancel', end);
  }
}

// ---------- session ----------
let refreshT;
// A refresh follows a change, so it never reuses a request that started before it.
function refreshDetailSoon() { clearTimeout(refreshT); refreshT = setTimeout(() => loadDetail({ fresh: true }), 350); }

const inflight = new Map(); // agentId -> detail request, shared by prefetch and open
function fetchDetail(id, { fresh = false } = {}) {
  if (fresh || !inflight.has(id)) {
    const req = api(`/api/agents/${encodeURIComponent(id)}${state.wholeId === id ? '?turns=all' : ''}`)
      .then(d => { if (inflight.get(id) === req) state.details.set(id, d); return d; })
      .finally(() => setTimeout(() => { if (inflight.get(id) === req) inflight.delete(id); }, 300));
    inflight.set(id, req);
  }
  return inflight.get(id);
}

let detailSeq = 0;
async function loadDetail(opts) {
  const id = state.openId;
  if (!id) return;
  const seq = ++detailSeq;
  try {
    const d = await fetchDetail(id, opts);
    if (state.openId !== id || seq !== detailSeq) return; // a newer load is on its way
    state.detail = d;
    renderSession();
    loadChanges(id);
  } catch (e) {
    if (e.status === 404) { toast('That agent is gone.'); location.hash = state.spaceId ? `s=${encodeURIComponent(state.spaceId)}` : ''; }
  }
}

// Your message, with the screenshots themselves rather than their paths.
function youHtml(message, cls = '') {
  const { text, images } = splitImages(message);
  const shots = images.map((n, i) => `<img src="/api/uploads/${n}" data-shot="${n}" role="button" alt="Screenshot ${i + 1}">`).join('');
  return `<div class="you${cls}">${shots ? `<div class="shots">${shots}</div>` : ''}${esc(text)}</div>`;
}
// Screenshots are cleared from the Mac after a week. Errors on images don't bubble, so catch them on the way down.
$('#s-body').addEventListener('error', e => {
  if (e.target.matches?.('.shots img')) e.target.replaceWith(Object.assign(document.createElement('span'), { textContent: 'Screenshot no longer saved' }));
}, true);

function stripHtml(turn) {
  if (!turn.steps.length) return '';
  const files = Object.entries(turn.files);
  const bad = turn.steps.filter(s => s.ok === false).length;
  const running = turn.steps.some(s => s.ok === null);
  const ticks = turn.steps.slice(-60).map(s => `<i class="${s.ok === true ? 'ok' : s.ok === false ? 'bad' : 'run'}"></i>`).join('');
  const sum = [`<b>${turn.steps.length} step${turn.steps.length === 1 ? '' : 's'}</b>`];
  if (files.length) sum.push(`${files.length} file${files.length === 1 ? '' : 's'}`);
  if (bad) sum.push(`${bad} failed`);
  if (running) sum.push('running');
  const open = state.openStrips.has(String(turn.at)); // a working agent redraws all the time; keep it open
  const items = turn.steps.map(s => `<li class="${s.ok === false ? 'bad' : ''}">${esc(s.label)}</li>`).join('');
  return `<div class="strip"><button data-strip="${esc(turn.at)}" aria-expanded="${open}"><span class="ticks">${ticks}</span><span class="sum">${sum.join(' · ')}</span><span aria-hidden="true">▾</span></button><ol${open ? '' : ' hidden'}>${items}</ol></div>`;
}

function diffHtml(turn) {
  return turn.steps.filter(s => s.diff).slice(-3).map(s => {
    const f = turn.files[s.diff.file] || { added: 0, removed: 0 };
    const rows = [...s.diff.removed.map(l => `<div class="m">-${esc(l)}</div>`), ...s.diff.added.map(l => `<div class="p">+${esc(l)}</div>`)].join('');
    return `<div class="diff"><div class="h"><span>${esc(base(s.diff.file))}</span><span><span class="a">+${f.added}</span> <span class="d">−${f.removed}</span></span></div><pre>${rows}</pre></div>`;
  }).join('');
}

// ---------- terminal ----------
// The agent's pane as it looks in herdr, read again and again while the page is open,
// for whatever the conversation can't show.
const TERM_MS = 700;
const termUrl = (id, what) => `/api/agents/${encodeURIComponent(id)}/${what}`;

async function pollTerm() {
  const t = state.term, id = state.termId;
  if (!t || t.busy || t.old !== null || document.hidden) return;
  clearTimeout(t.timer);
  t.busy = true;
  let next = TERM_MS;
  try {
    const { text } = await api(termUrl(id, 'screen'), null, { timeoutMs: 8000 });
    if (state.term !== t) return;
    t.lost = false;
    if (t.old === null && text !== t.text) { t.text = text; renderTerm(); }
  } catch (e) {
    if (state.term !== t) return;
    if (e.status === 404) { toast('That agent is gone.'); location.hash = ''; return; }
    t.lost = true;
    next = 2000;
  } finally { t.busy = false; }
  renderTermHead();
  clearTimeout(t.timer);
  t.timer = setTimeout(pollTerm, t.soon ? 60 : next);
  t.soon = false;
}
// Look again right after a key instead of waiting for the next round.
function pollTermSoon() {
  const t = state.term;
  if (!t) return;
  if (t.busy) t.soon = true;
  else { clearTimeout(t.timer); t.timer = setTimeout(pollTerm, 60); }
}

function renderTermHead() {
  const t = state.term;
  if (!t) return;
  const a = state.agents.get(state.termId);
  $('#t-title').textContent = a?.title || a?.project || 'Terminal';
  $('#t-sub').textContent = t.lost ? 'Reconnecting…' : t.old !== null ? 'Earlier lines, not live' : `${a ? pillText(a) : ''} · live`;
  $('#t-more').textContent = t.loading ? 'Loading…' : t.old !== null ? 'Back to live' : 'Show earlier lines';
  const exact = localGet('whistle.term') === 'exact';
  $('#t-wrap').textContent = exact ? 'Wrap' : 'Exact';
  $('#t-wrap').setAttribute('aria-label', exact ? 'Wrap long lines to fit' : 'Show the exact layout, scrolling sideways');
  $('#t-body').classList.toggle('exact', exact);
}

function renderTerm() {
  const t = state.term, s = $('#t-scroll');
  if (!t) return;
  const atEnd = !t.painted || s.scrollHeight - s.scrollTop - s.clientHeight < 60;
  const text = t.old ?? t.text;
  $('#t-body').innerHTML = text === null ? '' : rowsHtml(ansiRows(text));
  if (atEnd) s.scrollTop = s.scrollHeight;
  t.painted = text !== null;
}

async function toggleEarlier() {
  const t = state.term;
  if (!t || t.loading) return;
  if (t.old !== null) return backToLive();
  t.loading = true;
  renderTermHead();
  try {
    const { text } = await api(`${termUrl(state.termId, 'screen')}?lines=500`, null, { timeoutMs: 15_000 });
    if (state.term !== t) return;
    t.old = text;
    t.painted = false; // start at the end, where the live screen was
    renderTerm();
  } catch (e) { if (state.term === t) toast(`Couldn't load earlier lines: ${e.message}`); }
  t.loading = false;
  renderTermHead();
}
function backToLive() {
  const t = state.term;
  t.old = null;
  t.painted = false;
  renderTerm();
  renderTermHead();
  pollTermSoon();
}

// One at a time, so quick taps arrive in the order you made them.
let termSends = Promise.resolve();
function termSend(what, body) {
  const t = state.term, id = state.termId;
  if (t.old !== null) backToLive();
  const sent = termSends.then(() => {
    if (t.failed) return false; // an earlier tap was lost, so the rest would land wrong
    return api(termUrl(id, what), body, { timeoutMs: 8000 }).then(() => true);
  }).catch(e => {
    t.failed = true;
    setTimeout(() => { t.failed = false; }, 600);
    if (state.term === t) toast(e.code === 'timeout' ? 'No answer from the Mac. Check the screen before trying again.' : `Not sent: ${e.message}`);
    return false;
  });
  termSends = sent;
  sent.then(pollTermSoon);
  return sent;
}

let ctrlCAt = 0;
function termKey(key) {
  navigator.vibrate?.(8);
  // Ctrl-C can end Claude, so a stray tap shouldn't send it.
  if (key === 'ctrl+c' && Date.now() - ctrlCAt > 3000) { ctrlCAt = Date.now(); return toast('Tap ^C again to send it'); }
  if (key === 'ctrl+c') ctrlCAt = 0;
  termSend('keys', { keys: [key] });
}

// Typing and Enter are separate, so you can see the text land first. With nothing typed, it's Enter.
async function termType() {
  const input = $('#t-in'), text = input.value;
  if (!text) return termKey('enter');
  input.value = '';
  renderTermGo();
  if (!await termSend('type', { text }) && !input.value) { input.value = text; renderTermGo(); }
}
function renderTermGo() {
  const typed = !!$('#t-in').value;
  $('#t-go').textContent = typed ? 'Type' : '⏎';
  $('#t-go').setAttribute('aria-label', typed ? 'Type it, without Enter' : 'Enter');
}

// ---------- changes ----------
const changesUrl = id => `/api/agents/${encodeURIComponent(id)}/changes`;

// Read git when a conversation opens and when a turn ends, not on every step of a working agent.
const changesAt = new Map(); // agentId -> the state they were last read in
function loadChanges(id) {
  const a = state.agents.get(id);
  if (!a) return;
  const key = `${a.status}|${a.status === 'working' ? '' : a.endedAt}`;
  if (changesAt.get(id) === key) return;
  changesAt.set(id, key);
  api(changesUrl(id)).then(c => {
    state.changes.set(id, c);
    if (state.openId === id) renderSession();
  }).catch(() => changesAt.delete(id));
}

function changesCard(id) {
  const l = changesLine(state.changes.get(id));
  if (!l) return '';
  return `<button class="chcard" data-review="${esc(id)}"><span><b>Review changes</b><small>${esc(l.note)}</small></span><span class="n">${l.files} <span class="a">+${l.added}</span> <span class="d">−${l.removed}</span> ›</span></button>`;
}

let reviewSeq = 0;
async function loadReview() {
  const id = state.reviewId, r = state.review, seq = ++reviewSeq;
  if (!id || !r) return;
  try {
    const c = await api(changesUrl(id));
    if (state.review !== r || seq !== reviewSeq) return;
    if (r.c && c.rev !== r.c.rev) r.patches.clear();
    r.c = c;
    r.error = null;
    state.changes.set(id, c);
    for (const f of r.open) loadPatch(f);
  } catch (e) {
    if (state.review !== r || seq !== reviewSeq) return;
    r.error = e.message;
  }
  renderReview();
}

async function loadPatch(file) {
  const r = state.review, patches = r.patches, rev = r.c?.rev;
  if (patches.has(file)) return;
  patches.set(file, null); // loading
  let p;
  try { p = await api(`${changesUrl(state.reviewId)}?file=${encodeURIComponent(file)}`); } catch (e) { p = { error: e.message }; }
  if (state.review !== r || r.c?.rev !== rev) return;
  patches.set(file, p);
  renderReview();
}

const STATUS_WORD = { A: 'new', '?': 'new', D: 'deleted', R: 'renamed', C: 'copied', U: 'conflict', T: 'type changed' };

function patchHtml(f, p) {
  if (!p) return '<p class="why">Loading…</p>';
  if (p.error) return `<p class="why">${esc(p.error)}</p>`;
  if (p.binary) return '<p class="why">Not a text file.</p>';
  const rows = patchRows(p.patch);
  if (!rows.length) return `<p class="why">${f.from ? `Moved from ${esc(f.from)}, nothing else changed.` : 'No lines to show.'}</p>`;
  const cls = { add: 'p', del: 'm', hunk: 'k', same: '' }, sign = { add: '+', del: '-', same: ' ' };
  return `<pre><code>${rows.map(r => (r.kind === 'hunk'
    ? `<div class="k">line ${r.n}${r.text ? ` · ${esc(r.text)}` : ''}</div>`
    : `<div class="${cls[r.kind]}"><i>${r.n}</i>${sign[r.kind]}${esc(r.text)}</div>`)).join('')}</code></pre>${p.truncated ? '<p class="why">Cut here: this file has too many changes to show on the phone.</p>' : ''}`;
}

function renderReview() {
  const r = state.review, id = state.reviewId;
  if (!r) return;
  const a = state.agents.get(id), c = r.c;
  $('#ch-sub').textContent = c?.repo ? `${c.name} · ${c.branch || 'no branch'}` : a?.project || '';
  let html = '';
  if (r.error) html = `<p class="notx">${esc(r.error)}</p>`;
  else if (!c) html = '<div class="loading" aria-label="Loading"><i></i><i></i><i></i><i></i></div>';
  else if (!c.repo) html = "<p class=\"notx\">This agent's folder isn't a git repo.</p>";
  else if (!changesLine(c)) html = `<p class="notx">${c.remote ? 'Nothing to push. Everything is committed and on the remote.' : 'Everything is committed. This repo has no remote.'}</p>`;
  else {
    const l = changesLine(c);
    html = `<div class="chsum"><b>${l.files} <span class="a">+${l.added}</span> <span class="d">−${l.removed}</span></b><span>${esc(l.note)}</span></div>`;
    const others = [...state.agents.values()].filter(x => x.id !== id && x.cwd && x.cwd === a?.cwd).length;
    if (others) html += `<p class="why">${others === 1 ? 'Another agent works' : `${others} other agents work`} in this folder, so some of this may be theirs.</p>`;
    if (a?.copy && c.branch) html += `<p class="why">This agent has its own copy. A push sends its branch, ${esc(c.branch)}, not the shared one.</p>`;
    if (c.commits.length) html += `<ul class="commits">${c.commits.map(x => `<li><code>${esc(x.hash)}</code> ${esc(x.subject)}</li>`).join('')}</ul>`;
    html += c.files.map(f => {
      const open = r.open.has(f.path), cut = f.path.lastIndexOf('/') + 1, word = STATUS_WORD[f.status];
      return `<div class="diff file"><button class="h" data-file="${esc(f.path)}" aria-expanded="${open}"><span class="fn"><b>${esc(f.path.slice(cut))}</b>${word ? ` <em>${word}</em>` : ''}${cut ? `<small>${esc(f.path.slice(0, cut))}</small>` : ''}</span><span class="n">${f.binary ? 'binary' : `<span class="a">+${f.added}</span> <span class="d">−${f.removed}</span>`}</span></button>${open ? patchHtml(f, r.patches.get(f.path)) : ''}</div>`;
    }).join('');
    if (c.more) html += `<p class="why">And ${c.more} more files. See the rest on the Mac.</p>`;
  }
  // Keep long lines scrolled sideways where they were when a file further down loads.
  const across = new Map([...document.querySelectorAll('#ch-body .file')].map(n => [$('.h', n).dataset.file, $('pre', n)?.scrollLeft || 0]));
  $('#ch-body').innerHTML = html;
  for (const n of document.querySelectorAll('#ch-body .file')) { const x = across.get($('.h', n).dataset.file), pre = $('pre', n); if (x && pre) pre.scrollLeft = x; }
  renderPush();
}

// Its own function: agents change all the time, and redrawing long diffs for that would be slow.
function renderPush() {
  const r = state.review;
  if (!r) return;
  const b = r.error ? null : pushButton(r.c, state.agents.get(state.reviewId), r.c?.push || 'push it');
  $('#ch-foot').hidden = !b;
  if (b) { $('#ch-push').textContent = r.sending ? 'Checking…' : b.label; $('#ch-push').disabled = !b.how || !!r.sending; }
}

// Send the push only if what's there is still what you were looking at.
async function pushReviewed() {
  const r = state.review, id = state.reviewId;
  if (!r?.c || r.sending) return;
  r.sending = true;
  renderReview();
  let now;
  try { now = await api(changesUrl(id)); } catch (e) { r.sending = false; renderReview(); return toast(`Not sent: ${e.message}`); }
  r.sending = false;
  if (state.review !== r) return; // you left the page
  if (now.rev !== r.c.rev) {
    toast('Not sent: something changed since you looked. Here it is now.', null, 5000);
    return loadReview();
  }
  const b = pushButton(now, state.agents.get(id), now.push);
  if (!b?.how) return renderReview();
  location.hash = `a=${encodeURIComponent(id)}`;
  if (b.how === 'prompt') return act(id, { text: now.push });
  try { await api(`/api/agents/${encodeURIComponent(id)}/queue`, { text: now.push }); toast(`Queued: ${now.push}`); } catch (e) { toast(notSent(e)); }
}

// The activity bar above the composer. Its elements stay put and only their text changes,
// so the tick and every redraw leave the dot breathing. The steps come with the conversation
// as they happen; the tick asks nobody for anything, it only moves the words and minutes on.
let saying = null; // the label that's up: { id, label, at }
function renderActivity() {
  const a = state.agents.get(state.openId) || state.detail?.agent;
  const turns = state.detail?.transcript?.turns;
  const act = activity(a, { turn: turns?.at(-1), pending: state.pending?.id === a?.id ? state.pending : null });
  $('#s-act').hidden = !act;
  if (!act) { saying = null; return; }
  const was = saying, label = $('#act-label'), detail = $('#act-detail');
  saying = settle(was, a.id, act.label);
  if (label.textContent !== saying.label) {
    label.textContent = saying.label;
    if (was?.id === a.id) label.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 700, easing: 'ease-out' });
  }
  if (detail.textContent !== act.detail) detail.textContent = act.detail;
  const armed = state.stopArmed === a.id;
  const btn = $('#act-stop');
  btn.dataset.stop = a.id;
  btn.className = `chip ${armed ? 'warn' : 'ghost'}`;
  btn.textContent = armed ? 'Tap to stop' : 'Stop';
}
setInterval(() => { if (state.openId && !document.hidden && !$('#s-act').hidden) renderActivity(); }, 2000);

function renderSession() {
  const d = state.detail;
  const a = state.agents.get(state.openId) || d?.agent;
  if (!a) return;
  $('#s-title').textContent = a.title || a.project;
  const space = state.spaces.find(x => x.id === a.spaceId)?.label;
  $('#back').setAttribute('aria-label', state.fromHome === a.id ? (state.found ? 'Back to search' : 'Back to spaces') : `Back to ${space || 'spaces'}`);
  $('#s-star').setAttribute('aria-pressed', String(state.starred.includes(a.id)));
  renderSwitch(a);
  $('#s-sub').textContent = placeLine(a, space);
  const pill = $('#s-pill');
  pill.className = `pill ${pillClass(a)}`;
  pill.textContent = pillText(a);
  pill.hidden = a.status !== 'blocked'; // only when it needs you: the page shows the rest, and the title needs the room
  if ((a.status === 'done' || a.status === 'idle') && !isSeen(a, state.marks)) mark(a.id, 'seen');

  const scroller = $('#s-scroll');
  const nearBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 120;
  const t = d?.transcript;
  let html = '';
  if (!d) html = '<div class="loading" aria-label="Loading"><i></i><i></i><i></i><i></i></div>';
  else if (!t) html = '<p class="notx">No Claude transcript found for this pane.</p>';
  else {
    const turns = state.showAllTurns ? t.turns : t.turns.slice(-4);
    const hidden = t.totalTurns - turns.length;
    if (hidden > 0) html += `<button class="earlier" data-earlier>${state.showAllTurns ? '' : `Show ${Math.min(hidden, t.turns.length - turns.length)} earlier`}</button>`;
    turns.forEach((turn, i) => {
      const isLast = i === turns.length - 1;
      html += `<section class="turn${turn.at && state.hit === turn.at ? ' hitturn' : ''}" data-turn="${esc(turn.at)}">${youHtml(turn.prompt)}${stripHtml(turn)}`;
      const blocks = mdBlocks(turn.answer, turn.docs);
      if (blocks.length) html += `<div class="answer">${blocks.map(b => `<${b.tag} data-quote="${esc(b.text)}" data-copy="${esc(b.copy)}">${b.html}</${b.tag}>`).join('')}</div>`;
      if (isLast) html += diffHtml(turn);
      html += '</section>';
    });
    html += changesCard(a.id);
    if (!t.turns.length) html = '<p class="notx">No turns yet.</p>';
  }
  const p = state.pending;
  if (p?.id === a.id && d) {
    if (hasLanded(p, t?.turns)) state.pending = null;
    else html += `<section class="turn">${youHtml(p.text, p.flew ? ' pending flew' : ' pending')}</section>`;
  }
  if (a.question?.screen) {
    // A menu Whistle can't turn into options: show it as it is and drive it with its keys.
    const rows = a.question.screen.map(l => `<div${/^\s*❯/.test(l) ? ' class="cur"' : ''}>${esc(l) || ' '}</div>`).join('');
    html += `<div class="ask"><div class="ctx">Waiting on you</div><div class="qq">${esc(a.question.header)}</div><div class="scr">${rows}</div>
      <div class="navkeys">${a.question.options.map(o => `<button data-keys="${esc(JSON.stringify(o.keys))}" data-quiet><b>${esc(o.label)}</b></button>`).join('')}</div></div>`;
  }
  else if (a.question) {
    html += `<div class="ask"><div class="ctx">Waiting on you · ${esc(a.question.header)}</div><div class="qq">${esc(a.question.question)}</div>
      ${a.question.detail ? `<div class="scr">${a.question.detail.map(l => `<div>${esc(l) || ' '}</div>`).join('')}</div>` : ''}
      ${a.question.options.map(o => `<button data-keys="${esc(JSON.stringify(o.keys ?? [String(o.n)]))}"${'on' in o ? ` data-quiet aria-pressed="${o.on}"` : ''}><b>${'on' in o ? (o.on ? '☑ ' : '☐ ') : ''}${esc(o.label)}</b>${o.description ? `<span>${esc(o.description)}</span>` : ''}</button>`).join('')}</div>`;
  }
  else if (a.status === 'blocked') {
    html += `<div class="ask"><div class="ctx">Waiting on you</div><div class="qq">Claude is asking something Whistle can't read. Answer it in the terminal, or Dismiss (Esc) to cancel it.</div><button data-term="${esc(a.id)}"><b>Open the terminal</b></button></div>`;
  }
  $('#s-body').innerHTML = html;

  const chips = a.question ? [] : [...a.suggestions];
  let dock = chipHtml(a.id, chips, { full: true });
  if (a.status === 'blocked') dock += `<button class="chip ghost" data-esc="${esc(a.id)}">Dismiss (Esc)</button>`;
  if (a.status === 'done' || a.status === 'idle') {
    if (!isDone(a, state.marks)) dock += doneChip(a.id);
    dock += `<button class="chip ghost" data-clear="${esc(a.id)}">New session</button>`;
  }
  $('#s-queue').innerHTML = (a.queue || []).map((q, i) => `<div class="qitem"><span class="qlabel">${i ? 'Then' : 'Next'}</span><span class="qtext">${esc(oneLine(q.text))}</span><button class="qx" data-unqueue="${esc(q.id)}" aria-label="Cancel queued message">✕</button></div>`).join('');
  // While it works, the composer queues instead of interrupting the turn.
  const queuing = a.status === 'working';
  $('#draft').placeholder = queuing ? 'Queue a message…' : 'Say something…';
  $('#send').textContent = queuing ? '⇥' : '↑';
  $('#send').setAttribute('aria-label', queuing ? 'Queue' : 'Send');
  $('#s-chips').innerHTML = dock;
  renderActivity();
  if (nearBottom || !scroller.dataset.seen) { scroller.scrollTop = scroller.scrollHeight; scroller.dataset.seen = '1'; }
  if (state.jump?.id === a.id && t) jumpToTurn(t);
}

// Opened from a search: go to the turn that matched, which may take loading the whole conversation.
function jumpToTurn(t) {
  const el = [...document.querySelectorAll('#s-body [data-turn]')].find(n => n.dataset.turn === state.jump.at);
  if (!el) {
    if (t.turns.length < t.totalTurns) return; // the whole conversation is still on its way
    state.jump = null;
    return toast('That part of the conversation is gone. It may have been cleared.');
  }
  state.hit = state.jump.at;
  el.classList.add('hitturn');
  state.jump = null;
  $('#s-scroll').scrollTop += el.getBoundingClientRect().top - $('#s-scroll').getBoundingClientRect().top - 12;
}

function openSheet(el) {
  closeSheet();
  el.classList.add('sel');
  const quote = el.dataset.quote;
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('div'), { className: 'sheet' });
  sheet.innerHTML = `<q>${esc(quote)}</q>
    <button data-q="I don't think this is right: "><b>Push back</b><small>Disagree with this part</small></button>
    <button data-q="Redo just this part: "><b>Redo this part</b><small>Keep the rest, change only this</small></button>
    <button data-q="Why? "><b>Ask why</b><small>Explain this choice</small></button>`;
  scrim.onclick = closeSheet;
  sheet.onclick = e => {
    const b = e.target.closest('button');
    if (!b) return;
    const short = quote.length > 400 ? quote.slice(0, 400) + '…' : quote;
    setDraft(state.openId, joined(draft.value, `> ${short.replace(/\n/g, '\n> ')}\n\n${b.dataset.q}`));
    closeSheet();
    draft.focus();
    draft.setSelectionRange(draft.value.length, draft.value.length);
  };
  document.body.append(scrim, sheet);
}
// Long-press a block of the conversation to copy it. The preview is selectable, for copying just a few words.
function copySheet(el) {
  closeSheet();
  const answer = el.closest('.answer');
  const read = n => ({ tag: n.localName, html: n.innerHTML, copy: n.dataset.copy });
  // Read now: the conversation can redraw underneath while the sheet is up.
  const part = answer ? clip([read(el)]) : { text: el.textContent, html: null };
  const whole = answer?.children.length > 1 ? clip([...answer.children].map(read)) : null;
  if (answer) el.classList.add('sel');
  const scrim = Object.assign(document.createElement('div'), { className: 'scrim' });
  const sheet = Object.assign(document.createElement('div'), { className: 'sheet copy' });
  sheet.innerHTML = `<div class="pick">${esc(part.text)}</div>
    <button data-c="part">Copy${whole ? '<small>Just this part</small>' : ''}</button>
    ${whole ? '<button data-c="whole">Copy whole answer</button>' : ''}
    <button data-c="cancel">Cancel</button>`;
  scrim.onclick = closeSheet;
  sheet.onclick = async e => {
    const c = e.target.closest('button')?.dataset.c;
    if (!c) return;
    closeSheet();
    if (c === 'cancel') return;
    try { await copyClip(c === 'whole' ? whole : part); toast('Copied'); } catch (err) { toast(`Not copied: ${err.message}`, null, 5000); }
  };
  document.body.append(scrim, sheet);
}
function closeSheet() {
  document.querySelectorAll('.sheet:not(.out), .scrim:not(.out)').forEach(n => {
    n.classList.add('out');
    n.style.pointerEvents = 'none';
    setTimeout(() => n.remove(), 170);
  });
  document.querySelectorAll('.answer .sel').forEach(n => n.classList.remove('sel'));
}

function grow(t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 140) + 'px'; }

// ---------- files ----------
// A file an agent mentioned, opened over the conversation: pages run as pages, markdown
// reads as a document, and anything else is a picture or plain text.
const MAX_SHOWN = 400_000;
// `shot` is { src, title } for a screenshot you sent or are about to.
async function openDoc(file, shot = null) {
  closeDoc();
  closeSheet();
  const name = base(file), ext = name.split('.').pop().toLowerCase();
  const src = shot?.src ?? '/api/files' + file.split('/').map(encodeURIComponent).join('/');
  const v = Object.assign(document.createElement('div'), { className: 'viewer' });
  v.setAttribute('role', 'dialog');
  v.setAttribute('aria-modal', 'true');
  v.setAttribute('aria-label', shot?.title ?? name);
  v.innerHTML = `<header><div class="ttl"><b>${esc(shot?.title ?? name)}</b><span>${esc(file.split('/').slice(-4, -1).join('/'))}</span></div><button class="chip" data-share hidden>Share</button><button class="chip" data-x>Close</button></header>
    <div class="vbody"><div class="loading" aria-label="Loading"><i></i><i></i><i></i><i></i></div></div>`;
  // Taps in here aren't taps on the conversation: no quoting, no copy sheet.
  for (const ev of ['click', 'pointerdown', 'contextmenu']) v.addEventListener(ev, e => e.stopPropagation());
  $('[data-x]', v).onclick = closeDoc;
  document.body.append(v);
  $('[data-x]', v).focus({ preventScroll: true });
  const body = $('.vbody', v);
  let blob;
  try {
    const r = await fetch(src, { signal: AbortSignal.timeout(30_000) });
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error?.message || `HTTP ${r.status}`);
    blob = await r.blob();
  } catch (e) {
    body.innerHTML = `<p class="notx">${esc(e.name === 'TimeoutError' ? 'No answer from the Mac. Try again.' : e.message)}</p>`;
    return;
  }
  const shared = { files: [new File([blob], name, { type: blob.type })] };
  if (navigator.canShare?.(shared)) {
    $('[data-share]', v).hidden = false;
    $('[data-share]', v).onclick = () => navigator.share(shared).catch(e => { if (e.name !== 'AbortError') toast(`Not shared: ${e.message}`); });
  }
  if (/^(text\/html|application\/pdf)/.test(blob.type)) {
    // Pages are sandboxed, here and by the server, so one an agent wrote can't touch Whistle.
    const frame = Object.assign(document.createElement('iframe'), { title: name });
    if (blob.type.startsWith('text/html')) frame.setAttribute('sandbox', 'allow-scripts allow-popups allow-forms allow-modals');
    frame.src = src;
    body.replaceChildren(frame);
  } else if (blob.type.startsWith('image/')) {
    body.innerHTML = `<div class="vpad vpic"><img src="${esc(src)}" alt="${esc(shot?.title ?? name)}"></div>`;
    // Tap to zoom in on that spot, and again to fit it back.
    $('img', body).onclick = e => {
      const img = e.currentTarget, r = img.getBoundingClientRect(), box = body.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      img.parentElement.classList.toggle('big');
      body.scrollLeft = img.offsetLeft + x * img.offsetWidth - (e.clientX - box.left);
      body.scrollTop = img.offsetTop + y * img.offsetHeight - (e.clientY - box.top);
    };
  } else {
    const all = await blob.text(), text = all.slice(0, MAX_SHOWN);
    const html = ['md', 'markdown'].includes(ext)
      ? `<div class="answer">${mdBlocks(text.replace(/^---\n[\s\S]*?\n---\n/, '')).map(b => (/^[-*_]{3,}$/.test(b.text) ? '<hr>' : `<${b.tag}>${b.html}</${b.tag}>`)).join('')}</div>`
      : `<pre class="vtext">${esc(text)}</pre>`;
    body.innerHTML = `<div class="vpad">${html}${all.length > text.length ? '<p class="notx">Only the start is shown. Share it to see the rest.</p>' : ''}</div>`;
  }
}
function closeDoc() { document.querySelectorAll('.viewer').forEach(n => n.remove()); }
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDoc(); });

// ---------- routing ----------
function route() {
  const a = location.hash.match(/^#a=(.+)$/);
  const sp = location.hash.match(/^#s=(.+)$/);
  const rv = location.hash.match(/^#d=(.+)$/);
  const tm = location.hash.match(/^#t=(.+)$/);
  const id = a ? decodeURIComponent(a[1]) : null;
  const termId = tm ? decodeURIComponent(tm[1]) : null;
  const reviewId = rv ? decodeURIComponent(rv[1]) : null;
  closeSheet();
  closeDoc();
  const moved = id !== state.openId;
  if (moved) { state.detail = id ? state.details.get(id) ?? null : null; state.showAllTurns = false; state.openStrips.clear(); delete $('#s-scroll').dataset.seen; $('#s-body').innerHTML = ''; }
  state.openId = id;
  if (id && state.jump?.id === id) { state.showAllTurns = true; state.wholeId = id; }
  else if (state.wholeId !== id) { state.wholeId = null; state.jump = null; state.hit = null; }
  if (!id && !reviewId && !termId) state.fromHome = null;
  if (reviewId !== state.reviewId) { state.review = reviewId ? { c: null, open: new Set(), patches: new Map(), error: null } : null; $('#ch-scroll').scrollTop = 0; }
  state.reviewId = reviewId;
  if (termId !== state.termId) {
    clearTimeout(state.term?.timer);
    state.term = termId ? { text: null, old: null, timer: null, busy: false } : null;
    $('#t-in').value = '';
    $('#t-body').innerHTML = '';
  }
  state.termId = termId;
  state.spaceId = sp ? decodeURIComponent(sp[1]) : id ? state.agents.get(id)?.spaceId ?? null : null;
  const depth = termId ? 4 : reviewId ? 3 : id ? 2 : sp ? 1 : 0;
  const view = ['herd', 'space', 'session', 'changes', 'term'][depth];
  if (lastDepth !== null && depth !== lastDepth) slideIn($(`#${view}`), depth > lastDepth ? 'in-fwd' : 'in-back');
  lastDepth = depth;
  $('#herd').hidden = !!(id || sp || reviewId || termId);
  $('#term').hidden = !termId;
  $('#changes').hidden = !reviewId;
  $('#space').hidden = !sp;
  $('#session').hidden = !id;
  if (moved) { draft.value = id ? drafts.get(id) : ''; grow(draft); renderAttached(); } // each agent has its own
  render();
  if (reviewId) renderReview();
  if (id) loadDetail({ fresh: state.jump?.id === id });
  if (reviewId) loadReview();
  if (termId) { renderTermGo(); pollTerm(); }
}

let lastDepth = null;
function slideIn(el, cls) {
  el.classList.remove('in-fwd', 'in-back');
  void el.offsetWidth; // restart the animation
  el.classList.add(cls);
  el.addEventListener('animationend', () => el.classList.remove(cls), { once: true });
}

function render() {
  setBadge();
  if (state.termId) renderTermHead();
  else if (state.reviewId) renderPush();
  else if (state.openId) renderSession();
  else if (location.hash.startsWith('#s=')) renderSpace();
  else renderHerd();
}

let toastT;
function toast(msg, action, ms) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>${action ? `<button>${esc(action.label)}</button>` : ''}`;
  if (action) $('button', t).onclick = () => { t.hidden = true; action.run(); };
  // Sit just above the reply bar in the session view, so it doesn't cover the queue.
  const foot = state.openId ? $('#dock') : state.termId ? $('#t-foot') : null;
  t.style.bottom = foot ? `${foot.offsetHeight + 10}px` : '';
  t.hidden = false;
  clearTimeout(toastT);
  toastT = setTimeout(() => { t.hidden = true; }, ms ?? (action ? 5000 : 2600));
}

// ---------- notifications ----------
// The bell turns push on for this phone. While the app is on screen it tells the Mac,
// which then holds pushes for you (they'd only repeat what you're looking at).
const push = { support: browserSupport(), key: null, on: false };
// Keep the app icon's badge at the number of agents asking you. Needs notifications on.
let lastBadge = null;
function setBadge() {
  if (!push.on || !navigator.setAppBadge) return;
  const n = badgeCount([...state.agents.values()]);
  if (n === lastBadge) return;
  lastBadge = n;
  navigator.setAppBadge(n).catch(() => {});
}
function renderBell() {
  const b = $('#bell');
  b.hidden = push.support === 'unsupported' || (push.support === 'ok' && !push.key);
  b.setAttribute('aria-pressed', String(push.on));
  b.setAttribute('aria-label', push.on ? 'Notifications on' : 'Turn on notifications');
}
async function loadPush() {
  if (push.support !== 'ok') return renderBell();
  try {
    const { key } = await api('/api/push');
    push.key = key;
    if (Notification.permission === 'granted') pushWorker().catch(() => {});
    const sub = await currentSubscription().catch(() => null);
    // The Mac may have forgotten this phone (say the push service once refused it), and can only
    // tell us about your phones together, so sign this one up again every time.
    if (sub) await api('/api/push/subscribe', sub.toJSON()).catch(() => {});
    push.on = !!sub;
    setBadge();
    sayVisible(!document.hidden);
  } catch { push.key = null; }
  renderBell();
}
// Only a phone with notifications on counts, so a Whistle tab left open on the Mac
// doesn't hold back pushes to the phone.
function sayVisible(visible) {
  if (!push.on) return;
  fetch('/api/push/presence', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visible }), keepalive: true }).catch(() => {});
}
async function togglePush() {
  if (push.support === 'install') return toast('Add Whistle to your Home Screen to get notifications: Share → Add to Home Screen.', null, 5000);
  if (push.on) {
    return confirmSheet({ title: 'Turn notifications off?', body: "This phone stops hearing when an agent asks you something or finishes.", label: 'Turn off', run: async () => {
      await disablePush(api).catch(() => {});
      push.on = false; lastBadge = null; navigator.clearAppBadge?.().catch(() => {}); renderBell(); toast('Notifications off');
    } });
  }
  try {
    await enablePush(api, push.key);
    push.on = true; renderBell(); sayVisible(true); setBadge();
    toast("Notifications on. You'll hear when an agent asks you something or finishes.", null, 4000);
  } catch (e) {
    toast(e.code === 'denied' ? 'Notifications are blocked. Turn them on in Settings → Notifications → Whistle.' : `Couldn't turn notifications on: ${e.message}`, null, 5000);
  }
}
// A tapped notification opens its agent, even when the app was already open.
navigator.serviceWorker?.addEventListener('message', e => { if (typeof e.data?.open === 'string') location.hash = e.data.open; });
setInterval(() => { if (!document.hidden) sayVisible(true); }, 30_000);

// ---------- events ----------
// Long-press a reply button to put its text in the composer instead of sending it.
// Long-press a space for its menu.
let pressT = null, pressed = false, px = 0, py = 0;
document.addEventListener('pointermove', e => { if (Math.hypot(e.clientX - px, e.clientY - py) > 10) clearTimeout(pressT); });
// Long-press a space or an agent card for its menu; a suggestion chip for its text in the draft.
const AGENT_CARD = '.card[data-id],.starred[data-id]';
// A tab in the strip of starred conversations: long-press to rename it.
const STAR_TAB = '#s-switch [data-open]';
const COPYABLE = '.answer > *,.you';
const PRESSABLE = `[data-act],[data-space],${AGENT_CARD},${STAR_TAB},${COPYABLE}`;
// Start loading an agent as soon as a finger lands on it, so it's there by the tap.
document.addEventListener('pointerdown', e => {
  const open = e.target.closest('[data-open]');
  if (open) fetchDetail(open.dataset.open).catch(() => {});
}, { capture: true });
document.addEventListener('pointerdown', e => {
  const el = e.target.closest(PRESSABLE);
  if (!el || (el.matches(AGENT_CARD) && e.target.closest('.chip'))) return;
  // A mouse selects text the usual way, and a held link keeps the phone's own link menu.
  if (el.matches(COPYABLE) && (e.pointerType === 'mouse' || e.target.closest('a'))) return clearTimeout(pressT);
  px = e.clientX; py = e.clientY;
  clearTimeout(pressT);
  const menu = el.dataset.space ? () => spaceMenu(el.dataset.space) : el.matches(AGENT_CARD) ? () => agentMenu(el.dataset.id) : el.matches(STAR_TAB) ? () => renameAgent(el.dataset.open, { held: true }) : el.matches(COPYABLE) ? () => copySheet(el) : null;
  if (menu) {
    pressT = setTimeout(() => { pressed = true; getSelection()?.removeAllRanges(); navigator.vibrate?.(10); menu(); }, 450);
    return;
  }
  pressT = setTimeout(() => {
    const a = state.agents.get(el.dataset.act);
    const chip = a?.suggestions?.[Number(el.dataset.i)];
    if (!chip?.text) return;
    pressed = true;
    if (state.openId !== a.id) location.hash = `a=${encodeURIComponent(a.id)}`;
    setTimeout(() => {
      setDraft(a.id, joined(drafts.get(a.id), chip.text));
      draft.focus();
      draft.setSelectionRange(draft.value.length, draft.value.length);
    }, 0);
  }, 450);
});
for (const ev of ['pointerup', 'pointercancel']) document.addEventListener(ev, () => clearTimeout(pressT));
document.addEventListener('selectstart', e => { if (e.target.closest?.(`[data-space],${AGENT_CARD},${STAR_TAB}`)) e.preventDefault(); });
document.addEventListener('contextmenu', e => {
  const native = e.target.closest(COPYABLE) && (e.target.closest('a') || matchMedia('(pointer: fine)').matches);
  if (e.target.closest(PRESSABLE) && !native) e.preventDefault();
  // A mouse right-click does the same as a long press on a space, an agent card or a starred tab.
  if (e.pointerType === 'touch' || pressed) return;
  const sp = e.target.closest('[data-space]'), card = e.target.closest(AGENT_CARD), tab = e.target.closest(STAR_TAB);
  if (sp) spaceMenu(sp.dataset.space);
  else if (card && !e.target.closest('.chip')) agentMenu(card.dataset.id);
  else if (tab) renameAgent(tab.dataset.open);
});

// Letting go of a long press can count as a tap on whatever just opened under the finger. Drop that one tap.
document.addEventListener('pointerdown', () => { pressed = false; }, { capture: true });
// That tap's mousedown would also take the focus from a field the long press opened.
document.addEventListener('mousedown', e => { if (pressed) e.preventDefault(); }, { capture: true });
document.addEventListener('click', e => {
  if (!pressed) return;
  pressed = false;
  e.preventDefault();
  e.stopPropagation();
}, { capture: true });

document.addEventListener('click', e => {
  const el = e.target.closest('[data-doc],[data-shot],[data-space],[data-act],[data-done],[data-star],[data-unqueue],[data-open],[data-filter],[data-stop],[data-clear],[data-esc],[data-keys],[data-strip],[data-earlier],[data-review],[data-file],[data-term],[data-tkey],.answer > *');
  if (!el) return;
  if (el.dataset.doc) openDoc(el.dataset.doc);
  else if (el.dataset.shot) openDoc(el.dataset.shot, { src: el.getAttribute('src'), title: el.alt });
  else if (el.dataset.space) location.hash = `s=${encodeURIComponent(el.dataset.space)}`;
  else if (el.dataset.act) {
    const a = state.agents.get(el.dataset.act);
    const chip = a?.suggestions?.[Number(el.dataset.i)];
    if (chip) act(a.id, chip);
  } else if (el.dataset.done) markDone(el.dataset.done);
  else if (el.dataset.star) star(el.dataset.star);
  else if (el.dataset.unqueue) {
    fetch(`/api/agents/${encodeURIComponent(state.openId)}/queue/${encodeURIComponent(el.dataset.unqueue)}`, { method: 'DELETE' })
      .then(r => toast(r.ok ? 'Removed from the queue' : 'Already sent'));
  }
  else if (el.dataset.open) {
    const id = el.dataset.open;
    state.fromHome = el.closest('#herd,#s-switch') ? id : null;
    state.jump = el.dataset.at ? { id, at: el.dataset.at } : null;
    location.hash = `a=${encodeURIComponent(id)}`;
  }
  else if (el.dataset.filter) setFilter(el.dataset.filter);
  else if (el.dataset.stop) stop(el.dataset.stop);
  else if (el.dataset.clear) clearSession(el.dataset.clear);
  else if (el.dataset.esc) act(el.dataset.esc, { keys: ['esc'], label: 'Esc' });
  else if (el.dataset.keys) act(state.openId, { keys: JSON.parse(el.dataset.keys), label: el.querySelector('b')?.textContent, quiet: 'quiet' in el.dataset });
  else if (el.dataset.tkey) termKey(el.dataset.tkey);
  else if (el.dataset.term) location.hash = `t=${encodeURIComponent(el.dataset.term)}`;
  else if (el.dataset.review) location.hash = `d=${encodeURIComponent(el.dataset.review)}`;
  else if (el.dataset.file !== undefined) {
    const { open } = state.review, f = el.dataset.file;
    if (open.has(f)) open.delete(f); else { open.add(f); loadPatch(f); }
    renderReview();
  }
  else if (el.dataset.strip !== undefined) {
    const ol = el.nextElementSibling;
    ol.hidden = !ol.hidden;
    el.setAttribute('aria-expanded', String(!ol.hidden));
    state.openStrips[ol.hidden ? 'delete' : 'add'](el.dataset.strip);
  } else if (el.dataset.earlier !== undefined) { state.showAllTurns = true; renderSession(); }
  else if (el.closest('.answer') && !e.target.closest('a')) openSheet(el);
});

$('#back').onclick = () => { location.hash = state.fromHome === state.openId ? '' : spaceHash(state.agents.get(state.openId) || state.detail?.agent); };
$('#find').addEventListener('focus', () => { if (!state.found) { state.found = { q: '', terms: [], results: null }; render(); } });
$('#find').addEventListener('input', () => { state.found ||= { q: '', terms: [], results: null }; findSoon(); });
$('#find-f').onsubmit = e => { e.preventDefault(); $('#find').blur(); findSoon(0); };
$('#find-x').onclick = closeFind;
// Scrolling the results puts the keyboard away.
$('#found-scroll').addEventListener('touchmove', () => $('#find').blur(), { passive: true });
$('#t-back').onclick = () => { location.hash = `a=${encodeURIComponent(state.termId)}`; };
$('#t-more').onclick = toggleEarlier;
$('#t-wrap').onclick = () => { localSet('whistle.term', localGet('whistle.term') === 'exact' ? 'wrap' : 'exact'); renderTermHead(); $('#t-scroll').scrollTop = $('#t-scroll').scrollHeight; };
$('#t-form').onsubmit = e => { e.preventDefault(); termType(); };
$('#t-in').addEventListener('input', renderTermGo);
// Keep the phone's keyboard up while you tap keys.
$('#t-foot').addEventListener('mousedown', e => { if (e.target.closest('button')) e.preventDefault(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) pollTerm(); });
$('#ch-back').onclick = () => { location.hash = `a=${encodeURIComponent(state.reviewId)}`; };
$('#ch-push').onclick = pushReviewed;
$('#sp-back').onclick = () => { location.hash = ''; };
$('#s-star').onclick = () => star(state.openId);
$('#s-ttl').onclick = () => agentMenu(state.openId);
$('#sp-new').onclick = quickAgent;
$('#sp-opts').onclick = () => newAgentSheet(state.spaceId);
$('#new-space').onclick = newSpaceSheet;
$('#bell').onclick = () => togglePush();
$('#hidden-t').onclick = () => { state.showHidden = !state.showHidden; renderHerd(); };
window.addEventListener('hashchange', route);

// The box shows the open agent's draft. Every change is saved under that agent.
const draft = $('#draft');
const drafts = new Drafts((() => { try { return localStorage; } catch { return null; } })());
function setDraft(id, text) {
  drafts.set(id, text);
  if (state.openId === id) { draft.value = text; grow(draft); }
}
draft.addEventListener('input', () => { grow(draft); if (state.openId) drafts.set(state.openId, draft.value); });
draft.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('#composer').requestSubmit(); } });
// ---------- screenshots ----------
// Picked or pasted images wait as thumbnails above the composer and go up when you send.
const pics = new Map(); // agentId -> [{ blob, url }]. Not saved: they're gone if the app closes.
const picsOf = id => pics.get(id) ?? [];
const anyPics = () => [...pics.values()].some(list => list.length);
const uploading = new Set(); // agents whose screenshots are going up, so a second tap can't send them twice
const READABLE = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];

// iPhone photos can be HEIC, which the agent can't read; redraw anything else as JPEG.
async function readable(file) {
  if (READABLE.includes(file.type)) return file;
  const bmp = await createImageBitmap(file);
  const c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
  c.getContext('2d').drawImage(bmp, 0, 0);
  return new Promise((res, rej) => c.toBlob(b => (b ? res(b) : rej(new Error('could not convert image'))), 'image/jpeg', 0.9));
}

async function attach(files, id = state.openId) { // converting takes a while, and you may move on
  for (const f of files) {
    if (!f.type.startsWith('image/')) continue;
    try {
      const blob = await readable(f);
      pics.set(id, [...picsOf(id), { blob, url: URL.createObjectURL(blob) }]);
    } catch { toast(`Couldn't read ${f.name || 'that image'}.`); }
  }
  renderAttached();
}

function renderAttached() {
  const sending = uploading.has(state.openId);
  $('#s-attached').innerHTML = picsOf(state.openId).map((a, i) => `<div class="thumb${sending ? ' sending' : ''}"><img src="${a.url}" data-shot="screenshot-${i + 1}" role="button" alt="Screenshot ${i + 1}">${sending ? '' : `<button type="button" class="tx" data-detach="${i}" aria-label="Remove screenshot ${i + 1}">✕</button>`}</div>`).join('');
}

function dropPics(id, gone) {
  gone.forEach(a => URL.revokeObjectURL(a.url));
  pics.set(id, picsOf(id).filter(a => !gone.includes(a)));
  renderAttached();
}

$('#attach').onclick = () => $('#files').click();
$('#files').addEventListener('change', e => { attach([...e.target.files]); e.target.value = ''; });
$('#s-attached').addEventListener('click', e => {
  const b = e.target.closest('[data-detach]');
  if (!b) return;
  dropPics(state.openId, [picsOf(state.openId)[Number(b.dataset.detach)]].filter(Boolean));
});
draft.addEventListener('paste', e => {
  const imgs = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
  if (!imgs.length) return;
  e.preventDefault();
  attach(imgs);
});

$('#send').addEventListener('mousedown', e => e.preventDefault()); // keep the phone's keyboard up

// What you sent slides up out of the box to its place in the conversation, or, queued, up
// and away. It's a copy that moves: the conversation can be redrawn halfway.
const boxTop = () => draft.getBoundingClientRect().top;
function flyUp(message, from, { queued = false } = {}) {
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const scroller = $('#s-scroll'), body = $('#s-body');
  scroller.scrollTop = scroller.scrollHeight; // you may have been reading further up
  const bubble = queued ? null : $('.you.pending', body);
  bubble?.classList.add('flew'); // its own pop-in starts it small, which would be measured
  const to = bubble?.getBoundingClientRect();
  if (!queued && (!to || to.top < scroller.getBoundingClientRect().top)) return; // too tall to fly
  const el = document.createElement('div');
  el.innerHTML = youHtml(message, ' flight');
  const ghost = el.firstElementChild;
  if (to) Object.assign(ghost.style, { left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px` });
  else Object.assign(ghost.style, { right: '16px', top: `${from - 70}px`, maxWidth: '85%', maxHeight: '140px', overflow: 'hidden' });
  document.body.append(ghost);
  if (to) { state.pending.flew = true; body.classList.add('flying'); }
  const start = `translateY(${from - (to ? to.top : from - 70)}px)`;
  const done = () => { ghost.remove(); if (!$('.you.flight:not([data-queued])')) body.classList.remove('flying'); };
  if (queued) ghost.dataset.queued = '';
  ghost.animate([{ transform: start, opacity: 1 }, { transform: 'none', opacity: queued ? 0 : .7 }], { duration: 380, easing: 'cubic-bezier(.2, .9, .3, 1)' }).finished.then(done, done);
}

$('#composer').addEventListener('submit', async e => {
  e.preventDefault();
  const id = state.openId;
  if (!id) return;
  if (uploading.has(id)) return toast('Still sending the last one…');
  const before = draft.value, typed = before.trim(), shots = picsOf(id);
  if (!typed && !shots.length) return;
  // The box empties now, but the draft stays saved until the message is really on its way.
  const from = boxTop();
  drafts.set(id, before);
  draft.value = '';
  grow(draft);
  const queuing = state.agents.get(id)?.status === 'working';
  const optimistic = !shots.length;
  if (optimistic) {
    if (!queuing) { showPending(id, typed); state.sent.add(id); }
    renderSession();
    flyUp(typed, from, { queued: queuing });
  }
  try {
    let text = typed;
    if (shots.length) {
      uploading.add(id);
      renderAttached();
      text = withImages(typed, await Promise.all(shots.map(a => uploadShot(a, { onRetry: () => toast('Slow connection. Trying the screenshot again…') }))));
    }
    if (queuing) {
      await api(`/api/agents/${encodeURIComponent(id)}/queue`, { text });
      if (state.openId !== id) toast(`Queued for ${state.agents.get(id)?.project || 'agent'}`); // you left while it uploaded
    } else {
      if (!optimistic) { showPending(id, text); render(); if (state.openId === id) flyUp(text, boxTop()); }
      await api(`/api/agents/${encodeURIComponent(id)}/prompt`, { text });
      state.sent.add(id);
      if (state.openId !== id) toast(`Sent to ${state.agents.get(id)?.project || 'agent'}`);
    }
    uploading.delete(id);
    dropPics(id, shots);
    // Unless you've typed something new meanwhile. Left and came back? Then the box shows it again; empty that too.
    if (drafts.get(id) === before) setDraft(id, '');
  } catch (err) {
    uploading.delete(id);
    state.sent.delete(id);
    if (state.pending?.id === id) state.pending = null;
    const since = drafts.get(id);
    setDraft(id, since === before || !since ? before : joined(before, since)); // back where it was written, not in what's open now
    render();
    renderAttached();
    toast(state.openId === id ? notSent(err) : `${notSent(err).replace(/[.\s]*$/, '.')} It's saved as a draft for ${state.agents.get(id)?.project || 'that agent'}.`);
  }
});

// ---------- hold to talk ----------
// Hold the mic and talk; let go to send, slide away to throw it away.
// Tap it instead to talk hands-free until you tap it again or pick "Do it" / "Think it through".
// The phone records, whisper on the Mac turns it into text, then `onText(text, { think })` decides
// where it goes. think is true/false when you picked, null when you didn't (so it's a guess).
let talking = null; // the mic that's recording, so two never run at once
$('#rec-go').onclick = () => talking?.finish('send', false);
$('#rec-think').onclick = () => talking?.finish('send', true);
$('#rec-x').onclick = () => talking?.finish('cancel');

// `where` is what's open when you start talking: transcribing takes a while and you may have moved on.
function holdToTalk(btn, onText, where = () => null) {
  let from = null;
  let pressing = false, free = false, busy = false, rec = null, stream = null, chunks = [], t0 = 0, down = 0, x0 = 0, y0 = 0, tick = null, lock = null;
  const panel = $('#rec');
  const me = { finish: (outcome, think) => finish(outcome, think) };
  const label = btn.querySelector('span'), idleLabel = label?.innerHTML; // the big bars say what a tap does now
  const show = (cls, title, sub) => {
    panel.hidden = false;
    panel.className = `rec ${cls}`;
    panel.style.bottom = `${(btn.closest('footer')?.offsetHeight ?? 80) + 14}px`; // just above the bar it came from
    $('#rec-t').textContent = title;
    $('#rec-s').textContent = sub;
    $('#rec-acts').hidden = cls !== 'free';
    btn.classList.toggle('on', cls === 'on' || cls === 'free');
    btn.classList.toggle('away', cls === 'away');
    btn.classList.toggle('busy', cls === 'busy');
    if (label) label.innerHTML = cls === 'free' ? 'Tap to send<small>Hands-free</small>' : idleLabel;
  };
  const reset = () => {
    clearInterval(tick);
    stream?.getTracks().forEach(t => t.stop());
    lock?.release().catch(() => {});
    stream = rec = lock = null;
    free = pressing = false;
    if (talking === me) talking = null;
    panel.hidden = true;
    $('#rec-acts').hidden = true;
    btn.classList.remove('on', 'away', 'busy');
    if (label) label.innerHTML = idleLabel;
  };
  const clock = () => { const s = Math.floor((Date.now() - t0) / 1000); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const title = () => `Listening… ${clock()}`;

  const goFree = () => {
    free = true;
    navigator.vibrate?.([10, 60, 10]);
    show('free', title(), 'Talk as long as you like, then pick how it goes.');
    navigator.wakeLock?.request('screen').then(l => { lock = l; }).catch(() => {}); // a locked screen stops the mic
  };

  const finish = (outcome, think = null) => {
    const r = rec;
    if (!r) return reset();
    const long = free;
    clearInterval(tick);
    r.onstop = async () => {
      const blob = new Blob(chunks, { type: r.mimeType || 'audio/mp4' });
      reset();
      if (outcome === 'cancel') return;
      busy = true;
      show('busy', 'Transcribing…', long ? 'A long one takes a few seconds' : 'One moment');
      try {
        const res = await fetch('/api/transcribe', { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data.error?.message || `HTTP ${res.status}`);
        reset();
        if (!data.text) toast("Didn't catch that. Try again a little closer.");
        else await onText(data.text, { think, from });
      } catch (err) {
        reset();
        toast(`Not transcribed: ${err.message}`, null, 5000);
      } finally { busy = false; }
    };
    r.stop();
  };

  btn.addEventListener('contextmenu', e => e.preventDefault());
  btn.addEventListener('pointerdown', async e => {
    e.preventDefault();
    if (free && talking === me) return finish('send'); // the second tap ends it; how it goes is guessed
    if (pressing || busy || rec || talking) return;
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) return toast('This browser cannot record audio.');
    talking = me;
    from = where();
    pressing = true;
    down = t0 = Date.now();
    x0 = e.clientX; y0 = e.clientY;
    try { btn.setPointerCapture?.(e.pointerId); } catch { /* the pointer is already gone */ }
    show('on', 'Listening…', 'Let go to send · slide away to cancel');
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      reset();
      return toast('Whistle needs the microphone. Allow it in Settings › Safari › Microphone.', null, 5000);
    }
    if (!pressing && !free) return reset(); // let go (or slid away) while the permission prompt was up
    const type = recordingType(t => MediaRecorder.isTypeSupported(t));
    rec = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
    chunks = [];
    rec.ondataavailable = ev => { if (ev.data.size) chunks.push(ev.data); };
    rec.start();
    t0 = Date.now();
    navigator.vibrate?.(10);
    tick = setInterval(() => { if (btn.classList.contains('on')) $('#rec-t').textContent = title(); }, 250);
  });
  btn.addEventListener('pointermove', e => {
    if (!pressing || !rec) return;
    const away = Math.hypot(e.clientX - x0, e.clientY - y0) > CANCEL_PX;
    if (away !== btn.classList.contains('away')) show(away ? 'away' : 'on', away ? 'Let go to cancel' : title(), away ? 'Slide back to keep it' : 'Let go to send · slide away to cancel');
  });
  const release = e => {
    if (!pressing) return;
    pressing = false;
    const outcome = e.type === 'pointercancel' ? 'cancel' : releaseOutcome({ ms: Date.now() - down, dx: e.clientX - x0, dy: e.clientY - y0 });
    if (outcome === 'tap') return goFree(); // keeps listening, even if the mic isn't on yet
    if (!rec) return; // still waiting on the microphone; reset happens there
    finish(outcome);
  };
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
}

// On the home screen: Haiku picks the space, folder or repo; the card confirms it.
holdToTalk($('#home-mic'), (text, { think }) => routeSheet(text, { think }));
// In a space: what you said starts a new agent there.
holdToTalk($('#sp-mic'), (spoken, { think, from }) => {
  const heard = spokenIntent(spoken), t = think ?? heard.think;
  startAgent(from, t ? 'Brainstorm' : '', t ? brainstormPrompt(heard.text) : heard.text, undefined, { plan: t }).catch(() => {});
}, () => state.spaceId);
// In an agent: it goes in the composer after anything typed, and sends (or queues).
holdToTalk($('#mic'), (spoken, { think, from }) => {
  const heard = spokenIntent(spoken);
  if (state.openId !== from) { // you left while it transcribed: send it where you said it, not to what's open now
    const text = think ?? heard.think ? brainstormPrompt(heard.text) : heard.text;
    const a = state.agents.get(from);
    if (a?.status !== 'working') return act(from, { text });
    return api(`/api/agents/${encodeURIComponent(from)}/queue`, { text })
      .then(() => toast(`Queued for ${a.project || 'agent'}`), err => toast(notSent(err)));
  }
  draft.value = spokenDraft(draft.value, heard.text);
  if (think ?? heard.think) draft.value = brainstormPrompt(draft.value);
  grow(draft);
  $('#composer').requestSubmit();
}, () => state.openId);

setInterval(() => { if (!state.openId) render(); }, 30_000); // keep "5m ago" fresh
connect();
route();
loadPrefs();
loadMarks();
loadPush();
pullToRefresh($('#herd-scroll'));
pullToRefresh($('#sp-scroll'));
pullToRefresh($('#s-scroll'));
pullToRefresh($('#ch-scroll'));
document.addEventListener('visibilitychange', () => {
  sayVisible(!document.hidden);
  if (document.hidden) return;
  if (updatePending && safeToReload()) return location.reload();
  if (es?.readyState === EventSource.CLOSED) connect(); // iOS can kill the stream while suspended
  if (state.openId) refreshDetailSoon();
  loadPrefs();
  loadMarks();
});
