// RUN > PLAYBACK zones (docs/handoff/qlx-tauri-ui-design.md §3): tabbed OVERLAYS / FX / FX BUS, stable layout,
// every command key kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const run = fs.readFileSync('public/look/run.js', 'utf8');
const css = fs.readFileSync('public/look/look.css', 'utf8');

test('every PLAYBACK command key and send path is kept', () => {
  for (const key of ['via:take:${sid} via:release:${sid}', 'via:back:${sid}', 'via:release:${sid}', 'ov:${sid}:${id}', 'fx:${sid}:${id}', 'bus:${sid}:${id}', 'fade:${sid}'])
    assert.ok(run.includes(key), key);
  for (const send of ["op: 'overlay'", "op: 'fx', fx: id", "op: 'fxrate'", "op: 'bus', recipe: id", "fx: 'all', on: false, cut: true", "recipe: 'all', on: false, cut: true", "recipe: 'all', on: false }", "op: 'panic'", "op: 'onair'", "layer: 'manual'"])
    assert.ok(run.includes(send), send);
  assert.match(run, /'fxgm'\)/, 'FXGM still sends fxgm');
});

test('zone D: one tab per layer kind the space has, live count on each tab', () => {
  assert.match(run, /function layers\(S, st, panes\)/);
  assert.match(run, /LAYERS\.map\(\(\[kind, label\], i\) => \(\{ kind, label, pane: panes\[i\] \}\)\)\.filter\(k => k\.pane\)/);
  assert.match(run, /role: 'tablist'/);
  assert.match(run, /role: 'tab', 'data-layer': kind/);
  assert.match(run, /tab\.classList\.toggle\('live', n > 0\)/, 'paintBoard updates tab counts in place');
  assert.match(run, /qlx\.play\.layer\.\$\{sid\}/, 'tab pick kept per space');
});

test('zone D switches in place: panes share one grid cell, hidden ones are inert', () => {
  assert.match(run, /function showLayer\(boardEl, kind\)/);
  assert.match(run, /pane\.inert = !on/);
  assert.doesNotMatch(run.slice(run.indexOf('function showLayer'), run.indexOf('async function setBlackout')), /Q\.render\(/, 'no rebuild on tab click');
  assert.match(css, /\.layer-panes>\.layer-pane\{grid-area:1\/1;/);
  assert.match(css, /\.layer-panes>\.layer-pane\.off\{visibility:hidden\}/);
});

test('zone D tabs: folder-tab outline follows the selection; the live dot stays on hidden tabs only', () => {
  assert.match(css, /\.layer-tab\.sel,\.layer-tab\.sel:hover\{color:var\(--layer-color\);border-color:var\(--layer-color\)/, 'selected tab outlined');
  assert.match(css, /\.play-layers\[data-tab="fx"\]\{--layer-color:#c5aafb\}/);
  assert.match(css, /\.play-layers\[data-tab\] \.layer-tabs\{border-bottom-color:var\(--layer-color\)\}/, 'the line under the tabs follows the selected tab');
  assert.match(run, /zone\.dataset\.tab = kind/);
  assert.match(css, /\.layer-tab\.live:not\(\.sel\)::after\{visibility:visible\}/, 'live layers on a hidden tab are marked');
  assert.doesNotMatch(css.slice(css.indexOf('.layer-tab.sel,')).split('}')[0], /::after/, 'the dot is not the selection mark');
  const rules = css.replace(/\/\*[\s\S]*?\*\//g, '').split('}').filter(r => /layer-tab/.test(r));
  for (const r of rules) assert.doesNotMatch(r, /animation|transition/, r);
});

test('overlay / FX tiles: container-query grid, 2 / 3 / auto columns', () => {
  assert.match(css, /\.board \.layer-grid\{display:grid;grid-template-columns:repeat\(auto-fill,minmax\(min\(100%,var\(--tile-min\)\),1fr\)\)/);
  assert.match(css, /@container \(max-width:479px\)\{\.board \.layer-grid\{grid-template-columns:repeat\(2,/);
  assert.match(css, /@container \(min-width:480px\) and \(max-width:900px\)\{\.board \.layer-grid\{grid-template-columns:repeat\(3,/);
  assert.match(css, /body\.full \.board \.layer-grid button\.run-layer\{min-height:max\(var\(--tile-h\)/, 'FULL SCREEN grows tiles too');
});

test('zone F: channel preview collapses in place, collapsed by default in CONTROL ROOM', () => {
  assert.match(run, /v === 'open' \? true : v === 'closed' \? false : Q\.density\?\.\(\) !== 'control-room'/);
  assert.match(run, /function setPreviewOpen\(open\)/);
  assert.match(css, /\.channel-preview\.collapsed \.channel-map\{display:none\}/);
});
