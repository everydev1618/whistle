import { test } from 'node:test';
import assert from 'node:assert/strict';
import { placeLine, badgeCount, groupAgents, isSeen, isDone, turnKey, spaceTiles, spaceAgents, arrangeSpaces, hasLanded, sendSettled, starredAgents, toggleStar } from '../public/herd.js';

const NOW = Date.parse('2026-11-08T20:00:00Z');
const ago = h => new Date(NOW - h * 3600e3).toISOString();
const ag = (id, status, hoursAgo, extra = {}) => ({ id, status, session: 'default', endedAt: ago(hoursAgo), ...extra });
const ids = list => list.map(a => a.id);

test('a turn is identified by when it ended', () => {
  assert.equal(turnKey(ag('a', 'done', 1)), ago(1));
  assert.equal(turnKey({ id: 'a', endedAt: null, lastPrompt: 'go' }), 'go');
});

test('seen: idle in herdr, or opened in whistle for this same turn', () => {
  const a = ag('a', 'done', 1);
  assert.equal(isSeen(a, {}), false);
  assert.equal(isSeen(a, { a: { seen: ago(1) } }), true);
  assert.equal(isSeen(a, { a: { seen: ago(5) } }), false, 'seen an older turn');
  assert.equal(isSeen(ag('b', 'idle', 1), {}), true);
});

test('done only counts for the turn it was marked on', () => {
  const a = ag('a', 'done', 1);
  assert.equal(isDone(a, { a: { done: ago(1) } }), true);
  assert.equal(isDone(a, { a: { done: ago(5) } }), false);
});

test('groups: asking, finished (recent, not done; unseen first), working, earlier', () => {
  const agents = [
    ag('ask', 'blocked', 2),
    ag('seenNew', 'idle', 1),
    ag('unseenOld', 'done', 3),
    ag('doneIt', 'done', 0.5),
    ag('stale', 'done', 30),
    ag('run', 'working', 0.1),
    ag('askDone', 'blocked', 1),
  ];
  const marks = { doneIt: { done: ago(0.5) }, askDone: { done: ago(1) } };
  const g = groupAgents(agents, marks, NOW);
  assert.deepEqual(ids(g.asking), ['askDone', 'ask'], 'asking ignores done marks');
  assert.deepEqual(ids(g.finished), ['unseenOld', 'seenNew']);
  assert.deepEqual(ids(g.working), ['run']);
  assert.deepEqual(ids(g.earlier), ['doneIt', 'stale']);
});

test('a done agent comes back to finished when it ends a new turn', () => {
  const marks = { a: { done: ago(5), seen: ago(5) } };
  const g = groupAgents([ag('a', 'done', 1)], marks, NOW);
  assert.deepEqual(ids(g.finished), ['a']);
  assert.equal(isSeen(g.finished[0], marks), false);
});

test('a space tile counts what needs you: asking, new finishes, working', () => {
  const spaces = [{ id: 'default/w1', session: 'default', label: 'demo', number: 1 }, { id: 'default/w2', session: 'default', label: 'quiet', number: 2 }];
  const agents = [
    ag('default/w1:p1', 'blocked', 1, { spaceId: 'default/w1' }),
    ag('default/w1:p2', 'done', 1, { spaceId: 'default/w1' }),
    ag('default/w1:p3', 'done', 2, { spaceId: 'default/w1' }),
    ag('default/w1:p4', 'working', 0, { spaceId: 'default/w1' }),
    ag('default/w1:p5', 'idle', 3, { spaceId: 'default/w1' }),
    ag('default/w2:p1', 'idle', 30, { spaceId: 'default/w2' }),
  ];
  const marks = { 'default/w1:p3': { seen: ago(2) } };
  const tiles = spaceTiles(spaces, agents, marks);
  assert.deepEqual(tiles.map(t => [t.space.label, t.total, t.asking, t.fresh, t.working, t.endedAt]), [
    ['demo', 5, 1, 1, 1, ago(0)],
    ['quiet', 1, 0, 0, 0, ago(30)],
  ]);
});

