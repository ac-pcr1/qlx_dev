// Page jump (AC, Dec 15): TAB n, PAGE name, bare page names, and the table the panel's header numbers come from.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShowFile } from '../src/look/showfile.js';
import { parse } from '../src/look/cli/parse.js';
import { PAGES, resolvePage, pageChoices } from '../src/look/cli/pages.js';
import { helpFor } from '../src/look/cli/help.js';

const { show } = loadShowFile('test/fixtures/sample-show.qlx.json');
const ctx = (ui = 'run') => ({ space: 'interview', mode: 'edit', ui, selection: ['group:keys'], open: null });
const go = (line, ui) => parse(line, ctx(ui), show);

test('TAB n opens a page, or a group of pages', () => {
  assert.deepEqual([go('TAB 43').go.id, go('TAB 43').go.mode], ['pair', 'setup']);
  assert.equal(go('TAB 43').echo, 'TAB 43');
  assert.equal(go('TAB 41').go.id, 'machine');
  assert.deepEqual([go('TAB 4').go.id, go('TAB 4').go.scope], [null, 'SYSTEM']);
  assert.equal(go('TAB 2').go.mode, 'edit');
  assert.equal(go('tab 11').go.id, 'playback');
  assert.equal(go('TAB 99').ok, false);
  assert.equal(go('TAB 99').message, 'NO PAGE 99');
});

test('TAB alone, or PAGE BACK, is the last page', () => {
  assert.deepEqual(go('TAB').go, { back: true });
  assert.deepEqual(go('PAGE BACK').go, { back: true });
});

test('names: start of a name, the full path, old names', () => {
  assert.equal(go('PAGE FAIL').go.id, 'pair');
  assert.equal(go('PAGE PAIR').go.id, 'pair');
  assert.equal(go('PAGE SETTINGS SYSTEM SETUP').go.id, 'machine');
  assert.equal(go('PAGE SYSTEM SETUP').go.id, 'machine');
  assert.equal(go('PAGE SYSTEM').go.scope, 'SYSTEM');
  assert.equal(go('PAGE SHOW').go.scope, 'SHOW', 'SHOW is the group, not SHOW FILE');
  assert.equal(go('PAGE SETTINGS').go.mode, 'setup');
  assert.equal(go('PAGE ZZZ').message, 'NO PAGE ZZZ');
});

test('a name in two modes: the mode you are in wins, else the list is the answer', () => {
  assert.equal(go('PAGE PLAYBACK', 'run').go.num, 11);
  assert.equal(go('PAGE PLAYBACK', 'edit').go.num, 22);
  const both = go('PAGE PLAYBACK', 'setup');
  assert.equal(both.ok, false);
  assert.equal(both.message, 'WHICH ONE: 11 RUN PLAYBACK / 22 EDIT PLAYBACK');
  assert.match(go('PAGE PA', 'run').message, /^WHICH ONE: .*26 EDIT PALETTES/);
});

test('a bare whole page name jumps; a start of a name or a command does not', () => {
  assert.equal(go('FAILOVER').go.id, 'pair');
  assert.equal(go('GROUPS').go.id, 'groups');
  assert.equal(go('OUTPUTS').go.id, 'outputs');
  assert.equal(go('FAIL').ok, false, 'a start of a name needs PAGE');
  assert.equal(go('REC').go, undefined);
  assert.equal(go('GROUP KEYS AT FULL').go, undefined);
  assert.equal(go('TALENT 1').go, undefined);
  assert.equal(go('TALENT').go, undefined, 'TALENT and FX are commands too: PAGE TALENT or TAB 24');
  assert.equal(go('PAGE TALENT').go.num, 24);
});

test('a page jump runs no command and keeps the selection', () => {
  const r = go('TAB 41');
  assert.deepEqual(r.commands, []);
  assert.equal(r.selection, undefined);
});

test('every page is numbered once, and the panel header still names them', () => {
  const nums = PAGES.map(p => p.num).filter(Boolean);
  assert.equal(new Set(nums).size, nums.length);
  for (const p of PAGES) assert.equal(resolvePage([String(p.num ?? 0)])?.go?.id ?? null, p.num ? p.id : null);
  const app = fs.readFileSync('public/look/app.js', 'utf8');
  for (const p of PAGES.filter(x => x.num)) assert.ok(app.includes(`['${p.id}', '${p.label}']`), `app.js NAV has ${p.id} / ${p.label}`);
});

test('help and F1 list the page commands', () => {
  assert.match(helpFor('TAB'), /TAB n/);
  assert.match(helpFor('PAGE'), /43 FAILOVER/);
});

test('chips: every page a half-typed TAB / PAGE line could mean, the mode you are in first', () => {
  assert.deepEqual(pageChoices([]).map(i => i.line), ['TAB 1', 'TAB 2', 'TAB 3', 'TAB 4', 'TAB 5']);
  assert.deepEqual(pageChoices(['4']).map(i => i.line), ['TAB 4', 'TAB 41', 'TAB 42', 'TAB 43', 'TAB 44', 'TAB 45']);
  assert.deepEqual(pageChoices(['PLAY'], { ui: 'edit' }).map(i => i.line), ['TAB 22', 'TAB 11']);
  assert.deepEqual(pageChoices(['PLAY'], { ui: 'run' }).map(i => i.line), ['TAB 11', 'TAB 22']);
  assert.equal(pageChoices(['FAIL'])[0].text, 'SETTINGS SYSTEM FAILOVER');
});
