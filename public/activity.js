// What the line above the composer says while an agent works: what it's doing, in plain
// words, and roughly for how long. Kept calm on purpose: no seconds, no counters. Pure, so
// it can be tested in node.

const QUIET_MS = 3 * 60_000;    // nothing new for this long is worth a mention
const BETWEEN_MS = 8000;        // a finished step still says what's going on for this long
export const HOLD_MS = 4000;    // quick steps would flicker past; each label stays this long

export function spell(ms) {
  const m = Math.max(0, Math.floor(ms / 60_000)), h = Math.floor(m / 60);
  return [h && `${h} h`, m % 60 && `${m % 60} min`].filter(Boolean).join(' ');
}

// Steps are named after the fact ("Edited app.js") or as an order ("Run the tests").
const PAST = { Edited: 'Editing', Wrote: 'Writing', Ran: 'Running', Searched: 'Searching', Listed: 'Listing', Fetched: 'Fetching', Updated: 'Updating', Loaded: 'Loading', Asked: 'Asking' };
const ORDERS = new Set('add build capture check clean commit compare confirm copy count create delete deploy download edit extract fetch find fix get inspect install list look make measure move open print publish push put read rebuild remove rename render rerun restart run save search send set show start stop test trace try update upload verify view wait watch write'.split(' '));
const DOUBLED = new Set(['commit', 'get', 'put', 'rerun', 'run', 'set', 'stop']);
const NOUNS = new Set(['build', 'commit', 'copy', 'count', 'list', 'look', 'print', 'search', 'set', 'test', 'trace', 'view', 'watch']); // after "and", as likely a thing as an order

const ing = verb => (DOUBLED.has(verb.toLowerCase()) ? verb + verb.at(-1) : verb.replace(/e$/, '')) + 'ing';

export function doing(label) {
  const first = label.match(/^[A-Za-z]+(?=\s|$)/)?.[0] ?? '';
  if (PAST[first]) return PAST[first] + label.slice(first.length);
  if (!ORDERS.has(first.toLowerCase())) return label;
  return ing(first) + label.slice(first.length)
    .replace(/\b(and|then) ([a-z]+)\b/g, (all, and, verb) => (ORDERS.has(verb) && !NOUNS.has(verb) ? `${and} ${ing(verb)}` : all));
}

// `turn` is the last one in the transcript. `pending` is a message sent but not in the
// transcript yet: the last turn is then the one before it, so it says nothing about now.
export function activity(agent, { turn = null, pending = null, now = Date.now() } = {}) {
  if (agent?.status !== 'working' || agent.question) return null;
  if (pending) return { label: 'Thinking', detail: spell(now - pending.at) };
  if (!turn) return { label: agent.live ? doing(agent.live) : 'Working', detail: '' };
  const quiet = now - Date.parse(turn.endedAt);
  const step = turn.steps.findLast(s => s.ok === null) ?? (quiet < BETWEEN_MS ? turn.steps.at(-1) : null);
  return {
    label: step ? doing(step.label) : 'Thinking',
    // The same animation over a stuck agent would mislead, so say when it goes quiet.
    detail: quiet >= QUIET_MS ? `quiet for ${spell(quiet)}` : spell(now - Date.parse(turn.at)),
  };
}

// What to show, given what's showing ({ id, label, at }): the new label, or the old one
// until it has been up long enough to read.
export function settle(shown, id, label, now = Date.now()) {
  if (shown?.id === id && (shown.label === label || now - shown.at < HOLD_MS)) return shown;
  return { id, label, at: now };
}
