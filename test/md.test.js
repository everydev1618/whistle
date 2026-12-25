import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inline, mdBlocks } from '../public/md.js';

test('splits an answer into blocks: paragraphs, lists, code, headings', () => {
  const blocks = mdBlocks('First **bold** and `code`.\n\n- one\n- two\n\n```js\nconst a = 1;\n```\n\n## Next\n\n1. a\n2. b');
  assert.deepEqual(blocks.map(b => b.tag), ['p', 'ul', 'pre', 'h3', 'ol']);
  assert.equal(blocks[0].html, 'First <strong>bold</strong> and <code>code</code>.');
  assert.equal(blocks[1].html, '<li>one</li><li>two</li>');
  assert.equal(blocks[2].html, 'const a = 1;');
  assert.equal(blocks[4].html, '<li>a</li><li>b</li>');
});

test('escapes HTML and only links http(s) URLs', () => {
  const [b] = mdBlocks('<script>x</script> [site](https://a.com) [bad](javascript:void0)');
  assert.equal(b.html, '&lt;script&gt;x&lt;/script&gt; <a href="https://a.com" target="_blank" rel="noopener">site</a> bad');
});

test('keeps the plain text of each block for quoting', () => {
  const [b] = mdBlocks('Use **this** one.');
  assert.equal(b.text, 'Use this one.');
});

test('a blockquote keeps its own paragraphs and lists instead of running together', () => {
  const blocks = mdBlocks('Here it is.\n\n> Alex\n>\n> Sorry for the slow reply.\n>\n> * one\n> * two\n>\n> Sam\n\nAfter.');
  assert.deepEqual(blocks.map(b => b.tag), ['p', 'blockquote', 'p']);
  assert.equal(blocks[1].html, '<p>Alex</p><p>Sorry for the slow reply.</p><ul><li>one</li><li>two</li></ul><p>Sam</p>');
  assert.equal(blocks[1].text, 'Alex\n\nSorry for the slow reply.\n\none\ntwo\n\nSam');
});

test('a quote line does not swallow the paragraph above it', () => {
  const blocks = mdBlocks('Intro line\n> quoted');
  assert.deepEqual(blocks.map(b => b.tag), ['p', 'blockquote']);
});

test('a markdown table becomes a table instead of a paragraph of pipes', () => {
  const blocks = mdBlocks('Here:\n\n| Name | **Size** |\n|------|:---:|\n| a.js | `12` |\n| b.js | 3 |\n\nDone.');
  assert.deepEqual(blocks.map(b => b.tag), ['p', 'table', 'p']);
  assert.equal(blocks[1].html,
    '<thead><tr><th>Name</th><th><strong>Size</strong></th></tr></thead>' +
    '<tbody><tr><td>a.js</td><td><code>12</code></td></tr><tr><td>b.js</td><td>3</td></tr></tbody>');
  assert.equal(blocks[1].text, 'Name | Size\na.js | 12\nb.js | 3');
});

test('a table without outer pipes, and an escaped pipe inside a cell', () => {
  const [t] = mdBlocks('a | b\n--- | ---\nx \\| y | z');
  assert.equal(t.tag, 'table');
  assert.equal(t.html, '<thead><tr><th>a</th><th>b</th></tr></thead><tbody><tr><td>x | y</td><td>z</td></tr></tbody>');
});

test('a line with pipes but no separator row stays a paragraph', () => {
  const [p] = mdBlocks('use a | b here\nand more');
  assert.equal(p.tag, 'p');
});

test('a table right under a paragraph line still splits off', () => {
  const blocks = mdBlocks('Results:\n| a | b |\n|---|---|\n| 1 | 2 |');
  assert.deepEqual(blocks.map(b => b.tag), ['p', 'table']);
});

const a = u => `<a href="${u}" target="_blank" rel="noopener">${u}</a>`;

test('bare URLs become links, without the sentence punctuation around them', () => {
  assert.equal(mdBlocks('The full report is at https://app.example.com/submissions/17.')[0].html, `The full report is at ${a('https://app.example.com/submissions/17')}.`);
  assert.equal(mdBlocks('watch his Loom (https://www.loom.com/share/5976bc5c). He may')[0].html, `watch his Loom (${a('https://www.loom.com/share/5976bc5c')}). He may`);
  assert.equal(mdBlocks('See https://en.wikipedia.org/wiki/Foo_(bar), then go')[0].html, `See ${a('https://en.wikipedia.org/wiki/Foo_(bar)')}, then go`);
  assert.equal(mdBlocks('Open <https://a.com/x> or "https://b.com/y"')[0].html, `Open &lt;${a('https://a.com/x')}&gt; or &quot;${a('https://b.com/y')}&quot;`);
  assert.equal(mdBlocks('- one https://a.com/?q=1&r=2')[0].html, `<li>one ${a('https://a.com/?q=1&amp;r=2')}</li>`);
  assert.equal(mdBlocks('**https://a.com**')[0].html, `<strong>${a('https://a.com')}</strong>`);
});

