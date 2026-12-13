// UI density presets (docs/handoff/qlx-tauri-ui-design.md §2.3): density.js, SETTINGS row, look.css scale rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = p => fs.readFileSync(p, 'utf8');
const load = () => {
  const ctx = { globalThis: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(read('public/look/density.js'), ctx);
  return ctx.QLXDensity;
};
const fakeEl = () => {
  const props = {};
  return { dataset: {}, props, style: { setProperty: (k, v) => { props[k] = v; } } };
};

test('three presets: COMPACT 1, STANDARD 1.12, CONTROL ROOM 1.28 to 1.35', () => {
  const D = load();
  assert.deepEqual([...D.ORDER], ['compact', 'standard', 'control-room']);
  assert.equal(D.KEY, 'qlx.ui.density');
  assert.equal(D.PRESETS.compact.scale, 1);
  assert.equal(D.PRESETS.standard.scale, 1.12);
  assert.ok(D.PRESETS['control-room'].scale >= 1.28 && D.PRESETS['control-room'].scale <= 1.35);
  assert.deepEqual([...D.ORDER.map(id => D.PRESETS[id].label)], ['COMPACT', 'STANDARD', 'CONTROL ROOM']);
});

test('default is STANDARD in the desktop shell and COMPACT in a browser; a stored pick wins', () => {
  const D = load();
  assert.equal(D.resolve(null, true), 'standard');
  assert.equal(D.resolve(null, false), 'compact');
  assert.equal(D.resolve('control-room', false), 'control-room');
  assert.equal(D.resolve('compact', true), 'compact');
  for (const bad of ['', 'huge', '__proto__', 'toString', 'COMPACT']) assert.equal(D.resolve(bad, true), 'standard', bad);
});

test('apply sets data-density and --ui-scale on the element; junk falls back to COMPACT', () => {
  const D = load();
  const el = fakeEl();
  assert.equal(D.apply(el, 'control-room'), 'control-room');
  assert.equal(el.dataset.density, 'control-room');
  assert.equal(el.props['--ui-scale'], String(D.PRESETS['control-room'].scale));
  assert.equal(D.apply(el, 'nope'), 'compact');
  assert.equal(el.props['--ui-scale'], '1');
});

test('the panel loads density.js before app.js and applies it from localStorage', () => {
  const html = read('public/look/index.html'), app = read('public/look/app.js');
  assert.ok(html.indexOf('/look/density.js') > -1 && html.indexOf('/look/density.js') < html.indexOf('/look/app.js'));
  assert.match(app, /Q\.density = \(\) => DENSITY\.resolve\(store\.get\(DENSITY\.KEY\), Q\.desktopShell\)/);
  assert.match(app, /Q\.applyDensity\(\);/);
  assert.match(app, /\['VIEWPORT', `\$\{innerWidth\}×\$\{innerHeight\}/, 'ABOUT shows the viewport and pixel ratio for the device check');
});

test('SETTINGS > USER has a DENSITY row with all three presets and a DEFAULT reset', () => {
  const settings = read('public/look/settings.js');
  assert.match(settings, /function densityRow\(\)/);
  assert.match(settings, /densityRow\(\),\s*operatorRow\(\)/);
  assert.match(settings, /D\.ORDER\.map\(id => h\('button'/);
  assert.match(settings, /Q\.setDensity\(null\)/);
});

test('look.css: one --ui-scale drives chrome and PLAYBACK; COMPACT keeps the old sizes', () => {
  const css = read('public/look/look.css');
  assert.match(css, /html\{font-size:calc\(14px \* var\(--ui-scale,1\)\)\}/);
  assert.match(css, /html\[data-density="control-room"\]\{--chrome-top:48px;[^}]*--tile-h:48px/, 'control room: 48 px chrome and tiles');
  assert.match(css, /#nav button,#nav \.navlink,#nav \.lock\{font-size:calc\(12px \* var\(--ui-scale,1\)\)\}/);
  assert.match(css, /\.stat-slot,\.stat-slot\.pairchip\{[^}]*font-size:calc\(9px \* var\(--ui-scale,1\)\)/);
  assert.match(css, /\.board \.layer-grid button\.run-layer\{[^}]*min-height:var\(--tile-h\)[^}]*font:600 calc\(11px \* var\(--ui-scale,1\)\)/);
  // Acceptance (§6) at CONTROL ROOM: overlay text ≥13 px, chrome tab text ≥13 px.
  const D = load(), cr = D.PRESETS['control-room'].scale;
  assert.ok(11 * cr >= 13, 'tile text');
  assert.ok(12 * cr >= 13, 'page tab text');
  // COMPACT is scale 1 with the pre-density heights.
  assert.match(css, /:root\{--ui-scale:1;--look-h:56px;--take-h:0px;--tile-h:34px;[^}]*--mode-h:26px;--tool-h:28px\}/);
});
