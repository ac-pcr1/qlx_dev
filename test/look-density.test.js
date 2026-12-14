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

test('three presets, evenly spaced: SMALL 1, NORMAL 1.5, LARGE (CONTROL ROOM) 2', () => {
  const D = load();
  assert.deepEqual([...D.ORDER], ['compact', 'standard', 'control-room']);
  assert.equal(D.KEY, 'qlx.ui.density');
  assert.equal(D.PRESETS.compact.scale, 1);
  assert.equal(D.PRESETS.compact.scale, 1);
  assert.equal(D.PRESETS.standard.scale, 1.5);
  assert.equal(D.PRESETS['control-room'].scale, 2);
  assert.deepEqual([...D.ORDER.map(id => D.PRESETS[id].label)], ['SMALL', 'NORMAL', 'LARGE']);
  assert.equal(D.PRESETS['control-room'].name, 'LARGE · CONTROL ROOM');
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
  assert.match(settings, /densityRow\(\),\s*clockRow\(\),\s*operatorRow\(\)/);
  assert.match(settings, /D\.ORDER\.map\(id => h\('button'/);
  assert.match(settings, /Q\.setDensity\(null\)/);
});

test('look.css: one --ui-scale drives chrome and PLAYBACK; COMPACT keeps the old sizes', () => {
  const css = read('public/look/look.css');
  assert.match(css, /html\{font-size:calc\(14px \* var\(--ui-scale,1\)\)\}/);
  // Every size is its COMPACT size times --ui-scale, so CONTROL ROOM doubles keys, tiles, tabs, TAKE and chrome.
  for (const v of ['--chrome-top:calc(40px * var(--ui-scale))', '--look-h:calc(56px * var(--ui-scale))',
    '--look-min:calc(150px * var(--ui-scale))', '--take-h:calc(38px * var(--ui-scale))', '--tile-h:calc(34px * var(--ui-scale))',
    '--tile-min:calc(128px * var(--ui-scale))', '--mode-h:calc(26px * var(--ui-scale))', '--tool-h:calc(28px * var(--ui-scale))']) {
    assert.ok(css.includes(v), v);
  }
  assert.match(css, /\.board \.lk\{grid-template-columns:repeat\(auto-fit,minmax\(min\(100%,var\(--look-min\)\),1fr\)\)/, 'look columns widen with the scale');
  assert.match(css, /\.board \.go button\{min-height:var\(--take-h\)/);
  assert.match(css, /\.layer-tab\{[^}]*min-height:calc\(30px \* var\(--ui-scale,1\)\)/);
  // Chrome text is in rem (html is 14px x --ui-scale): 12px tabs .8571rem, 9px stat chips .6429rem.
  assert.match(css, /#nav button,#nav \.navlink,#nav \.lock\{font-size:\.8571rem\}/);
  assert.match(css, /\.stat-slot,\.stat-slot\.pairchip\{[^}]*font-size:\.6429rem/);
  assert.match(css, /\.board \.layer-grid button\.run-layer\{[^}]*min-height:var\(--tile-h\)[^}]*font:600 calc\(11px \* var\(--ui-scale,1\)\)/);
  // Acceptance (§6) at CONTROL ROOM: overlay text ≥13 px, chrome tab text ≥13 px.
  const D = load(), cr = D.PRESETS['control-room'].scale;
  assert.ok(11 * cr >= 13, 'tile text');
  assert.ok(12 * cr >= 13, 'page tab text');
  // COMPACT is scale 1 with the pre-density heights; its TAKE row keeps its natural height.
  assert.match(css, /:root\{--ui-scale:1;/);
  assert.match(css, /html\[data-density="compact"\]\{--take-h:0px\}/);
});

test('size scales the command bar and the small action pills with the chrome', () => {
  const css = read('public/look/look.css');
  assert.match(css, /--cmd-h:calc\(86px \* var\(--ui-scale\)\)/);
  for (const rule of [/#cmd\{height:var\(--cmd-h\)\}/, /#cmd button\{height:3\.1429rem/, /#cmd \.cmdrow button\.cmdsub\{height:2\.2857rem/,
    /#cmd input\{height:2\.8571rem/, /#cmd #cmdspace\{height:2\.2857rem/, /#cmdac button\{min-height:1\.8571rem/, /\.rowmenu button\{padding:\.6429rem/,
    /\.board \.bh \.tag\{font-size:calc\(10px \* var\(--ui-scale,1\)\)/]) assert.match(css, rule);
});

test('SIZE row: buttons show their scale and mark LARGE as CONTROL ROOM', () => {
  const js = read('public/look/settings.js');
  assert.match(js, /h\('b', \{\}, 'SIZE'\)/);
  assert.match(js, /×\$\{D\.PRESETS\[id\]\.scale\}/);
  assert.match(js, /id === 'control-room' \? h\('span', \{ class: 'dnote' \}, 'CONTROL ROOM'\)/);
});
