// Words for an agent's own copy of a project (a git worktree). No DOM here, so it can be tested.
const n = (count, one) => `${count} ${one}${count === 1 ? '' : 's'}`;

// What's in a copy that isn't in the project's branch, or ''.
export const holds = c => [c.commits && n(c.commits, 'commit'), c.files && n(c.files, 'uncommitted file')].filter(Boolean).join(' and ');

const here = count => (count ? `${n(count, 'other agent')} ${count === 1 ? 'works' : 'work'} here. ` : '');

// Choices for where a new agent works. list: the space's copies; agents: the ones in the space.
export function whereOptions(list, agents) {
  if (!list?.repo) return null;
  const on = list.branch || 'the current commit';
  return [
    { value: 'shared', label: `Shared folder${list.branch ? `, on ${on}` : ''}`, note: here(agents.filter(a => !a.copy).length).trim() },
    { value: 'new', label: 'Its own copy, on a new branch', note: `Starts from the last commit on ${on}.${list.files ? ` ${n(list.files, 'file')} with uncommitted edits won't be in it.` : ''} .env files come along; dependencies need installing.` },
    ...list.copies.map(c => ({
      value: `copy:${c.name}`,
      label: `Existing copy: ${c.name}`,
      note: here(agents.filter(a => a.copy === c.name).length) + (holds(c) ? `${holds(c)} not in ${on} yet.` : `Everything in it is in ${on}.`),
    })),
  ];
}

// Whether closing an agent takes its copy along, and how to say so.
export function closeCopy(c) {
  const into = c.into || 'the project';
  if (c.others) return { remove: false, text: `Its copy, ${c.name}, stays: ${n(c.others, 'other agent')} ${c.others === 1 ? 'works' : 'work'} in it.` };
  if (holds(c)) return { remove: false, text: `${holds(c)} not in ${into} yet, so its copy, ${c.name}, stays. Start a new agent there to carry on.` };
  return { remove: true, text: `Everything it did is in ${into}, so its copy and branch, ${c.name}, go too, along with anything git ignores there.` };
}

export const bringPrompt = c => `Bring this branch into ${c.into}:
1. Commit anything that isn't committed.
2. Merge ${c.into} into this branch, sort out any conflicts, and run the tests.
3. Then merge this branch (${c.branch}) into ${c.into} in ${c.folder}, where ${c.into} is checked out.
Other agents may have uncommitted edits in that folder. Leave them alone, and if they're in the way, stop and tell me. Don't push.`;
