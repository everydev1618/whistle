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

// Sends one screenshot and gives its path on the Mac. A phone's connection can stall
// without ever failing, so an upload that stops moving is cut off and tried again.
// XMLHttpRequest because fetch can't say whether an upload is still moving. The path is
// kept on the shot, so sending the message again skips what already went up.
export async function uploadShot(shot, { Xhr = globalThis.XMLHttpRequest, stallMs = 15_000, tries = 3, onRetry = () => {} } = {}) {
  for (let left = tries; !shot.path; ) {
    try { shot.path = await uploadOnce(shot.blob, Xhr, stallMs); } catch (e) {
      if (!e.lost) throw e;
      if (!--left) throw new Error("the screenshot didn't get through. Check your connection.", { cause: e });
      onRetry();
    }
  }
  return shot.path;
}

function uploadOnce(blob, Xhr, stallMs) {
  return new Promise((resolve, reject) => {
    const x = new Xhr();
    let timer;
    const done = (fn, v) => { clearTimeout(timer); fn(v); };
    const lost = why => done(reject, Object.assign(new Error(why), { lost: true }));
    const moving = () => { clearTimeout(timer); timer = setTimeout(() => { lost('stalled'); x.abort(); }, stallMs); };
    x.upload.onprogress = moving;
    x.onerror = () => lost('dropped');
    x.onload = () => {
      let data = {};
      try { data = JSON.parse(x.responseText); } catch { /* not ours, say a proxy's error page */ }
      if (x.status >= 200 && x.status < 300 && data.path) done(resolve, data.path);
      else done(reject, new Error(data.error?.message || `HTTP ${x.status}`));
    };
    x.open('POST', '/api/uploads');
    x.setRequestHeader('content-type', blob.type);
    moving();
    x.send(blob);
  });
}
