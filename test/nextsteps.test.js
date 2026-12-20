import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextSteps, buildPrompt, cleanSuggestions } from '../src/nextsteps.js';

const ctx = {
  project: 'site',
  turn: { prompt: 'fix the slider', steps: [{ label: 'Edited slider.ts' }, { label: 'Ran npm test' }], answer: 'Fixed it. Tests pass.', files: { '/r/slider.ts': { added: 3, removed: 1 } } },
  existing: [{ label: 'Push it', text: 'push it' }],
  vocab: { examples: ['yes', 'send it', 'ship it'] },
};
const tick = () => new Promise(r => setImmediate(r));

test('the prompt carries the turn, the buttons already shown and the user\'s voice', () => {
  const p = buildPrompt(ctx);
  for (const s of ['fix the slider', 'Edited slider.ts', 'Fixed it. Tests pass.', 'slider.ts (+3 -1)', 'push it', 'send it', 'site']) assert.ok(p.includes(s), s);
});

test('long answers are kept to their tail', () => {
  const p = buildPrompt({ ...ctx, turn: { ...ctx.turn, answer: 'x'.repeat(10000) + 'THE END' } });
  assert.ok(p.includes('THE END'));
  assert.ok(p.length < 6000);
});

test('model output is cleaned: valid strings only, short labels, at most 3', () => {
  assert.deepEqual(cleanSuggestions({ suggestions: [
    { label: 'Add tests', text: 'add tests for it' },
    { label: '', text: 'x' },
    { label: 'L', text: 7 },
    { label: 'A very long label that keeps going on', text: 'b' },
    { label: 'C', text: 'c' },
    { label: 'D', text: 'd' },
  ] }), [
    { label: 'Add tests', text: 'add tests for it' },
    { label: 'A very long label that ke…', text: 'b' },
    { label: 'C', text: 'c' },
  ]);
  assert.deepEqual(cleanSuggestions(null), []);
  assert.deepEqual(cleanSuggestions({ suggestions: 'no' }), []);
});

test('asks once per turn, caches the answer and reports when it lands', async () => {
  const calls = [];
  const run = async prompt => { calls.push(prompt); return { suggestions: [{ label: 'Add tests', text: 'add tests' }] }; };
  const ns = new NextSteps({ run });
  const ready = [];
  assert.equal(ns.get('k1', ctx, () => ready.push('k1')), null);
  assert.equal(ns.get('k1', ctx, () => ready.push('again')), null);
  await tick();
  assert.deepEqual(ready, ['k1']);
  assert.deepEqual(ns.get('k1', ctx, () => ready.push('x')), [{ label: 'Add tests', text: 'add tests' }]);
  assert.equal(calls.length, 1);
});

test('a failed run shows no buttons and is not retried until the backoff passes', async () => {
  let n = 0, t = 0;
  const ns = new NextSteps({ run: async () => { n++; throw new Error('boom'); }, log: () => {}, now: () => t });
  ns.get('k', ctx, () => {});
  await tick();
  assert.deepEqual(ns.get('k', ctx, () => {}), []);
  t = 29_000;
  assert.deepEqual(ns.get('k', ctx, () => {}), []);
  assert.equal(n, 1);
});

test('after a failure, turns are asked again once the backoff passes, and fill in when it works', async () => {
  let t = 0, fail = true;
  const run = async () => { if (fail) throw new Error('login expired'); return { suggestions: [{ label: 'Push it', text: 'push it' }] }; };
  const ns = new NextSteps({ run, log: () => {}, now: () => t });
  ns.get('k', ctx, () => {});
  await tick();
  fail = false;
  t = 31_000;
  const ready = [];
  assert.equal(ns.get('k', ctx, () => ready.push('k')), null, 'asks again');
  await tick();
  assert.deepEqual(ready, ['k']);
  assert.deepEqual(ns.get('k', ctx, () => {}), [{ label: 'Push it', text: 'push it' }]);
});

test('while failing, new turns wait out the backoff instead of each running claude', async () => {
  let n = 0, t = 0;
  const ns = new NextSteps({ run: async () => { n++; throw new Error('down'); }, log: () => {}, now: () => t });
  ns.get('a', ctx, () => {});
  await tick();
  assert.deepEqual(ns.get('b', ctx, () => {}), [], 'paused: no buttons, no run');
  assert.equal(n, 1);
  t = 31_000;
  ns.get('b', ctx, () => {});
  await tick();
  assert.equal(n, 2);
  t = 31_000 + 59_000;
  assert.deepEqual(ns.get('b', ctx, () => {}), [], 'the backoff doubled');
  assert.equal(n, 2);
});

test('the same failure is logged once, and recovery is logged', async () => {
  let t = 0, fail = true;
  const logs = [];
  const run = async () => { if (fail) throw new Error('login expired'); return { suggestions: [] }; };
  const ns = new NextSteps({ run, log: m => logs.push(m), now: () => t });
  for (const k of ['a', 'b', 'c']) { t += 700_000; ns.get(k, ctx, () => {}); await tick(); }
  assert.deepEqual(logs, ['next steps failed: login expired']);
  fail = false;
  t += 700_000;
  ns.get('d', ctx, () => {});
  await tick();
  assert.deepEqual(logs, ['next steps failed: login expired', 'next steps working again']);
});

test('runs at most `concurrency` at once', async () => {
  let active = 0, peak = 0;
  const run = async () => { active++; peak = Math.max(peak, active); await tick(); await tick(); active--; return { suggestions: [] }; };
  const ns = new NextSteps({ run, concurrency: 2 });
  const done = [];
  for (const k of ['a', 'b', 'c', 'd', 'e']) ns.get(k, ctx, () => done.push(k));
  for (let i = 0; i < 20 && done.length < 5; i++) await tick();
  assert.equal(done.length, 5);
  assert.equal(peak, 2);
});

test('with a file, answers survive a restart and are not asked again', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-ns-')), 'state', 'nextsteps.json');
  let calls = 0;
  const run = async () => { calls++; return { suggestions: [{ label: 'Add tests', text: 'add tests' }] }; };
  const a = new NextSteps({ run, file });
  a.get('k1', ctx, () => {});
  await tick();
  const b = new NextSteps({ run, file });
  assert.deepEqual(b.get('k1', ctx, () => { throw new Error('should not ask again'); }), [{ label: 'Add tests', text: 'add tests' }]);
  assert.equal(calls, 1);
});

test('failures are not saved, so a restart retries them; a corrupt file is ignored', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'whistle-ns-')), 'nextsteps.json');
  const a = new NextSteps({ run: async () => { throw new Error('down'); }, file, log: () => {} });
  a.get('k', ctx, () => {});
  await tick();
  const b = new NextSteps({ run: async () => ({ suggestions: [] }), file });
  assert.equal(b.get('k', ctx, () => {}), null, 'asks again');
  fs.writeFileSync(file, '{oops');
  assert.equal(new NextSteps({ file }).get('z', ctx, () => {}) === null, true);
});

test('turns already queued when a failure lands wait out the backoff too', async () => {
  let n = 0;
  const ns = new NextSteps({ run: async () => { n++; throw new Error('down'); }, concurrency: 1, log: () => {}, now: () => 0 });
  const ready = [];
  for (const k of ['a', 'b', 'c']) ns.get(k, ctx, () => ready.push(k));
  for (let i = 0; i < 10; i++) await tick();
  assert.equal(n, 1);
  assert.deepEqual(ready, ['a', 'b', 'c']);
  assert.deepEqual(ns.get('c', ctx, () => {}), []);
});