test('URLs already in a markdown link or in code stay as they are', () => {
  assert.equal(mdBlocks('[site](https://a.com) and `curl https://b.com`')[0].html, '<a href="https://a.com" target="_blank" rel="noopener">site</a> and <code>curl https://b.com</code>');
  assert.equal(mdBlocks('[https://a.com](https://a.com)')[0].html, '<a href="https://a.com" target="_blank" rel="noopener">https://a.com</a>');
  assert.equal(mdBlocks('ftp://a.com and javascript:alert(1)')[0].html, 'ftp://a.com and javascript:alert(1)');
});

test('bold can wrap code', () => {
  assert.equal(mdBlocks('**use `x` here**')[0].html, '<strong>use <code>x</code> here</strong>');
});

test('asterisks inside code spans are not bold', () => {
  assert.equal(inline('Takes `**args` and `**kwargs`'), 'Takes <code>**args</code> and <code>**kwargs</code>');
  assert.equal(inline('**run `npm i` now**'), '<strong>run <code>npm i</code> now</strong>');
});

test('a numbered list picked up after a paragraph keeps its numbers', () => {
  const [one, , two] = mdBlocks('1. one\n\n   detail\n\n2. two\n3. three');
  assert.equal(one.html, '<li>one</li>');
  assert.equal(two.html, '<li value="2">two</li><li>three</li>');
});

test('indented bullets nest under their item instead of taking a number', () => {
  const [b, ...rest] = mdBlocks('1. one\n   - sub a\n   - sub b\n2. two');
  assert.equal(rest.length, 0);
  assert.equal(b.tag, 'ol');
  assert.equal(b.html, '<li>one<ul><li>sub a</li><li>sub b</li></ul></li><li>two</li>');
});

test('a code fence indented under a list item is still a code block', () => {
  const [, pre] = mdBlocks('1. run\n   ```sh\n   npm i\n     --save\n   ```');
  assert.equal(pre.tag, 'pre');
  assert.equal(pre.text, 'npm i\n  --save');
});

const copied = md => mdBlocks(md).map(b => b.copy);

test('copied text keeps bullets, numbers and nesting', () => {
  assert.deepEqual(copied('- one\n- **two**\n  - deep\n\n3. c\n4. d'), ['• one\n• two\n  • deep', '3. c\n4. d']);
});

test('copied text keeps where a link goes, and code as written', () => {
  assert.deepEqual(copied('See [the docs](https://a.com/x) and [https://b.com](https://b.com), not [this](./src/a.js).'),
    ['See the docs (https://a.com/x) and https://b.com, not this.']);
  assert.deepEqual(copied('Pass `**kwargs` to **`run`**'), ['Pass **kwargs to run']);
  assert.deepEqual(copied('```\n**a** `b`\n```'), ['**a** `b`']);
});

test('copied quotes and tables keep their shape', () => {
  assert.deepEqual(copied('> Hi Alex,\n>\n> * one\n> * two\n>\n> Sam'), ['Hi Alex,\n\n• one\n• two\n\nSam']);
  assert.deepEqual(copied('| A | B |\n|---|---|\n| [x](https://a.com) | 2 |'), ['A | B\nx (https://a.com) | 2']);
});

const doc = (abs, t) => `<button type="button" class="doc" data-doc="${abs}">${t}</button>`;

test('files that are on the Mac open: in code, links, plain text and code blocks', () => {
  const docs = { 'specs/plan.md': '/p/specs/plan.md', '/p/a&b.html': '/p/a&b.html' };
  const html = md => mdBlocks(md, docs)[0].html;
  assert.equal(html('See `specs/plan.md`.'), `See ${doc('/p/specs/plan.md', '<code>specs/plan.md</code>')}.`);
  assert.equal(html('**`specs/plan.md`**'), `<strong>${doc('/p/specs/plan.md', '<code>specs/plan.md</code>')}</strong>`);
  assert.equal(html('- [the plan](specs/plan.md)'), `<li>${doc('/p/specs/plan.md', 'the plan')}</li>`);
  assert.equal(html('It is (specs/plan.md), see https://a.com'), `It is (${doc('/p/specs/plan.md', 'specs/plan.md')}), see ${a('https://a.com')}`);
  assert.equal(html('**specs/plan.md**'), `<strong>${doc('/p/specs/plan.md', 'specs/plan.md')}</strong>`);
  assert.equal(html('```\n/p/a&b.html\nother\n```'), `${doc('/p/a&amp;b.html', '/p/a&amp;b.html')}\nother`);
  assert.equal(html('`gone.md`'), '<code>gone.md</code>');
});

test('words that are also object methods, and huge blobs, are left alone', () => {
  assert.equal(mdBlocks('```\nconstructor\n```', {})[0].html, 'constructor');
  assert.equal(mdBlocks('`constructor` toString', { 'a.md': '/a.md' })[0].html, '<code>constructor</code> toString');
  const blob = '.'.repeat(200_000) + 'x';
  assert.equal(mdBlocks(blob, { 'a.md': '/a.md' })[0].html, blob);
});
