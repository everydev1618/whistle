// Matching text the forgiving way. Shared with the server, so what it finds is what gets marked. No DOM.

// Lowercase, no accents, straight quotes. Every character stays one character, so positions
// in the folded text are positions in the original.
const QUOTES = { '‘': "'", '’': "'", '“': '"', '”': '"' };
export const fold = s => String(s).replace(/[A-Z]+/g, m => m.toLowerCase())
  .replace(/[\u0080-\uffff]/g, c => QUOTES[c] ?? c.normalize('NFD')[0].toLowerCase()[0]);

const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

// The text as HTML with every match in <mark>. `terms` are already folded.
export function marked(text, terms) {
  const f = fold(text), on = new Uint8Array(text.length);
  for (const t of terms) for (let i = f.indexOf(t); t && i >= 0; i = f.indexOf(t, i + 1)) on.fill(1, i, i + t.length);
  let out = '';
  for (let i = 0; i < text.length;) {
    let j = i;
    while (j < text.length && on[j] === on[i]) j++;
    out += on[i] ? `<mark>${esc(text.slice(i, j))}</mark>` : esc(text.slice(i, j));
    i = j;
  }
  return out;
}
