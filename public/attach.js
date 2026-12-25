const lookAt = n => (n > 1 ? 'Look at these screenshots.' : 'Look at this screenshot.');

// Screenshots go up first, then the prompt names their paths on the Mac so the agent reads them.
export function withImages(text, paths) {
  if (!paths.length) return text;
  const lead = text.trim() || lookAt(paths.length);
  return `${lead}\n\n${paths.map(p => `[Image: ${p}]`).join('\n')}`;
}

// The other way round, for showing a message: what you typed, and the names of its
// screenshots. The paths are for the agent. Only files Whistle saved itself count.
const LAST_IMAGE = /(?:^|\n)\[Image: [^\]\n]*\/(screenshot-\d{8}-\d{6}-[0-9a-f]{6}\.(?:png|jpg|gif|webp))\]\s*$/;
export function splitImages(message) {
  let text = message ?? '';
  const images = [];
  for (let m; (m = text.match(LAST_IMAGE)); text = text.slice(0, m.index)) images.unshift(m[1]);
  if (images.length) text = text.trim();
  return { text: images.length && text === lookAt(images.length) ? '' : text, images };
}

// For places with room for one line, like the queue.
export function oneLine(message) {
  const { text, images: { length: n } } = splitImages(message);
  return [text, n && `${n} screenshot${n > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
}
