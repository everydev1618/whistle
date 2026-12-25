import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parseQuestionScreen, menuOnScreen, menuScreen } from '../src/screen.js';

const real = fs.readFileSync(new URL('./fixtures/question-screen.txt', import.meta.url), 'utf8');

test('reads a Claude question off the screen, with option numbers and descriptions', () => {
  assert.deepEqual(parseQuestionScreen(real), {
    header: 'Color',
    question: 'Which color?',
    options: [
      { n: 1, label: 'Red', description: 'Warm', keys: ['1'] },
      { n: 2, label: 'Green', description: 'Natural', keys: ['2'] },
      { n: 3, label: 'Blue', description: 'Cool', keys: ['3'] },
    ],
  });
});

test('joins a question that wraps onto several lines', () => {
  const s = ' ☐ Domain\n\nWhich domain should the manifesto\nlive on?\n\n❯ 1. example.com\n     on demo\n  2. Type something.\n─────\n  3. Chat about this\n\nEnter to select · ↑/↓ to navigate · Esc to cancel';
  const q = parseQuestionScreen(s);
  assert.equal(q.question, 'Which domain should the manifesto live on?');
  assert.deepEqual(q.options.map(o => o.label), ['example.com']);
});

test('numbered options are answered with their number key', () => {
  assert.deepEqual(parseQuestionScreen(real).options.map(o => o.keys), [['1'], ['2'], ['3']]);
});

const trust = fs.readFileSync(new URL('./fixtures/trust-screen.txt', import.meta.url), 'utf8');

test('reads Claude\'s trust-this-folder prompt, answered with arrows and Enter', () => {
  assert.deepEqual(parseQuestionScreen(trust), {
    header: 'Trust this folder?',
    question: '/Users/me/Code/new-project · Claude Code will be able to read, edit, and execute files here.',
    arrows: true,
    options: [
      { n: 1, label: 'No, exit', description: '', keys: ['enter'] },
      { n: 2, label: 'Yes, I trust this folder', description: '', keys: ['down', 'enter'] },
    ],
  });
});

test('an arrow menu counts moves from wherever the cursor is', () => {
  const s = '────\n Pick one\n\n   Alpha\n   Beta\n ❯ Gamma\n\n Enter to confirm · Esc to cancel';
  const q = parseQuestionScreen(s);
  assert.equal(q.header, 'Pick one');
  assert.deepEqual(q.options.map(o => [o.label, o.keys]), [['Alpha', ['up', 'up', 'enter']], ['Beta', ['up', 'enter']], ['Gamma', ['enter']]]);
});

test('returns null when no question is on screen', () => {
  assert.equal(parseQuestionScreen('❯ \n  ⏵⏵ auto mode on · esc to interrupt'), null);
  assert.equal(parseQuestionScreen(''), null);
});

test('a long folder path is shortened to its last parts', () => {
  const long = trust.replace('/Users/me/Code/new-project', '/private/tmp/a/very/deep/scratch/untrusted');
  assert.match(parseQuestionScreen(long).question, /^…\/scratch\/untrusted · /);
});

test('on the second of several questions, the header is the one being asked', () => {
  const q = parseQuestionScreen(fs.readFileSync(new URL('./fixtures/question-second-screen.txt', import.meta.url), 'utf8'));
  assert.equal(q.header, 'Fruit');
  assert.equal(q.question, 'Which fruit?');
  assert.deepEqual(q.options.map(o => [o.label, o.keys]), [['Apple', ['1']], ['Pear', ['2']]]);
});

test('after the last question, the review screen asks to submit the answers', () => {
  // This screen has no "Enter to select" footer.
  const q = parseQuestionScreen(fs.readFileSync(new URL('./fixtures/question-review-screen.txt', import.meta.url), 'utf8'));
  assert.equal(q.header, 'Submit your answers?');
  assert.equal(q.question, 'Which color? → Red · Which fruit? → Apple');
  assert.deepEqual(q.options.map(o => [o.label, o.keys]), [['Submit answers', ['1']], ['Cancel', ['2']]]);
});

const toggle = fs.readFileSync(new URL('./fixtures/toggle-menu-screen.txt', import.meta.url), 'utf8');

test('sees a menu on screen by its footer, even one Whistle cannot read options from', () => {
  assert.equal(menuOnScreen(toggle), true);
  assert.equal(menuOnScreen(real), true);
  assert.equal(menuOnScreen(trust), true);
});

