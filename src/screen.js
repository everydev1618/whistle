// Claude only writes an AskUserQuestion to its transcript after it is answered,
// so while it waits we read the question off the terminal screen.
//
//  ☐ Color
//
// Which color?
//
// ❯ 1. Red
//      Warm
//   2. Green
//      Natural
//   4. Type something.
// ─────
//   5. Chat about this
//
// Enter to select · ↑/↓ to navigate · Esc to cancel

// With several questions there is a tab bar, and after the last one a review screen
// with no footer at all:
//
// ←  ☒ Color  ☒ Fruit  ✔ Submit  →
//
// Review your answers
//
//  ● Which color?
//    → Red
//
// ❯ 1. Submit answers
//   2. Cancel

// Some menus (like Claude's "trust this folder?" at startup) have no numbers,
// just a ❯ cursor, and are answered by moving it with arrows and pressing Enter.
//
//  Accessing workspace:
//  /Users/me/Code/new-project
//  …
//  ❯ No, exit
//    Yes, I trust this folder
//
//  Enter to confirm · Esc to cancel

const FOOTER = /Enter to (?:select|confirm)/;
const OPTION = /^\s*(?:❯\s*)?(\d+)\.\s+(.+?)\s*$/;
const HEADER = /^\s*(?:←\s*)?[☐☒✔]\s+(.+?)\s*(?:☐|✔|→|$)/;
const BUILTIN = /^(Type something\.?|Chat about this)$/;
const TAB = /([☐☒✔])\s+(.+?)(?=\s+[☐☒✔→]|\s*$)/g;
const REVIEW = /^\s*Review your answers\s*$/;

// The question being asked: the first one not answered yet, if the line is a tab bar.
function headerOf(line) {
  const tabs = [...line.matchAll(TAB)].map(m => ({ mark: m[1], name: m[2].trim() }));
  if (tabs.length < 2) return line.match(HEADER)[1].trim();
  return (tabs.find(t => t.mark === '☐') ?? tabs[0]).name;
}

// Any Claude Code menu (questions, the trust prompt, setup screens like
// /auto-mode-setup) ends the screen with a key-hint footer. The normal prompt ends
// with its mode line instead ("⏵⏵ auto mode on … esc to interrupt", lowercase).
// herdr doesn't always flag a menu as blocked, and text typed while one is open
// is lost, so Whistle looks for the footer itself.
const MENU_FOOTER = /Esc to (?:cancel|go back|exit)|Enter to (?:select|confirm)|↑\/↓ to navigate/;

export function menuOnScreen(text) {
  const last = (text || '').split('\n').findLast(l => l.trim());
  return !!last && MENU_FOOTER.test(last);
}

export function parseQuestionScreen(text) {
  const lines = (text || '').split('\n');
  const footer = lines.findLastIndex(l => FOOTER.test(l));
  const review = lines.findLastIndex(l => REVIEW.test(l));
  if (review > footer) return reviewScreen(lines.slice(review + 1));
  if (footer < 0) return null;
  const headerAt = lines.slice(0, footer).findLastIndex(l => HEADER.test(l));
  if (headerAt < 0) return arrowMenu(lines, footer);

  const header = headerOf(lines[headerAt]);
  const question = [];
  const options = [];
  let i = headerAt + 1;
  for (; i < footer && !OPTION.test(lines[i]); i++) if (lines[i].trim()) question.push(lines[i].trim());
  for (; i < footer; i++) {
    const m = lines[i].match(OPTION);
    if (m) { options.push({ n: Number(m[1]), label: m[2], description: '', keys: [m[1]] }); continue; }
    const line = lines[i].trim();
    if (!line || /^─+$/.test(line) || !options.length) continue;
    const last = options.at(-1);
    last.description = last.description ? `${last.description} ${line}` : line;
  }
  const real = options.filter(o => !BUILTIN.test(o.label));
  if (!real.length) return null;
  return { header, question: question.join(' '), options: real };
}

