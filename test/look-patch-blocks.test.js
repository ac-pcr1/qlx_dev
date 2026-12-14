// PATCH map fixture blocks and right-click (AC, Dec 14): each fixture's footprint reads as one bar in its type's
// colour, with the channel on the first cell and the parameter on the others; the map and the list have menus whose
// items are all also buttons or a click.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const js = fs.readFileSync('public/look/setup.js', 'utf8');
const css = fs.readFileSync('public/look/look.css', 'utf8');

test('patch blocks: parameter tags', () => {
  const src = js.match(/const PARAM_TAG = \{[\s\S]*?\};\n  const paramTag = [^\n]+/)[0];
  const ctx = { U: s => String(s ?? '').toUpperCase() };
  vm.runInNewContext(`${src}; this.paramTag = paramTag;`, ctx);
  const t = ctx.paramTag;
  assert.deepEqual(['intensity', 'Red', 'green', 'blue', 'white', 'cct', 'tint', 'strobe'].map(t), ['I', 'R', 'G', 'B', 'W', 'K', 'T', 'ST']);
  assert.equal(t('mint'), 'MI', 'unknown parameter: first two letters');
  assert.equal(t(''), '?');
});

test('patch blocks: cells, legend and styles', () => {
  assert.match(js, /cls \+= ' fx' \+ \(first \? ' fx-first' : ''\) \+ \(last \? ' fx-last' : ''\)/);
  assert.match(js, /style = `--fx-h:\$\{hueOf\(F\.profile\)\}`/);
  assert.match(js, /h\('span', \{ class: first \? 'ft id' : 'ft' \}, first \? U\(id\) : tag\)/);
  assert.match(js, /if \(fine\) return paramTag\(fine\.param\) \+ '\+'/, '16-bit fine half marked +');
  assert.match(js, /class: 'patch-legend'/);
  assert.match(js, /h\('div', \{ class: 'pmap' \}, rows, grid\),\n\s+legend,/);
  assert.match(css, /\.patch-map \.address\.fx\{[^}]*hsl\(var\(--fx-h\)/);
  assert.match(css, /\.patch-map \.address\.fx:not\(\.fx-last\):not\(\.fx-rowend\)\{margin-right:-2px/);
  assert.match(css, /\.patch-legend \.lg i\{/);
});

test('patch right-click: map and list menus, each item also a button or a click', () => {
  assert.match(js, /Q\.contextMenu\(\(\) => \(menuCell \? cellActs\(menuCell\) : \[\]\)\)/, 'one menu for the map');
  assert.match(js, /\.\.\.Q\.contextMenu\(\(\) => fixtureActs\(id\)\),\n\s+class: 'rowtap'/, 'list rows');
  for (const label of ['SELECT CHANNEL', 'NEW FIXTURE AT', 'PROFILE REPORT…', 'DELETE ', 'PATCH A CHANNEL HERE…']) assert.ok(js.includes(`label: \`${label}`) || js.includes(`label: '${label}`), label);
  // The same acts on screen: NEW, DELETE, PROFILE REPORT… and the PATCH box.
  assert.match(js, /\}, 'NEW'\)\)/);
  assert.match(js, /onclick: del \}, 'DELETE'\)/);
  assert.match(js, /'PROFILE REPORT…'\)\)/);
  assert.match(js, /const patchBtn = h\('button', \{ class: 'on' \}, 'PATCH'\)/);
  assert.match(js, /if \(id === pick && delOpen\) return delOpen\(\)/, 'deleting the open fixture drops its draft');
});