test('an idle or working Claude prompt is not a menu, even with menu words higher up the screen', () => {
  const idle = 'Press Esc to cancel, it said.\n\n❯ \n─────\n  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt     ✔ Update installed · Restart to update\n';
  assert.equal(menuOnScreen(idle), false);
  assert.equal(menuOnScreen('❯ go ahead\n─────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)\n                new task? /clear to save 109.1k tokens'), false);
  assert.equal(menuOnScreen(''), false);
});

test('a menu Whistle cannot read options from comes back as shown, with buttons for its keys', () => {
  const m = menuScreen(toggle);
  assert.equal(m.header, 'Teach auto mode about your environment?');
  assert.deepEqual(m.screen, [
    'Claude Code reads this project, your recent Claude sessions, and optionally your shell history and other repositories. Claude analyzes this',
    'data and customizes auto mode to make better decisions.',
    '',
    '  How you use Claude here     Mixed',
    '❯ Also scan shell history     off',
    '  Also scan your other repos  off',
    '',
    '  Continue',
  ]);
  assert.deepEqual(m.options.map(o => [o.label, o.keys]), [['↑', ['up']], ['↓', ['down']], ['Space', ['space']], ['Enter', ['enter']]]);
  assert.equal(m.arrows, true);
});

test('key buttons follow the footer, and Enter is always there', () => {
  assert.deepEqual(menuScreen('Pick one\n\n❯ a\n  b\n\nEnter to select · Tab to switch · Esc to cancel').options.map(o => o.label), ['Tab', 'Enter']);
  assert.equal(menuScreen('nothing here'), null);
});

// Claude Code 2.1.358 redrew its menus: lowercase footers, "Ask · Header" instead of ☐, number keys everywhere.
const v358 = name => fs.readFileSync(new URL(`./fixtures/${name}-2.1.358.txt`, import.meta.url), 'utf8');
const brief = q => q.options.map(o => [o.label, o.keys]);

test('2.1.358: every menu is seen as a menu, so nothing gets typed into it', () => {
  for (const f of ['trust-new', 'ask-first', 'ask-second', 'ask-review', 'ask-single', 'ask-multi', 'permission-bash', 'permission-write', 'plan-approval', 'model-menu']) assert.equal(menuOnScreen(v358(f)), true, f);
  assert.equal(menuOnScreen('❯\n─────\n  ⏵⏵ auto mode on (shift+tab to cycle) · esc to interrupt'), false);
  assert.equal(menuOnScreen('❯\n─────\n  ⏸ manual mode on · ? for shortcuts'), false);
});

test('2.1.358: the trust prompt', () => {
  assert.deepEqual(parseQuestionScreen(v358('trust-new')), {
    header: 'Trust this folder?',
    question: '/Users/me/Code/new-project · Files here can run code without asking.',
    arrows: true,
    options: [
      { n: 1, label: 'No, exit', description: '', keys: ['enter'] },
      { n: 2, label: 'Yes, I trust this folder', description: '', keys: ['down', 'enter'] },
    ],
  });
  const copy = v358('trust-new').replace('Trust this folder?', 'Trust this repository?').replace('trust this folder', 'trust this repository').replace('new-project\n', 'new-project\n Opened from /Users/me/Code/.worktrees/new-project/x\n');
  const q = parseQuestionScreen(copy);
  assert.equal(q.header, 'Trust this repository?');
  assert.equal(q.question, '/Users/me/Code/new-project · Files here can run code without asking.');
});

test('2.1.358: a question, one of several, and the review at the end', () => {
  const one = parseQuestionScreen(v358('ask-single'));
  assert.equal(one.header, 'Domain');
  assert.match(one.question, /^Which domain should .* to choose from and each has .* for the launch\?$/);
  assert.deepEqual(brief(one), [['example.com', ['1']], ['blog', ['2']]]);
  assert.match(one.options[0].description, /^The main site, .* among the product pages there$/);
  assert.equal(one.options[1].description, 'Quiet');

  const first = parseQuestionScreen(v358('ask-first'));
  assert.deepEqual([first.header, first.question, brief(first)], ['Color', 'Which color?', [['Red', ['1']], ['Green', ['2']]]]);
  const second = parseQuestionScreen(v358('ask-second'));
  assert.deepEqual([second.header, second.question, brief(second)], ['Fruit', 'Which fruit?', [['Apple', ['1']], ['Pear', ['2']]]]);
  const review = parseQuestionScreen(v358('ask-review'));
  assert.deepEqual([review.header, review.question, brief(review)], ['Submit your answers?', 'Color: Red · Fruit: Apple', [['Submit answers', ['1']], ['Cancel', ['2']]]]);
});

