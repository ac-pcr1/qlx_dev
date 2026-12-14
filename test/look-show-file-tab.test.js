// SHOW FILE (AC, Dec 14): a tab in SETTINGS > SHOW, where people look for it, and still in TOOLS.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = fs.readFileSync('public/look/app.js', 'utf8');

test('SHOW FILE is a SETTINGS > SHOW tab, after SHOW INFO', () => {
  assert.match(app, /setup: \[\['showinfo', 'SHOW INFO'\], \['show', 'SHOW FILE'\],/);
  assert.match(app, /\['show', 'SHOW', \['showinfo', 'show', 'config',/);
});

test('TOOLS > SHOW FILE stays, and stays a side trip from RUN and EDIT', () => {
  assert.match(app, /\{ label: 'SHOW FILE', [^}]*run: \(\) => Q\.go\('show'\) \}/);
  assert.match(app, /if \(Q\.mode !== 'setup' && id !== 'show' && !isModePage/);
  assert.match(app, /const PIN_SIDE = new Set\(\['show'\]\);/, 'Setup PIN either way');
  assert.match(app, /\(Q\.page === 'show' && !scope\) \? 'TOOLS'/, 'crumb: SETTINGS / SHOW in SETTINGS, TOOLS elsewhere');
});
