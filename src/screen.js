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
const BUILTIN = /^(Type something(?:\.| else)?|Chat about this|Tell Claude what to change)$/; // these need typing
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
// Since 2.1.358 the footer is lowercase too, so only the words tell it apart.
const MENU_FOOTER = /\besc to (?:cancel|go back|exit|clear)\b|\benter to (?:select|confirm|save)\b|↑\/↓ to navigate/i;
const OLD_FOOTER = /Esc to |Enter to /;
const RULE = /^\s*[─▔]{3,}\s*$/;
const DASHES = /^\s*╌{3,}\s*$/;

// The last line with words on it. A session with a name has a border under the footer: "──── fix-login ─".
const lastLine = lines => lines.findLastIndex(l => l.trim() && !/^\s*─{3,}/.test(l));

export function menuOnScreen(text) {
  const lines = (text || '').split('\n');
  return MENU_FOOTER.test(lines[lastLine(lines)] ?? '');
}

export function parseQuestionScreen(text) {
  const lines = (text || '').split('\n');
  const last = lastLine(lines);
  const menu = last >= 0 && MENU_FOOTER.test(lines[last]);
  if (menu && !OLD_FOOTER.test(lines[last])) return dialog(lines, last) ?? (/enter to (?:select|confirm)/.test(lines[last]) ? arrowMenu(lines, last) : null);
  return oldQuestion(lines) ?? (menu ? dialog(lines, last) : null);
}

// Permission prompts, plans, and every question since 2.1.358: numbered options right above
// the footer, each answered with its number key.
//
//  ─────
//   Ask · Color            or, with several:  Ask  Color ✔   Fruit   Submit
//
//   Which color?
//   ❯ 1. Red
//        Warm
//     2. Type something else
//
//   ↑/↓ to navigate · enter to select · esc to cancel
//
// Permissions and plans show what they're about between dashed lines (╌).
function dialog(lines, footer) {
  let end = footer; // the footer can wrap, so go up to the blank line over it
  while (end >= 0 && lines[end].trim()) end--;
  while (end >= 0 && !lines[end].trim()) end--;
  let start = end + 1;
  for (let i = end; i >= 0 && lines[i].trim() && !RULE.test(lines[i]) && !DASHES.test(lines[i]); i--) if (OPTION.test(lines[i])) start = i;
  if (start > end) return null;

  const numberAt = lines[start].search(/\d/);
  const rows = []; // everything the cursor stops at
  for (const line of lines.slice(start, end + 1)) {
    const m = line.match(OPTION), send = line.match(/^\s*(?:❯\s*)?(Submit|Next)\s*$/);
    const cursor = /^\s*❯/.test(line);
    if (m) {
      const box = m[2].match(/^\[(.)\]\s+(.*)$/);
      rows.push({ n: Number(m[1]), label: box ? box[2] : m[2], description: '', keys: [m[1]], ...(box ? { on: box[1] !== ' ' } : {}), cursor });
    } else if (send && 'on' in rows[0]) rows.push({ n: rows.length + 1, label: send[1], description: '', cursor });
    else if (line.search(/\S/) <= numberAt) return null; // something numbers can't reach, so not just options
    else rows.at(-1).description = `${rows.at(-1).description} ${line.trim()}`.trim();
  }
  const multi = 'on' in rows[0];
  if (multi) {
    const at = rows.findIndex(r => r.cursor), other = rows.length - 2; // the row for typing sits above Submit
    if (at < 0 || rows.at(-1).keys) return null;
    const go = (i, key) => [...Array(Math.abs(i - at)).fill(i > at ? 'down' : 'up'), key];
    // Numbers tick a box without moving, but on Submit they do nothing and on the typing row they're typed.
    rows.forEach((r, i) => { if (!r.keys) r.keys = go(i, 'enter'); else if (at >= other) r.keys = go(i, 'space'); });
    rows.splice(other, 1);
  }
  const options = rows.filter(r => !BUILTIN.test(r.label)).map(({ cursor: _, ...r }) => r);
  if (!options.length) return null;

  const up = from => lines.slice(0, from).findLastIndex(l => RULE.test(l));
  let top = up(start);
  // A plan has a rule of its own between its text and the question.
  if (top > 0 && DASHES.test(lines.slice(0, top).findLast(l => l.trim()) ?? '') && up(top) >= 0) top = up(top);
  const body = lines.slice(top + 1, start).filter(l => !RULE.test(l));
  const words = ls => ls.map(l => l.trim()).filter(Boolean);
  const text = words(body);

  const ask = text[0]?.match(/^Ask(?: · |\s{2,})(.+)$/);
  if (ask) {
    const tabs = ask[1].split(/\s{2,}/);
    const now = tabs.length > 1 ? tabs.find(t => !/✔$/.test(t)) : tabs[0];
    const said = text.slice(1).map(l => l.replace(/^│\s*/, ''));
    if (now === 'Submit' && tabs.length > 1) return { header: 'Submit your answers?', question: said.map(l => l.replace(/\s{2,}/g, ' ')).join(' · '), options };
    return { header: (now ?? tabs[0]).replace(/\s*✔$/, ''), question: said.join(' '), ...(multi ? { multi } : {}), options };
  }

  for (const o of options) {
    // These have no descriptions: a second line is a long label wrapping.
    const [label, ...more] = `${o.label} ${o.description}`.trim().replace(/\s*\(shift\+tab\)$/, '').split(' · ');
    o.label = label;
    o.description = more.join(' · ');
  }
  const first = body.findIndex(l => DASHES.test(l)), final = body.findLastIndex(l => DASHES.test(l));
  let head = text.slice(0, 1), asked = text.slice(1).join(' '), detail = [];
  if (final > first) {
    head = words(body.slice(0, first));
    asked = words(body.slice(final + 1)).join(' ');
    detail = body.slice(first + 1, final).filter(l => !DASHES.test(l)).map(l => l.replace(/^\s*│ ?/, '').trimEnd());
    const indent = Math.min(...detail.filter(Boolean).map(l => l.search(/\S/)));
    detail = detail.map(l => l.slice(indent)).slice(0, MAX_DETAIL);
  }
  const about = head.slice(1).filter(l => !l.endsWith(':') && !asked.includes(l));
  if (!asked) { asked = head[0] || 'Choose'; head = ['Claude is asking']; }
  return { header: head[0] || 'Claude is asking', question: [...about, asked].join(' · '), ...(detail.length ? { detail } : {}), ...(multi ? { multi } : {}), options };
}