test('a space lists its agents: asking, working, new, then the rest by recency', () => {
  const agents = [
    ag('s/w1:p1', 'idle', 5, { spaceId: 's/w1' }),
    ag('s/w1:p2', 'done', 1, { spaceId: 's/w1' }),
    ag('s/w1:p3', 'working', 2, { spaceId: 's/w1' }),
    ag('s/w1:p4', 'blocked', 3, { spaceId: 's/w1' }),
    ag('s/w1:p5', 'done', 4, { spaceId: 's/w1' }),
    ag('s/w2:p1', 'blocked', 1, { spaceId: 's/w2' }),
  ];
  const marks = { 's/w1:p2': { seen: ago(1) } };
  assert.deepEqual(ids(spaceAgents(agents, 's/w1', marks)), ['s/w1:p4', 's/w1:p3', 's/w1:p5', 's/w1:p2', 's/w1:p1']);
});

test('space page: agents marked done for this turn sink to the bottom', () => {
  const agents = [
    ag('s/w1:p1', 'done', 3, { spaceId: 's/w1' }),
    ag('s/w1:p2', 'done', 1, { spaceId: 's/w1' }),
    ag('s/w1:p3', 'idle', 2, { spaceId: 's/w1' }),
  ];
  const marks = { 's/w1:p2': { seen: ago(1), done: ago(1) } };
  assert.deepEqual(ids(spaceAgents(agents, 's/w1', marks)), ['s/w1:p1', 's/w1:p3', 's/w1:p2']);
});

const tileOf = (id, n, extra = {}) => ({ space: { id, label: id, number: n }, total: 1, asking: 0, working: 0, fresh: 0, endedAt: null, ...extra });
const tids = list => list.map(t => t.space.id);

test('active spaces (asking, working or new) go on top, most urgent first', () => {
  const tiles = [
    tileOf('quietOld', 1, { endedAt: ago(30) }),
    tileOf('newOne', 2, { fresh: 1, endedAt: ago(2) }),
    tileOf('busy', 3, { working: 2, endedAt: ago(5) }),
    tileOf('asks', 4, { asking: 1, endedAt: ago(9) }),
    tileOf('quietRecent', 5, { endedAt: ago(1) }),
    tileOf('empty', 6, { total: 0 }),
    tileOf('newer', 7, { fresh: 2, endedAt: ago(1) }),
  ];
  const { active, quiet, hidden } = arrangeSpaces(tiles, [], NOW);
  assert.deepEqual(tids(active), ['asks', 'busy', 'newer', 'newOne']);
  assert.deepEqual(tids(quiet), ['quietRecent', 'quietOld', 'empty'], 'quiet: most recently used first, empty last');
  assert.deepEqual(hidden, []);
});

test('hidden spaces leave both lists, even when active', () => {
  const tiles = [tileOf('a', 1, { asking: 1 }), tileOf('b', 2), tileOf('c', 3)];
  const { active, quiet, hidden } = arrangeSpaces(tiles, ['a', 'c', 'gone'], NOW);
  assert.deepEqual(tids(active), []);
  assert.deepEqual(tids(quiet), ['b']);
  assert.deepEqual(tids(hidden), ['a', 'c']);
});

test('a space whose only news is more than a day old stays quiet', () => {
  const tiles = [tileOf('stale', 1, { fresh: 1, endedAt: ago(30) }), tileOf('today', 2, { fresh: 1, endedAt: ago(3) })];
  const { active, quiet } = arrangeSpaces(tiles, [], NOW);
  assert.deepEqual(tids(active), ['today']);
  assert.deepEqual(tids(quiet), ['stale']);
});

test('the app icon badge counts agents asking, in every session', () => {
  assert.equal(badgeCount([ag('a', 'blocked', 1), ag('b', 'done', 1), { ...ag('c', 'blocked', 2), session: 'work' }]), 2);
  assert.equal(badgeCount([]), 0);
});

