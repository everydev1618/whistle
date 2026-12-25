// Just enough markdown for Claude's answers. Each block is tappable on its own,
// so this returns blocks rather than one HTML string.
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const link = (u, t = u) => `<a href="${u}" target="_blank" rel="noopener">${t}</a>`;

// A bare URL, on already-escaped text: it stops at a space, a tag or an escaped < > ".
const BARE = /https?:\/\/(?:(?!&lt;|&gt;|&quot;)[^\s<])+/g;
const count = (s, c) => s.split(c).length - 1;
// Sentence punctuation after a URL isn't part of it; a closing ) is only when it closes one inside.
function autolink(s) {
  return s.replace(BARE, u => {
    let tail = '';
    while (/[.,;:!?'*_]$/.test(u) || (u.endsWith(')') && count(u, ')') > count(u, '('))) { tail = u.slice(-1) + tail; u = u.slice(0, -1); }
    return link(u) + tail;
  });
}

// Code spans and [text](url) links, for splitting text around them.
const SPANS = /(`[^`]+`|\[[^\]]+\]\([^)\s]+\))/;
// A word without the punctuation around it, on raw or escaped text.
const WORD = /^((?:[*_([\\'"<]|&quot;|&lt;)*)(.*?)((?:[*_)\]'".,;:!?>]|&quot;|&gt;)*)$/s;
// Just the word itself; something absurdly long (a data blob) isn't a file name, so don't pick at it.
const unwrap = w => (w.length > 1000 ? ['', w, ''] : w.match(WORD).slice(1));
const docButton = (file, html) => `<button type="button" class="doc" data-doc="${file}">${html}</button>`;

// Everything in an answer that could name a file, written the way inline() and mdBlocks() look it up.
export function mentions(text) {
  const out = new Set();
  for (const line of (text || '').split('\n')) {
    out.add(line.trim());
    line.split(SPANS).forEach((part, i) => {
      if (i % 2 === 0) for (const w of part.split(/\s+/)) out.add(unwrap(w)[1]);
      else out.add(part.startsWith('`') ? part.slice(1, -1) : part.match(/\(([^)\s]+)\)$/)[1]);
    });
  }
  out.delete('');
  return out;
}

// Code spans and [text](url) links are left alone; bare URLs are linked in the text between them.
// Code sits out the bold pass behind a placeholder, so `**kwargs` keeps its asterisks.
// `docs` is { what the text says: full path } for files that are on the Mac; those open in Whistle.
export function inline(s, docs = {}) {
  const code = [];
  const files = new Map(Object.entries(docs).map(([said, file]) => [esc(said), esc(file)]));
  const open = (said, html) => (files.has(said) ? docButton(files.get(said), html) : null);
  // Only the text between file names can hold bare URLs.
  const text = part => {
    if (!files.size) return autolink(part);
    let out = '', run = '';
    for (const w of part.split(/(\s+)/)) {
      const [lead, said, tail] = unwrap(w);
      if (files.has(said)) { out += autolink(run) + lead + open(said, said) + tail; run = ''; } else run += w;
    }
    return out + autolink(run);
  };
  return esc(s).split(SPANS).map((part, i) => {
    if (i % 2 === 0) return text(part);
    if (part.startsWith('`')) return `\u0000${code.push(part.slice(1, -1)) - 1}\u0000`;
    const [, t, u] = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    return /^https?:\/\//.test(u) ? link(u, t) : open(u, t) ?? t;
  }).join('').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    // eslint-disable-next-line no-control-regex
    .replace(/\u0000(\d+)\u0000/g, (_, i) => open(code[i], `<code>${code[i]}</code>`) ?? `<code>${code[i]}</code>`);
}

