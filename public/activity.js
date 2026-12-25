// What the activity bar above the composer says while an agent works. Pure, so it
// can be tested in node.

const QUIET_MS = 60_000;

export function clock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const two = n => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

const count = n => (n ? `${n} step${n === 1 ? '' : 's'}` : '');
const line = parts => parts.filter(Boolean).join(' · ');

// `turn` is the last one in the transcript. `pending` is a message sent but not in the
// transcript yet: the last turn is then the one before it, so it says nothing about now.
export function activity(agent, { turn = null, pending = null, now = Date.now() } = {}) {
  if (agent?.status !== 'working' || agent.question) return null;
  if (pending) return { label: 'Thinking…', detail: clock(now - pending.at) };
  if (!turn) return { label: agent.live || 'Working…', detail: count(agent.steps) };
  const running = turn.steps.findLast(s => s.ok === null);
  const quiet = now - Date.parse(turn.endedAt);
  return {
    label: running?.label || 'Thinking…',
    detail: line([
      clock(now - Date.parse(turn.at)),
      count(turn.steps.length),
      // The same animation over a stuck agent would mislead, so say when it goes quiet.
      turn.steps.length && quiet >= QUIET_MS ? `last step ${Math.floor(quiet / 60_000)}m ago` : '',
    ]),
  };
}
