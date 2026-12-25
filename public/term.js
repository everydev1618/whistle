// Turns a terminal screen with ANSI colors into rows of styled text. No DOM here, so it can be tested.
const BASIC = ['#5c6773', '#ff7b72', '#5bd18b', '#e8c268', '#7da7ff', '#d2a0ff', '#5fd3dc', '#c9d1d9',
  '#8b98a5', '#ff9d95', '#86e5ab', '#ffd98a', '#a5c3ff', '#e2c1ff', '#8ee8ee', '#ffffff'];

function indexed(n) {
  if (!(n >= 0 && n <= 255)) return null;
  if (n < 16) return BASIC[n];
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `rgb(${v},${v},${v})`; }
  const at = i => (i ? 55 + i * 40 : 0), c = n - 16;
  return `rgb(${at(Math.floor(c / 36))},${at(Math.floor(c / 6) % 6)},${at(c % 6)})`;
}

// Applies one "ESC [ … m" to the current style.
function sgr(st, params) {
  const p = params.split(/[;:]/).map(Number);
  for (let i = 0; i < p.length; i++) {
    const n = p[i];
    if (n === 0) st = {};
    else if (n === 1) st = { ...st, bold: true };
    else if (n === 2) st = { ...st, dim: true };
    else if (n === 3) st = { ...st, italic: true };
    else if (n === 4) st = { ...st, line: 'underline' };
    else if (n === 7) st = { ...st, reverse: true };
    else if (n === 9) st = { ...st, line: 'line-through' };
    else if (n === 22) st = { ...st, bold: false, dim: false };
    else if (n === 23) st = { ...st, italic: false };
    else if (n === 24 || n === 29) st = { ...st, line: null };
    else if (n === 27) st = { ...st, reverse: false };
    else if (n === 39) st = { ...st, fg: null };
    else if (n === 49) st = { ...st, bg: null };
    else if (n === 38 || n === 48) {
      let c = null;
      if (p[i + 1] === 5) { c = indexed(p[i + 2]); i += 2; }
      else if (p[i + 1] === 2) {
        const rgb = p.slice(i + 2, i + 5);
        if (rgb.length === 3 && rgb.every(v => v >= 0 && v <= 255)) c = `rgb(${rgb.join(',')})`;
        i += 4;
      }
      if (c) st = { ...st, [n === 38 ? 'fg' : 'bg']: c };
    }
    else if (n >= 30 && n <= 37) st = { ...st, fg: BASIC[n - 30] };
    else if (n >= 90 && n <= 97) st = { ...st, fg: BASIC[n - 82] };
    else if (n >= 40 && n <= 47) st = { ...st, bg: BASIC[n - 40] };
    else if (n >= 100 && n <= 107) st = { ...st, bg: BASIC[n - 92] };
  }
  return st;
}

function cssOf(st) {
  const fg = st.reverse ? st.bg || 'var(--t-bg)' : st.fg;
  const bg = st.reverse ? st.fg || 'var(--t-fg)' : st.bg;
  return [fg && `color:${fg}`, bg && `background:${bg}`, st.bold && 'font-weight:700', st.italic && 'font-style:italic',
    st.dim && 'opacity:.6', st.line && `text-decoration:${st.line}`].filter(Boolean).join(';');
}

// Colors, other CSI sequences, OSC (links, titles), then any other escape or control character.
// eslint-disable-next-line no-control-regex
const TOKEN = /\x1b\[([0-9;:]*)m|\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b.?|[\x00-\x08\x0b-\x1f\x7f]/g;

// [[{ text, css? }]]: a list of runs per row, without the blank rows at the end.
export function ansiRows(screen) {
  let st = {}, css = '';
  const rows = String(screen).split('\n').map(line => {
    const runs = [];
    const add = text => {
      if (!text) return;
      const last = runs.at(-1);
      if (last && (last.css || '') === css) last.text += text;
      else runs.push(css ? { text, css } : { text });
    };
    let at = 0;
    for (const m of line.matchAll(TOKEN)) {
      add(line.slice(at, m.index));
      at = m.index + m[0].length;
      if (m[1] !== undefined) { st = sgr(st, m[1]); css = cssOf(st); }
    }
    add(line.slice(at));
    while (runs.length && !/background/.test(runs.at(-1).css || '')) {
      const r = runs.at(-1);
      r.text = r.text.trimEnd();
      if (r.text) break;
      runs.pop();
    }
    return runs;
  });
  while (rows.length && !rows.at(-1).length) rows.pop();
  return rows;
}

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const RULE = /[─━═╌┄]{20}/; // a line drawn across the screen: cut it to fit rather than wrap it

export function rowsHtml(rows) {
  return rows.map(runs => {
    const html = runs.map(r => (r.css ? `<span style="${r.css}">${esc(r.text)}</span>` : esc(r.text))).join('') || ' ';
    return `<div${RULE.test(runs.map(r => r.text).join('')) ? ' class="rule"' : ''}>${html}</div>`;
  }).join('');
}
