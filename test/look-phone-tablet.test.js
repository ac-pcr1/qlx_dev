// Phone and tablet layout (AC, Dec 13): phone = minimal, mostly view only; tablet = full functionality.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShowFile } from '../src/look/showfile.js';
import { parse } from '../src/look/cli/parse.js';

const read = p => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const app = read('public/look/app.js');
const phone = read('public/look/phone.js');
const keypad = read('public/look/keypad.js');
const html = read('public/look/index.html');
const css = read('public/look/touch.css');

// keypad.js is a browser IIFE: take its pure typing rule out of the file and run it here.
const typeSrc = keypad.match(/const GLUE[\s\S]*?\n  };\n/)[0];
const type = new Function(`${typeSrc}; return type;`)();
const typed = keys => keys.reduce((v, k) => type(v, k), '');

test('phone: RUN only, the phone page in every mode, no command bar', () => {
  assert.match(app, /if \(Q\.phone\) Q\.mode = 'run';/);
  assert.match(app, /Q\.phone && Q\.pages\.phone \? Q\.pages\.phone :/);
  assert.doesNotMatch(app, /Q\.phone && Q\.mode !== 'edit' && Q\.pages\.phone/);
  assert.match(app, /\.\.\.\(Q\.phone \? \[\] : \[cmdBar\(\)\]\)/);
  assert.match(css, /body\.phone #chrome #top \.modes,body\.phone #chrome #top #nav\.view-links/);
});

test('phone: STATUS sends nothing; CONTROL has a space picker', () => {
  const status = phone.slice(phone.indexOf('// ---------- STATUS'), phone.indexOf('// ---------- tabs'));
  assert.ok(status.length > 500);
  assert.doesNotMatch(status, /Q\.send\(|send\(\{/);
  for (const word of ['LINK', 'PAIR', 'OUTPUT', 'ON AIR', 'WORK LIGHTS', 'BLACKOUT', 'GM ', 'PROG ', 'MAN ']) assert.ok(status.includes(word), word);
  assert.match(phone, /id: 'phspace'/);
  assert.match(phone, /const tab = \(\) => \(PHONE_CONTROL && /);
});

test('tablet: the keypad loads after app.js and stops the on-screen keyboard', () => {
  assert.ok(html.indexOf('/look/keypad.js') > html.indexOf('/look/app.js'));
  assert.match(keypad, /setAttribute\('inputmode', 'none'\)/);
  assert.match(css, /\.keypad button\{min-height:52px/);
});

test('tablet: keypad typing joins numbers and spaces words', () => {
  assert.equal(typed(['CH', '1', '0', '1', 'THRU', '1', '1', '0', 'AT', '5', '0']), 'CH 101 THRU 110 AT 50');
  assert.equal(typed(['2', '/', '3', '3', 'FULL']), '2/33 FULL');
  assert.equal(typed(['GROUP', '1', 'AT', '-', '1', '0']), 'GROUP 1 AT -10');
  assert.equal(typed(['1', '0', '1', '+', '1', '0', '5']), '101 + 105');
  assert.equal(typed(['CH', '1', 'AT', '/', '5', '0']), 'CH 1 AT /50');
  assert.equal(type('RECORD LOOK', '⌫'), 'RECORD');
  assert.equal(type('AT /5', '⌫'), 'AT /');
  assert.equal(type('AT /', '⌫'), 'AT');
});

test('tablet: every keypad word is a command-line word', () => {
  const { show } = loadShowFile('test/fixtures/sample-show.qlx.json');
  const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };
  for (const line of [typed(['CH', '1', 'THRU', '3', 'AT', '5', '0']), typed(['CH', '1', 'AT', '/', '5', '0']), typed(['CH', '1', 'FULL']), typed(['CH', '1', 'OUT']),
    'GM 50', 'UNDO', 'BACK', 'RELEASE', 'SAFE', 'BLACKOUT']) {
    const r = parse(line, ctx, show);
    assert.notEqual(r.ok, false, `${line}: ${r.message}`);
    assert.ok(r.commands?.length, line);
  }
});