function oldQuestion(lines) {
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
  while (start > 0 && lines[start - 1].trim() && !RULE.test(lines[start - 1])) start--;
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
  while (top >= 0 && !RULE.test(lines[top])) top--;
  const text = lines.slice(top + 1, start).map(l => l.trim()).filter(Boolean).filter(l => l !== 'Security guide');

  if (labels.some(l => /trust this (?:folder|repository)/i.test(l))) {
    let folder = text.find(l => /^[/~]/.test(l));
    if (folder?.length > 40) folder = `…/${folder.split('/').slice(-2).join('/')}`;
    const risk = text.find(l => /can run code/.test(l))?.replace(/\s*Learn more:.*$/, '');
    return { header: text.find(l => /^Trust this .*\?$/.test(l)) || 'Trust this folder?', question: [folder, risk || 'Claude Code will be able to read, edit, and execute files here.'].filter(Boolean).join(' · '), arrows: true, options };
  }
  return { header: (text[0] || 'Choose').replace(/:$/, ''), question: text.slice(1).join(' '), arrows: true, options };
}

// Any other menu (toggles, setup screens): what it shows, from the rule above it to
// the footer, and a button for each key the footer names, plus Enter, which every
// menu takes. Lets the phone drive a menu it can't turn into option buttons.
const NAV_KEYS = [
  [/↑|↓/, [['↑', 'up'], ['↓', 'down']]],
  [/←|→/, [['←', 'left'], ['→', 'right']]],
  [/\bspace\b/i, [['Space', 'space']]],
  [/(?<!\+)\btab\b/i, [['Tab', 'tab']]],
];
const MAX_MENU_LINES = 20;
const MAX_DETAIL = 60;

export function menuScreen(text) {
  const lines = (text || '').split('\n').map(l => l.trimEnd());
  const footer = lastLine(lines);
  if (footer < 0 || !MENU_FOOTER.test(lines[footer])) return null;
  let top = footer - 1;
  while (top >= 0 && !RULE.test(lines[top])) top--;
  const body = lines.slice(top + 1, footer);
  while (body.length && !body[0].trim()) body.shift();
  while (body.length && !body.at(-1).trim()) body.pop();
  if (!body.length) return null;
  const indent = Math.min(...body.filter(l => l.trim()).map(l => l.match(/^ */)[0].length));
  const [header, ...rest] = body.map(l => l.slice(indent));
  while (rest.length && !rest[0].trim()) rest.shift();
  const hints = [lines[footer], ...body.filter(l => l.includes('←/→ to '))].join(' ');
  const keys = NAV_KEYS.filter(([re]) => re.test(hints)).flatMap(([, ks]) => ks);
  const options = [...keys, ['Enter', 'enter']].map(([label, key], i) => ({ n: i + 1, label, description: '', keys: [key] }));
  return { header: header.trim(), question: '', screen: rest.slice(-MAX_MENU_LINES), options, arrows: true };
}