test('a sent message has landed only once a turn newer than the send has it', () => {
  const old = { prompt: 'yes', at: '2026-01-01T00:00:01Z' };
  const p = { text: 'yes', after: '2026-01-01T00:00:05Z' };
  assert.equal(hasLanded(p, [old]), false); // the last time you said yes
  assert.equal(hasLanded(p, [old, { prompt: 'yes ', at: '2026-01-01T00:00:09Z' }]), true);
  assert.equal(hasLanded({ text: 'yes', after: null }, [old]), true); // a new agent
  assert.equal(hasLanded(p, undefined), false);
});

test('a screenshot message lands with its paths', () => {
  const p = { text: 'Look at this screenshot.\n\n[Image: /x.png]', after: null };
  assert.equal(hasLanded(p, [{ prompt: 'Look at this screenshot.\n\n[Image: /x.png]', at: '2026-01-01T00:00:09Z' }]), true);
});

test('an agent we sent to is settled once it moves, even if we missed it working', () => {
  const was = { status: 'done', endedAt: 'a' };
  assert.equal(sendSettled(was, { ...was }), false);
  assert.equal(sendSettled(was, { ...was, status: 'working' }), true);
  assert.equal(sendSettled(was, { ...was, endedAt: 'b' }), true); // worked and finished while the phone was locked
  assert.equal(sendSettled({ status: 'blocked', endedAt: 'a' }, was), true); // dismissed its question
  assert.equal(sendSettled(was, undefined), true);
});

test('the line under an agent\'s title says where it is in herdr, or what Claude calls it', () => {
  assert.equal(placeLine({ title: 'Repo access', claudeTitle: 'Repo access', tab: '1', project: 'shop' }, 'Shop'), 'Shop · tab 1');
  assert.equal(placeLine({ title: 'Bugs', claudeTitle: 'Heading spacing', tab: 'Bugs', project: 'shop' }, 'Shop'), 'Shop · Heading spacing');
  assert.equal(placeLine({ title: 'Repo access', claudeTitle: 'Repo access', tab: 'Shared', project: 'shop' }, 'Shop'), 'Shop · Shared');
  assert.equal(placeLine({ title: 'Bugs', claudeTitle: '', tab: 'Bugs', project: 'shop' }), 'shop');
});

test('starred agents keep the order you starred them in, whatever they are doing', () => {
  const agents = [ag('default/1', 'idle', 40), ag('default/2', 'blocked', 1), ag('default/3', 'working', 0)];
  assert.deepEqual(ids(starredAgents(['default/3', 'default/1'], agents)), ['default/3', 'default/1']);
  assert.deepEqual(ids(starredAgents(['default/gone', 'default/2'], agents)), ['default/2'], 'closed agents are left out');
  assert.deepEqual(starredAgents([], agents), []);
});

test('starring adds to the end, and again takes it off', () => {
  const agents = [ag('default/1', 'idle', 1), ag('default/2', 'idle', 1)];
  const sessions = [{ name: 'default', running: true }];
  assert.deepEqual(toggleStar(['default/1'], 'default/2', agents, sessions), ['default/1', 'default/2']);
  assert.deepEqual(toggleStar(['default/1', 'default/2'], 'default/1', agents, sessions), ['default/2']);
});

test('starring forgets closed agents, but not ones whose session is only down', () => {
  const agents = [ag('default/1', 'idle', 1)];
  const sessions = [{ name: 'default', running: true }, { name: 'work', running: false }];
  assert.deepEqual(toggleStar(['default/gone', 'work/9'], 'default/1', agents, sessions), ['work/9', 'default/1']);
  assert.deepEqual(toggleStar(['default/9'], 'default/1', agents, []), ['default/9', 'default/1'], 'not connected yet');
});

test('a sent message has landed even if Claude Code spaced its lines differently', () => {
  assert.equal(hasLanded({ text: 'fix this:\nline two', after: null }, [{ prompt: 'fix this:\n\nline two', at: '2026-01-01T00:00:09Z' }]), true);
});
