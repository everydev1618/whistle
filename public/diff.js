// Turning git's output into what the review page shows. No DOM here, so it can be tested.
const n = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

// Rows of a patch with line numbers from the new file (a removed line gets the number it sat at).
export function patchRows(patch) {
  const rows = [];
  let line = 0, oldLeft = 0, newLeft = 0;
  for (const l of patch.split('\n')) {
    if (oldLeft <= 0 && newLeft <= 0) {
      const h = l.match(/^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/);
      if (!h) continue; // git's headers between files and hunks
      oldLeft = Number(h[1] ?? 1); line = Number(h[2]); newLeft = Number(h[3] ?? 1);
      rows.push({ kind: 'hunk', text: h[4], n: line });
      continue;
    }
    const text = l.slice(1);
    if (l[0] === '+') { rows.push({ kind: 'add', text, n: line++ }); newLeft--; }
    else if (l[0] === '-') { rows.push({ kind: 'del', text, n: line }); oldLeft--; }
    else if (l[0] === ' ') { rows.push({ kind: 'same', text, n: line++ }); oldLeft--; newLeft--; }
  }
  return rows;
}

const any = c => !!c?.repo && (c.files.length > 0 || c.commits.length > 0);

// The line on the card in a conversation, or null when there's nothing to review.
export function changesLine(c) {
  if (!any(c)) return null;
  const note = [];
  if (c.commits.length) note.push(`${n(c.commits.length, 'commit')} not pushed`);
  if (c.uncommitted) note.push(`${n(c.uncommitted, 'file')} not committed`);
  return {
    files: n(c.files.length + (c.more || 0), 'file'),
    added: c.files.reduce((s, f) => s + (f.added || 0), 0),
    removed: c.files.reduce((s, f) => s + (f.removed || 0), 0),
    note: note.join(' · '),
  };
}

// The button under a review: how it goes out depends on what the agent is doing.
export function pushButton(c, agent, push) {
  if (!any(c) || !c.remote || !agent) return null;
  if (agent.status === 'blocked') return { label: 'Answer its question first', how: null };
  if (agent.status === 'working') return { label: `Queue: ${push}`, how: 'queue' };
  return { label: push.charAt(0).toUpperCase() + push.slice(1), how: 'prompt' };
}
