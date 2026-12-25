import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ansiRows, rowsHtml } from '../public/term.js';

const E = '\x1b[';

test('plain text becomes one run per row, with trailing blank rows and spaces dropped', () => {
  assert.deepEqual(ansiRows('one  \r\n\r\ntwo\n\n \n'), [[{ text: 'one' }], [], [{ text: 'two' }]]);
});

test('colors: basic, bright, 256 and true color, foreground and background', () => {
  const css = s => ansiRows(`${E}${s}mx`)[0][0].css;
  assert.equal(css('38;2;177;185;249'), 'color:rgb(177,185,249)');
  assert.equal(css('48;2;1;2;3'), 'background:rgb(1,2,3)');
  assert.match(css('31'), /^color:#[0-9a-f]{6}$/);
  assert.match(css('92'), /^color:#[0-9a-f]{6}$/);
  assert.equal(css('91'), css('38;5;9'));
  assert.equal(css('38;5;16'), 'color:rgb(0,0,0)');
  assert.equal(css('38;5;231'), 'color:rgb(255,255,255)');
  assert.equal(css('48;5;232'), 'background:rgb(8,8,8)');
});

test('styles add up, carry over rows, and reset', () => {
  assert.deepEqual(ansiRows(`${E}1;38;2;1;1;1ma\n${E}3mb${E}0mc${E}4md${E}24me`), [
    [{ text: 'a', css: 'color:rgb(1,1,1);font-weight:700' }],
    [{ text: 'b', css: 'color:rgb(1,1,1);font-weight:700;font-style:italic' }, { text: 'c' }, { text: 'd', css: 'text-decoration:underline' }, { text: 'e' }],
  ]);
  assert.equal(ansiRows(`${E}2mx`)[0][0].css, 'opacity:.6');
  assert.deepEqual(ansiRows(`${E}31mx${E}my${E}32mz${E}39mw`)[0].map(r => !!r.css), [true, false, true, false]);
});

test('reverse swaps the colors, using the terminal\'s own when none are set', () => {
  assert.equal(ansiRows(`${E}7mx`)[0][0].css, 'color:var(--t-bg);background:var(--t-fg)');
  assert.equal(ansiRows(`${E}7;38;2;9;9;9mx`)[0][0].css, 'color:var(--t-bg);background:rgb(9,9,9)');
});

test('a colored bar made of spaces is kept', () => {
  assert.deepEqual(ansiRows(`${E}48;2;5;5;5m   ${E}0m  `), [[{ text: '   ', css: 'background:rgb(5,5,5)' }]]);
});

test('other escapes, links and control characters are dropped, their text kept', () => {
  assert.deepEqual(ansiRows(`${E}2K${E}?25la\x1b]8;;https://x.dev\x07link\x1b]8;;\x1b\\b\x07\x08${E}999;38;2mc`), [[{ text: 'alinkbc' }]]);
});

test('html is escaped, marks long rules so they are cut instead of wrapped', () => {
  assert.equal(rowsHtml(ansiRows(`<b>&"\n${E}31mx`)).startsWith('<div>&lt;b&gt;&amp;&quot;</div><div><span style="color:#'), true);
  assert.equal(rowsHtml(ansiRows('─'.repeat(40))), `<div class="rule">${'─'.repeat(40)}</div>`);
  assert.equal(rowsHtml(ansiRows('a\n\nb')), '<div>a</div><div> </div><div>b</div>');
});
