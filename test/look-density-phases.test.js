// Design phases 4 to 6 (docs/handoff/qlx-tauri-ui-design.md §4): PLAYBACK minimum viewport and banner, chrome in rem,
// focus / contrast and the density and full screen keys.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { KEYS } from '../src/look/cli/help.js';

const read = p => fs.readFileSync(p, 'utf8');
const load = () => {
  const ctx = {};
  ctx.globalThis = ctx;
  vm.runInNewContext(read('public/look/density.js'), ctx);
  return ctx.QLXDensity;
};
const css = read('public/look/look.css');
const app = read('public/look/app.js');
const check = read('public/look/check.js');

test('phase 4: PLAYBACK minimum 1024×600, banner text names the fix', () => {
  const D = load();
  assert.equal(D.PLAY_MIN.w, 1024);
  assert.equal(D.PLAY_MIN.h, 600);
  assert.equal(D.undersize(1024, 600), false);
  assert.equal(D.undersize(1023, 900), true);
  assert.equal(D.undersize(1920, 599), true);
  assert.equal(D.undersizeText(1920, 1080), '');
  assert.equal(D.undersizeText(900, 560), 'WINDOW 900×560 · PLAYBACK MIN 1024×600 · WIDEN / FULL SCREEN');
  assert.equal(D.undersizeText(900, 560, { full: true, density: 'control-room' }), 'WINDOW 900×560 · PLAYBACK MIN 1024×600 · WIDEN / SMALLER SIZE');
});

test('phase 4: banner only on RUN > PLAYBACK, takes no clicks; page scrolls instead of squeezing', () => {
  assert.match(app, /document\.body\.classList\.toggle\('playback', !Q\.phone && Q\.mode === 'run' && Q\.page === 'playback'\)/);
  assert.match(app, /Q\.paintUndersize = \(\) => \{/);
  assert.match(app, /addEventListener\('resize', \(\) => Q\.paintUndersize\(\)\)/);
  assert.match(css, /body\.playback \.playpage\{min-width:1024px/);
  assert.match(css, /#undersize\{position:fixed;[^}]*pointer-events:none\}/);
});

test('TAKE / BACK / RELEASE stay on screen when the looks run past the window', () => {
  assert.match(css, /body\.playback:not\(\.full\) \.board \.go\{position:sticky;bottom:0;/);
});

test('TAKE / BACK / RELEASE: one framed action group, TAKE outlined, nothing animated', () => {
  const run = read('public/look/run.js');
  assert.match(run, /h\('div', \{ class: 'go', role: 'group', 'aria-label': 'TAKE BACK RELEASE' \}/);
  assert.match(css, /\.board \.go\{box-sizing:border-box;margin-top:var\(--play-gap\);padding:var\(--play-gap\);border:1px solid var\(--ln\)/);
  assert.match(css, /\.board \.go \.take\{box-shadow:inset 0 0 0 calc\(2px \* var\(--ui-scale,1\)\) var\(--play-accent\)/);
  assert.match(css, /\.board \.go \.danger\{margin-left:/);
  // No animation, transition, pulse or glow on any TAKE / BACK / RELEASE rule (AC: static only).
  const goRules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter(r => /\.board \.go/.test(r));
  assert.ok(goRules.length > 5);
  for (const r of goRules) assert.doesNotMatch(r, /animation|transition|@keyframes|blur\(/, r);
});

test('phase 5: chrome text in rem, so it follows --ui-scale', () => {
  for (const rule of ['#top .appmark{font-size:1.0714rem}', '#chrome #top .modes button{min-height:var(--mode-h);font-size:.8571rem}',
    '#nav button,#nav .navlink,#nav .lock{font-size:.8571rem}', '.stat-slot,.stat-slot.pairchip{min-height:var(--chip-h);font-size:.6429rem}',
    '.chrome-tool{min-height:var(--tool-h);font-size:.7857rem}', '#linkchip{min-height:var(--tool-h);font-size:.7143rem}',
    '#panelclock{font-size:1rem;font-weight:700']) {
    assert.ok(css.includes(rule), rule);
  }
  // The top bar measures itself at each size: tabs fold, then the right-hand buttons shrink, then fold into MENU.
  assert.match(app, /const FITS = \['full', 'tight', 'fold'\]/);
});

test('phase 6: focus outline on PLAYBACK controls, high-contrast LIVE / PGM, no layout change', () => {
  assert.match(css, /\.board \.lk button:focus-visible,[^{]*\.board \.layer-grid button:focus-visible,[^{]*\.layer-tab:focus-visible[^{]*\{\s*outline:/);
  assert.match(css, /@media \(prefers-contrast: more\)\{[\s\S]*\.run-layer\.on \.fx-name::after[\s\S]*\.shot-badge\.program\{/);
  // Outlines only: no rule in the focus block sets a size, margin or padding.
  const focus = css.slice(css.indexOf('PLAYBACK focus and contrast'), css.indexOf('@media (prefers-contrast: more)'));
  assert.doesNotMatch(focus, /(?:^|[;{])\s*(?:width|height|margin|padding|border-width)\s*:/m);
});

test('phase 6: Ctrl+Alt+F full screen, Ctrl+Alt+= / - / 0 density, listed in HELP > KEYS', () => {
  assert.match(check, /if \(c === 'KeyF' && !Q\.phone\) \{ e\.preventDefault\(\); Q\.setFull\?\.\(!Q\.full\)/);
  assert.match(check, /\{ Equal: 1, NumpadAdd: 1, Minus: -1, NumpadSubtract: -1 \}\[c\]/);
  assert.match(check, /Q\.setDensity\?\.\(null\)/);
  const keys = KEYS.map(([k]) => k);
  for (const k of ['Ctrl+Alt+F', 'Ctrl+Alt+= / Ctrl+Alt+-', 'Ctrl+Alt+0']) assert.ok(keys.includes(k), k);
  const D = load();
  assert.equal(D.step('compact', 1), 'standard');
  assert.equal(D.step('standard', 1), 'control-room');
  assert.equal(D.step('control-room', 1), 'control-room');
  assert.equal(D.step('compact', -1), 'compact');
  assert.equal(D.step('bogus', 1), 'standard');
});

test('SETUP > OUTPUTS and SHOW: no UNSET wording for a show without a SHOW TYPE', () => {
  const outputs = read('public/look/outputs.js'), setup = read('public/look/setup.js');
  assert.doesNotMatch(outputs, /UNSET/);
  assert.match(outputs, /p\.kind \? `NOT SET · \$\{KINDS\[p\.kind\] \|\| U\(p\.kind\)\}` : 'NOT SET'/);
  assert.doesNotMatch(outputs, /NAMES`/);
  assert.match(setup, /\(id \? U\(id\) : 'NOT SET'\)/);
  assert.doesNotMatch(setup, /'UNSET'/);
});