function reviewScreen(lines) {
  const asked = [];
  const options = [];
  for (const raw of lines) {
    const line = raw.trim();
    const opt = raw.match(OPTION);
    if (opt) options.push({ n: Number(opt[1]), label: opt[2], description: '', keys: [opt[1]] });
    else if (line.startsWith('●')) asked.push(line.slice(1).trim());
    else if (line.startsWith('→') && asked.length) asked[asked.length - 1] += ` ${line}`;
  }
  if (!options.length) return null;
  return { header: 'Submit your answers?', question: asked.join(' · '), options };
}

function arrowMenu(lines, footer) {
  let end = footer - 1;
  while (end >= 0 && !lines[end].trim()) end--;
  let start = end;
  while (start > 0 && lines[start - 1].trim() && !/^\s*─+\s*$/.test(lines[start - 1])) start--;
  const block = lines.slice(start, end + 1);
  const cursor = block.findIndex(l => /^\s*❯\s/.test(l));
  if (cursor < 0 || block.length < 2) return null;
  const labels = block.map(l => l.replace(/^\s*❯?\s*/, '').trim());
  const options = labels.map((label, i) => {
    const moves = Array(Math.abs(i - cursor)).fill(i > cursor ? 'down' : 'up');
    return { n: i + 1, label, description: '', keys: [...moves, 'enter'] };
  });

  // What's asked: everything between the last rule above and the options.
  let top = start - 1;
  while (top >= 0 && !/^\s*─+\s*$/.test(lines[top])) top--;
  const text = lines.slice(top + 1, start).map(l => l.trim()).filter(Boolean).filter(l => l !== 'Security guide');

  if (labels.some(l => /trust this folder/i.test(l))) {
    let folder = text.find(l => /^[/~]/.test(l));
    if (folder?.length > 40) folder = `…/${folder.split('/').slice(-2).join('/')}`;
    return { header: 'Trust this folder?', question: [folder, 'Claude Code will be able to read, edit, and execute files here.'].filter(Boolean).join(' · '), arrows: true, options };
  }
  return { header: (text[0] || 'Choose').replace(/:$/, ''), question: text.slice(1).join(' '), arrows: true, options };
}

// Any other menu (toggles, setup screens): what it shows, from the rule above it to
// the footer, and a button for each key the footer names, plus Enter, which every
// menu takes. Lets the phone drive a menu it can't turn into option buttons.
const NAV_KEYS = [
  [/↑|↓/, [['↑', 'up'], ['↓', 'down']]],
  [/←|→/, [['←', 'left'], ['→', 'right']]],
  [/\bSpace\b/, [['Space', 'space']]],
  [/\bTab\b/, [['Tab', 'tab']]],
];
const MAX_MENU_LINES = 20;

export function menuScreen(text) {
  const lines = (text || '').split('\n').map(l => l.trimEnd());
  const footer = lines.findLastIndex(l => l.trim());
  if (footer < 0 || !MENU_FOOTER.test(lines[footer])) return null;
  let top = footer - 1;
  while (top >= 0 && !/^\s*─+\s*$/.test(lines[top])) top--;
  const body = lines.slice(top + 1, footer);
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body.at(-1).trim()) body.pop();
  if (!body.length) return null;
  const indent = Math.min(...body.filter(l => l.trim()).map(l => l.match(/^ */)[0].length));
  const [header, ...rest] = body.map(l => l.slice(indent));
  while (rest.length && !rest[0].trim()) rest.shift();
  const keys = NAV_KEYS.filter(([re]) => re.test(lines[footer])).flatMap(([, ks]) => ks);
  const options = [...keys, ['Enter', 'enter']].map(([label, key], i) => ({ n: i + 1, label, description: '', keys: [key] }));
  return { header: header.trim(), question: '', screen: rest.slice(-MAX_MENU_LINES), options, arrows: true };
}