test('2.1.358: pick several shows what is picked, and Submit counts from the cursor', () => {
  const q = parseQuestionScreen(v358('ask-multi'));
  assert.equal(q.multi, true);
  assert.deepEqual(q.options.map(o => [o.label, o.on, o.description, o.keys]), [
    ['Cheese', true, 'Melty', ['1']],
    ['Olives', false, 'Salty', ['2']],
    ['Submit', undefined, '', ['down', 'down', 'down', 'enter']],
  ]);
  const onSubmit = v358('ask-multi').replace('❯ 1.', '  1.').replace('       Submit', '  ❯    Submit').replace('space to toggle', 'enter to confirm');
  assert.deepEqual(parseQuestionScreen(onSubmit).options.at(-1).keys, ['enter']);
});

test('2.1.358: permission prompts say what they are for', () => {
  const bash = parseQuestionScreen(v358('permission-bash'));
  assert.equal(bash.header, 'Bash command');
  assert.equal(bash.question, 'Create empty file made.txt · Do you want to proceed?');
  assert.deepEqual(bash.detail, ['touch made.txt']);
  assert.deepEqual(brief(bash).map(x => x[1]), [['1'], ['2'], ['3'], ['4']]);
  assert.equal(bash.options[2].label, 'Yes, and switch to auto mode');
  assert.equal(bash.options[2].description, 'auto mode handles these prompts for you');
  const write = parseQuestionScreen(v358('permission-write'));
  assert.equal(write.question, 'Do you want to create hello.txt?');
  assert.deepEqual(write.detail, ['1 hi']);
  assert.match(write.options[1].label, /for this session$/);
});

test('2.1.358: a plan comes with its text, without the option that needs typing', () => {
  const q = parseQuestionScreen(v358('plan-approval'));
  assert.equal(q.header, 'Ready to code?');
  assert.equal(q.question, 'Would you like to proceed?');
  assert.match(q.detail[0], /^Context: the repo has no README/);
  assert.deepEqual(brief(q), [['Yes, and use auto mode', ['1']], ['Yes, manually approve edits', ['2']]]);
  const long = v358('plan-approval').split('\n').slice(9).join('\n'); // its top scrolled off
  assert.equal(parseQuestionScreen(long).question, 'Would you like to proceed?');
});

test('2.1.358: a menu with more than numbered options is shown as it is', () => {
  assert.equal(parseQuestionScreen(v358('model-menu')), null);
  const m = menuScreen(v358('model-menu'));
  assert.equal(m.header, 'Select model');
  assert.deepEqual(m.options.map(o => o.label), ['↑', '↓', '←', '→', 'Enter']);
});

test('2.1.358: a titled border under the footer does not hide the menu', () => {
  const s = v358('permission-titled');
  assert.equal(menuOnScreen(s), true);
  const q = parseQuestionScreen(s);
  assert.match(q.question, /Do you want to proceed\?$/);
  assert.match(q.detail[0], /^echo 'Copyright/);
  assert.deepEqual(q.options.map(o => o.keys), [['1'], ['2'], ['3'], ['4']]);
  assert.match(q.options[1].label, /git add \*, and git commit \* commands in \/Users\/me\/Code\/new-project$/, 'a wrapped label stays whole');
  assert.equal(q.options[2].description, 'auto mode handles these prompts for you');
  assert.ok(menuScreen(s));
});

test('2.1.358: off the ticked rows number keys do nothing or get typed, so it moves there instead', () => {
  const onSubmit = v358('ask-multi').replace('❯ 1.', '  1.').replace('       Submit', '  ❯    Submit');
  assert.deepEqual(brief(parseQuestionScreen(onSubmit)), [['Cheese', ['up', 'up', 'up', 'space']], ['Olives', ['up', 'up', 'space']], ['Submit', ['enter']]]);
  const typed = v358('ask-multi').replace('❯ 1.', '  1.').replace('  3. [ ] Type something else', '❯ 3. [✔] ham');
  assert.deepEqual(brief(parseQuestionScreen(typed)), [['Cheese', ['up', 'up', 'space']], ['Olives', ['up', 'space']], ['Submit', ['down', 'enter']]]);
});

test('2.1.358: a settings list is not a question, so no button can change a setting in one tap', () => {
  const s = v358('config-menu');
  assert.equal(menuOnScreen(s), true);
  assert.equal(parseQuestionScreen(s), null);
  assert.deepEqual(menuScreen(s).options.map(o => o.label), ['↑', '↓', 'Enter']);
});
