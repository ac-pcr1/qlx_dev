// SHOW FILE (AC, Dec 14): a SETTINGS > SHOW tab as well as TOOLS > SHOW FILE. SHOW INFO has no tab: it rides with the
// save (SAVE AS, EDIT INFO…).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
const app = fs.readFileSync(new URL('../public/look/app.js', import.meta.url), 'utf8');
const setup = fs.readFileSync(new URL('../public/look/setup.js', import.meta.url), 'utf8');

test('SHOW FILE is the first SETTINGS > SHOW tab; no SHOW INFO tab', () => {
  assert.match(app, /setup: \[\['show', 'SHOW FILE'\], \['config', 'CONFIG'\],/);
  assert.match(app, /\['show', 'SHOW', \['show', 'config',/);
  assert.doesNotMatch(app, /'showinfo'/);
  assert.doesNotMatch(setup, /page\('showinfo'/);
});

test('TOOLS > SHOW FILE stays a side trip from RUN and EDIT', () => {
  assert.match(app, /label: 'SHOW FILE'[^\n]*run: \(\) => Q\.go\('show'\)/);
  assert.match(app, /Q\.mode !== 'setup' && id !== 'show' && !isModePage/);
});

test('SHOW INFO is in SAVE AS, applied before the copy, and in EDIT INFO…', () => {
  assert.match(app, /const info = await Q\.showInfo\?\.form\(\);/);
  assert.match(app, /h\('summary', \{ class: 'k' \}, 'SHOW INFO'\), info\.node/);
  const at = app.indexOf('if (info?.changed())'), save = app.indexOf("'/api/show/saveas', { name }");
  assert.ok(at > 0 && at < save, 'show info applied before SAVE AS writes');
  assert.match(setup, /Q\.showInfo = \{/);
  assert.match(setup, /'EDIT INFO…'/);
  assert.match(app, /Q\.showInfo\.edit\(\)/);
});

test('SHOW INFO edits are config section show, read only without the PIN', () => {
  assert.match(setup, /op: 'config', section: 'show', key, value/);
  assert.match(setup, /const ro = !Q\.setupOk/);
});
