// Finds agents by what was said in their conversations, their names, and the files they changed.
import path from 'node:path';
import { fold } from '../public/find.js';
import { splitImages } from '../public/attach.js';

export { fold };
const MAX_HITS = 3;
const MAX_RESULTS = 30;
const BEFORE = 45, AFTER = 115; // how much text to show around a match

// Words, all of which must match; "in quotes" is one phrase.
export const terms = q => [...fold(q).matchAll(/"([^"]*)"|([^\s"]+)/g)].map(m => (m[1] ?? m[2]).trim()).filter(Boolean);

function snippet(text, folded, found) {
  const at = folded.indexOf(found.reduce((a, b) => (b.length > a.length ? b : a)));
  let from = Math.max(0, at - BEFORE), to = Math.min(text.length, at + AFTER);
  if (from) { const sp = text.slice(from, at).search(/\s/); if (sp >= 0) from += sp + 1; } // start on a whole word
  return `${from ? '…' : ''}${text.slice(from, to).replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim()}${to < text.length ? '…' : ''}`;
}

// A conversation boiled down to what can be searched, with the folded copy kept next to it.
export function searchable(turns) {
  return turns.flatMap(t => [
    { who: 'you', at: t.at, text: splitImages(t.prompt).text },
    { who: 'claude', at: t.at, text: t.answer },
    ...(Array.isArray(t.files) ? t.files : Object.keys(t.files || {})).map(f => ({ who: 'file', at: t.at, text: path.basename(f) })),
  ]).filter(x => x.text).map(x => ({ ...x, folded: fold(x.text) }));
}

// docs: [{ id, title, place, turns }] or with `texts` from searchable() in place of turns.
export function searchDocs(docs, q) {
  const want = terms(q);
  if (!want.length) return { terms: [], results: [] };
  const results = [];
  for (const d of docs) {
    const title = fold(d.title || ''), place = fold(d.place || '');
    const missing = new Set(want.filter(t => !title.includes(t) && !place.includes(t)));
    const hits = [], files = new Set();
    for (const x of (d.texts ?? searchable(d.turns)).toReversed()) {
      const found = want.filter(t => x.folded.includes(t));
      if (!found.length) continue;
      for (const t of found) missing.delete(t);
      if (x.who === 'file') { if (files.has(x.text)) continue; files.add(x.text); }
      hits.push({ x, found });
    }
    if (missing.size) continue;
    const order = { you: 0, claude: 1, file: 2 };
    const when = h => Date.parse(h.x.at) || 0;
    hits.sort((a, b) => b.found.length - a.found.length || when(b) - when(a) || order[a.x.who] - order[b.x.who]);
    results.push({
      id: d.id,
      named: want.filter(t => title.includes(t)).length,
      latest: Math.max(0, ...hits.map(when)),
      hits: hits.slice(0, MAX_HITS).map(({ x, found }) => ({ who: x.who, at: x.at, text: snippet(x.text, x.folded, found) })),
      more: Math.max(0, hits.length - MAX_HITS),
    });
  }
  results.sort((a, b) => b.named - a.named || b.latest - a.latest);
  return { terms: want, results: results.slice(0, MAX_RESULTS).map(({ id, hits, more }) => ({ id, hits, more })) };
}
