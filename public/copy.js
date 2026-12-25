// Copying parts of a conversation to paste into email, Slack or a text message.
// Both formats go on the clipboard: apps that take formatting use the HTML, the rest the text.
export function clip(blocks) {
  blocks = blocks.map(b => ({ ...b, html: b.html?.replace(/<button[^>]*>|<\/button>/g, '') })); // files open in Whistle only
  const text = blocks.map(b => b.copy).join('\n\n');
  // On its own, a quote or code block is usually a drafted message: paste the words, not the box.
  if (blocks.length === 1 && blocks[0].tag === 'pre') return { text, html: null };
  if (blocks.length === 1 && blocks[0].tag === 'blockquote') return { text, html: blocks[0].html };
  return { text, html: blocks.map(b => `<${b.tag}>${b.html}</${b.tag}>`).join('') };
}

export async function copyClip({ text, html }, { clipboard = globalThis.navigator?.clipboard, Item = globalThis.ClipboardItem } = {}) {
  if (!clipboard) throw new Error('copying needs HTTPS');
  if (html && Item && clipboard.write) {
    const blob = (s, type) => new Blob([s], { type });
    try {
      return await clipboard.write([new Item({ 'text/plain': blob(text, 'text/plain'), 'text/html': blob(html, 'text/html') })]);
    } catch { /* plain text still beats nothing */ }
  }
  return clipboard.writeText(text);
}