const quoteRe = /^\s*> ?/;
const fenceRe = /^\s*```/;
const listRe = /^(\s*)(?:[-*]|(\d+)[.)])\s+(.*)/;

// Items indented past the first one nest under the item before them. A numbered list
// starts where Claude started it, since a paragraph between items splits it in two.
function listHtml(items, docs) {
  let html = '';
  for (let i = 0; i < items.length;) {
    const { n, text } = items[i];
    const start = i === 0 && n !== undefined && Number(n) !== 1 ? ` value="${Number(n)}"` : '';
    const sub = [];
    for (i++; i < items.length && items[i].indent > items[0].indent; i++) sub.push(items[i]);
    const tag = sub[0]?.n !== undefined ? 'ol' : 'ul';
    html += `<li${start}>${inline(text, docs)}${sub.length ? `<${tag}>${listHtml(sub, docs)}</${tag}>` : ''}</li>`;
  }
  return html;
}

// A table row's cells, split on pipes that aren't escaped as \|.
const cells = row => row.trim().replace(/^\|/, '').replace(/(?<!\\)\|$/, '')
  .split(/(?<!\\)\|/).map(c => c.trim().replace(/\\\|/g, '|'));
const isSep = line => line.includes('|') && cells(line).every(c => /^:?-+:?$/.test(c));
const isTable = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && isSep(lines[i + 1]);

const plain = s => s.replace(/\*\*|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');

// The text to paste elsewhere: no markdown marks, but links keep their address and code is left as written.
const copyable = s => s.split(SPANS).map((part, i) => {
  if (i % 2 === 0) return part.replace(/\*\*/g, '');
  if (part.startsWith('`')) return part.slice(1, -1);
  const [, t, u] = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
  const label = plain(t);
  return /^https?:\/\//.test(u) && label !== u ? `${label} (${u})` : label;
}).join('');
const copyItem = (x, first) => `${' '.repeat(Math.max(0, x.indent - first.indent))}${x.n !== undefined ? `${x.n}.` : '•'} ${copyable(x.text)}`;

// Each block has its tag and html, its plain `text` for quoting back to Claude, and `copy` for pasting elsewhere.
export function mdBlocks(text, docs = {}) {
  const out = [];
  const lines = (text || '').split('\n');
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (fenceRe.test(line)) {
      const body = [];
      const indent = new RegExp(`^\\s{0,${line.search(/\S/)}}`); // a fence inside a list item is indented with it
      for (i++; i < lines.length && !fenceRe.test(lines[i]); i++) body.push(lines[i].replace(indent, ''));
      i++;
      out.push({ tag: 'pre', html: body.map(l => (Object.hasOwn(docs, l.trim()) ? l.replace(l.trim(), () => '\u0000').split('\u0000').map(esc).join(docButton(esc(docs[l.trim()]), esc(l.trim()))) : esc(l))).join('\n'), text: body.join('\n'), copy: body.join('\n') });
      continue;
    }
    // A quoted email draft has its own paragraphs and bullets, so the inside is
    // parsed as markdown again rather than space-joined into one line.
    if (quoteRe.test(line)) {
      const body = [];
      for (; i < lines.length && quoteRe.test(lines[i]); i++) body.push(lines[i].replace(quoteRe, ''));
      const inner = mdBlocks(body.join('\n'), docs);
      out.push({ tag: 'blockquote', html: inner.map(b => `<${b.tag}>${b.html}</${b.tag}>`).join(''), text: inner.map(b => b.text).join('\n\n'), copy: inner.map(b => b.copy).join('\n\n') });
      continue;
    }
    if (isTable(lines, i)) {
      const head = cells(line);
      const rows = [];
      for (i += 2; i < lines.length && lines[i].trim() && lines[i].includes('|'); i++) rows.push(cells(lines[i]));
      const fit = r => head.map((_, k) => r[k] ?? '');
      const tr = (r, t) => `<tr>${fit(r).map(c => `<${t}>${inline(c, docs)}</${t}>`).join('')}</tr>`;
      out.push({
        tag: 'table',
        html: `<thead>${tr(head, 'th')}</thead>` + (rows.length ? `<tbody>${rows.map(r => tr(r, 'td')).join('')}</tbody>` : ''),
        text: [head, ...rows].map(r => fit(r).map(plain).join(' | ')).join('\n'),
        copy: [head, ...rows].map(r => fit(r).map(copyable).join(' | ')).join('\n'),
      });
      continue;
    }
    const h = line.match(/^#{1,6}\s+(.*)/);
    if (h) { out.push({ tag: 'h3', html: inline(h[1], docs), text: plain(h[1]), copy: copyable(h[1]) }); i++; continue; }
    if (listRe.test(line)) {
      const items = [];
      for (; i < lines.length && listRe.test(lines[i]); i++) {
        const [, pad, n, text] = lines[i].match(listRe);
        items.push({ indent: pad.length, n, text });
      }
      out.push({ tag: items[0].n !== undefined ? 'ol' : 'ul', html: listHtml(items, docs), text: items.map(x => plain(x.text)).join('\n'), copy: items.map(x => copyItem(x, items[0])).join('\n') });
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !fenceRe.test(lines[i]) && !listRe.test(lines[i]) && !quoteRe.test(lines[i]) && !/^#{1,6}\s/.test(lines[i]) && !isTable(lines, i); i++) para.push(lines[i].trim());
    out.push({ tag: 'p', html: inline(para.join(' '), docs), text: plain(para.join(' ')), copy: copyable(para.join(' ')) });
  }
  return out;
}
