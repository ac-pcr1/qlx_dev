// Companion import files from QLX decks, checked against the Companion v5.1.4 import schema
// (shared-lib/lib/Model/ExportModel.ts, ButtonStyleProperties, EntityModel; upgrade chain in companion/lib/Data/Upgrade.ts)
// and the generic-http module's GET action (companion-module-generic-http v3.2.0, src/index.js + src/fields.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadShow } from '../src/look/show.js';
import { MODELS, autoFill, autoFillDeck } from '../src/look/deck.js';
import { companionPageExport, companionDeckExport, companionPollExport, gridPos, dialPos, litVar, COMPANION_FILE_VERSION, KEY_HEADER } from '../src/look/companion-export.js';
import { startLookServer } from '../src/look/server.js';

const sample = () => JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
const COMPANION_5_1_4_VERSION = 17; // targetVersion in Companion v5.1.4 (16 upgrade steps + 1)
const GET_OPTIONS = ['url', 'header', 'jsonResultDataVariable', 'result_stringify', 'statusCodeVariable'];
const STYLE_KEYS = ['text', 'textExpression', 'size', 'alignment', 'pngalignment', 'color', 'bgcolor', 'show_topbar', 'png64'];
const isExprOrValue = v => v && typeof v === 'object' && typeof v.isExpression === 'boolean' && 'value' in v;

// Every entity: the shape Companion's import and its v12 -> v17 upgrades read.
function checkEntity(e, instances, ids, where) {
  assert.equal(typeof e.id, 'string', `${where}: id`);
  assert.ok(!ids.has(e.id), `${where}: id ${e.id} is unique`); ids.add(e.id);
  assert.ok(['action', 'feedback'].includes(e.type), `${where}: type`);
  assert.equal(typeof e.definitionId, 'string');
  assert.ok(e.connectionId === 'internal' || instances[e.connectionId], `${where}: connection ${e.connectionId} is in instances`);
  for (const [k, v] of Object.entries(e.options)) assert.ok(isExprOrValue(v), `${where}: option ${k} is { isExpression, value }`);
  if (e.connectionId !== 'internal') {
    assert.equal(e.definitionId, 'get', `${where}: generic-http GET`);
    assert.deepEqual(Object.keys(e.options).sort(), [...GET_OPTIONS].sort(), `${where}: GET options`);
    assert.equal(typeof e.upgradeIndex, 'number');
  }
  if (e.type === 'feedback') {
    assert.equal(e.definitionId, 'check_expression');
    assert.ok(isExprOrValue(e.isInverted));
    assert.equal(typeof e.style.bgcolor, 'number');
  }
}

function checkPageFile(f, model) {
  assert.equal(f.type, 'page');
  assert.ok(Number.isInteger(f.version) && f.version >= 6 && f.version <= COMPANION_5_1_4_VERSION, 'a version Companion 5.1.4 upgrades from');
  assert.equal(f.version, COMPANION_FILE_VERSION);
  assert.equal(typeof f.companionBuild, 'string');
  assert.ok(Number.isInteger(f.oldPageNumber) && f.oldPageNumber >= 1);
  assert.equal(typeof f.page.name, 'string');
  const g = f.page.gridSize;
  for (const k of ['minColumn', 'maxColumn', 'minRow', 'maxRow']) assert.ok(Number.isInteger(g[k]), `gridSize.${k}`);
  const http = f.instances.qlx;
  assert.equal(http.moduleId, 'generic-http');
  assert.equal(http.label, 'qlx');
  assert.equal(typeof http.config.prefix, 'string');
  assert.ok(Number.isInteger(http.lastUpgradeIndex));
  const ids = new Set();
  let n = 0;
  for (const [row, cols] of Object.entries(f.page.controls)) for (const [col, c] of Object.entries(cols)) {
    n++;
    const where = `${model} ${row}/${col}`;
    assert.ok(Number(row) >= g.minRow && Number(row) <= g.maxRow && Number(col) >= g.minColumn && Number(col) <= g.maxColumn, `${where}: inside gridSize`);
    assert.equal(c.type, 'button', `${where}: a Companion 4.3 "button" (5.x converts it to button-layered)`);
    assert.deepEqual(Object.keys(c.style).sort(), [...STYLE_KEYS].sort(), `${where}: ButtonStyleProperties`);
    assert.equal(typeof c.style.color, 'number'); assert.equal(typeof c.style.bgcolor, 'number');
    assert.equal(c.options.stepProgression, 'auto');
    assert.equal(typeof c.options.rotaryActions, 'boolean');
    assert.deepEqual(c.localVariables, []);
    assert.deepEqual(c.steps['0'].options, { runWhileHeld: [] });
    const sets = c.steps['0'].action_sets;
    for (const set of ['down', 'up']) assert.ok(Array.isArray(sets[set]), `${where}: action set ${set}`);
    if (c.options.rotaryActions) for (const set of ['rotate_left', 'rotate_right']) assert.ok(Array.isArray(sets[set]));
    for (const [s, list] of Object.entries(sets)) list.forEach((e, i) => checkEntity(e, f.instances, ids, `${where} ${s}[${i}]`));
    c.feedbacks.forEach((e, i) => checkEntity(e, f.instances, ids, `${where} feedback ${i}`));
  }
  return n;
}

const deckFor = (show, model) => {
  const sp = Object.keys(show.spaces)[0];
  const pages = autoFill(show, sp, model);
  if (pages.length < 2) { pages.push({ name: 'B', keys: { 0: { do: 'page', page: 0 } } }); pages[0].keys[1] = { do: 'page', page: 1 }; }
  return { name: 'PCR', model, dials: Array.from({ length: MODELS[model].dials }, () => sp), pages };
};

test('page files: Companion 5.1.4 page export schema, every model', () => {
  const show = loadShow(sample()).show;
  for (const model of Object.keys(MODELS)) {
    const d = deckFor(show, model);
    d.pages.forEach((p, n) => {
      const f = JSON.parse(JSON.stringify(companionPageExport(show, 'pcr', d, n, { base: 'http://10.0.0.20:8080/' })));
      const keys = Object.keys(p.keys).length;
      const dials = d.dials.filter(Boolean).length;
      assert.equal(checkPageFile(f, model), keys + dials, `${model} page ${n + 1}: one control per key and dial`);
      assert.equal(f.instances.qlx.config.prefix, 'http://10.0.0.20:8080');
    });
  }
});

test('page files: where keys and dials land, what they send, how they light', () => {
  const show = loadShow(sample()).show;
  assert.deepEqual(gridPos('studio', 0), { row: 0, column: 1 });
  assert.deepEqual(gridPos('studio', 31), { row: 1, column: 16 });
  assert.deepEqual(dialPos('studio', 0), { row: 0, column: 0 });
  assert.deepEqual(dialPos('studio', 1), { row: 0, column: 17 });
  assert.deepEqual(dialPos('plus', 3), { row: 3, column: 3 });
  assert.deepEqual(gridPos('xl', 9), { row: 1, column: 1 });
  assert.equal(dialPos('xl', 0), null);

  const d = deckFor(show, 'studio');
  d.pages[0].keys[0].color = '#203040';
  const f = companionPageExport(show, 'pcr', d, 0, { base: 'http://10.0.0.20:8080' });
  const first = f.page.controls[0][1];
  assert.equal(first.style.bgcolor, 0x203040);
  assert.equal(first.steps[0].action_sets.down[0].options.url.value, '/api/deck/press?deck=pcr&page=0&key=0');
  assert.equal(first.steps[0].action_sets.up[0].options.url.value, '/api/companion', 'release re-reads the tally');
  assert.equal(first.steps[0].action_sets.up[0].options.jsonResultDataVariable.value, 'qlx');
  assert.equal(first.steps[0].action_sets.up[0].options.result_stringify.value, false, 'stored as an object');
  assert.equal(first.feedbacks[0].options.expression.value, `$(custom:qlx)[${JSON.stringify(litVar(d.pages[0].keys[0]))}] == 1`);
  // page key: relative to the Companion page the file is imported into
  const pg = Object.values(f.page.controls).flatMap(r => Object.values(r)).find(c => c.steps[0].action_sets.down[0]?.definitionId === 'set_page');
  assert.ok(pg, 'a page key');
  assert.deepEqual(pg.steps[0].action_sets.down[0].options.page, { isExpression: true, value: '$(this:page) + 1' });
  assert.deepEqual(pg.steps[0].action_sets.down[0].options.surfaceId, { isExpression: false, value: 'self' });
  // dials: turn steps, push takes
  const dial = f.page.controls[0][0];
  assert.equal(dial.options.rotaryActions, true);
  assert.equal(dial.steps[0].action_sets.rotate_left[0].options.url.value, '/api/deck/dial?deck=pcr&dial=0&step=-1');
  assert.equal(dial.steps[0].action_sets.rotate_right[0].options.url.value, '/api/deck/dial?deck=pcr&dial=0&step=1');
  assert.equal(dial.steps[0].action_sets.down[0].options.url.value, '/api/deck/dial?deck=pcr&dial=0&push=1');
  assert.ok(f.page.controls[0][17], 'right dial');
});

test('key header: only on request, and only as a Companion variable', () => {
  const show = loadShow(sample()).show, d = deckFor(show, 'mk2');
  const plain = JSON.stringify(companionPageExport(show, 'pcr', d, 0, {}));
  assert.ok(!plain.includes(KEY_HEADER));
  const keyed = companionPageExport(show, 'pcr', d, 0, { key: true });
  const gets = Object.values(keyed.page.controls).flatMap(r => Object.values(r)).flatMap(c => Object.values(c.steps[0].action_sets).flat()).filter(e => e.definitionId === 'get');
  assert.ok(gets.length);
  for (const g of gets) assert.deepEqual(JSON.parse(g.options.header.value), { [KEY_HEADER]: '$(custom:qlx_key)' });
  const poll = companionPollExport({ key: true });
  assert.deepEqual(JSON.parse(Object.values(poll.triggers)[0].actions[0].options.header.value), { [KEY_HEADER]: '$(custom:qlx_key)' });
});

test('tally trigger: Companion trigger list export', () => {
  const f = JSON.parse(JSON.stringify(companionPollExport({ base: 'https://qlx.example/' })));
  assert.equal(f.type, 'trigger_list');
  assert.equal(f.version, COMPANION_FILE_VERSION);
  assert.equal(f.instances.qlx.config.prefix, 'https://qlx.example');
  const [t] = Object.values(f.triggers);
  assert.equal(t.type, 'trigger');
  assert.equal(t.options.enabled, true);
  assert.equal(typeof t.options.name, 'string');
  assert.ok(Number.isInteger(t.options.sortOrder));
  assert.deepEqual(t.condition, []);
  assert.deepEqual(t.localVariables, []);
  assert.equal(t.events[0].type, 'interval');
  assert.ok(t.events[0].options.seconds >= 1, 'Companion: interval at least 1 s');
  const ids = new Set();
  t.actions.forEach((e, i) => checkEntity(e, f.instances, ids, `action ${i}`));
  assert.equal(t.actions[0].options.url.value, '/api/companion');
  assert.equal(t.actions[0].options.jsonResultDataVariable.value, 'qlx');
});

test('server: EXPORT COMPANION downloads, and lit variables exist in /api/companion', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-cx-'));
  const doc = sample();
  doc.decks = { pcr: { name: 'PCR', model: 'plus', dials: ['interview'], pages: [
    { name: 'A', keys: { 0: { do: 'look', id: 'night' }, 1: { do: 'overlay', id: 'bg-red' }, 2: { do: 'page', page: 1 }, 3: { do: 'onair', space: 'interview' } } },
    { name: 'B', keys: { 0: { do: 'release', space: 'interview' } } }] } };
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showFile, JSON.stringify(doc));
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  try {
    const at = `http://127.0.0.1:${s.port}`;
    const r = await fetch(`${at}/api/deck/companion-export?deck=pcr&page=0`);
    assert.match(r.headers.get('content-disposition'), /filename="qlx-pcr-p1-a\.companionconfig"/);
    const f = await r.json();
    checkPageFile(f, 'plus');
    assert.equal(f.instances.qlx.config.prefix, at, 'Base URL from the request');
    const vars = await (await fetch(`${at}/api/companion`)).json();
    for (const c of Object.values(f.page.controls).flatMap(x => Object.values(x))) for (const fb of c.feedbacks) {
      const name = JSON.parse(fb.options.expression.value.match(/\[(".*")\]/)[1]);
      assert.ok(name in vars, `/api/companion has ${name}`);
    }
    // press through the URL a key sends
    const press = f.page.controls[0][0].steps[0].action_sets.down[0].options.url.value;
    assert.equal((await (await fetch(at + press)).json()).ok, true);
    assert.equal(s.engine.status().interview.look, 'night');
    const fwd = await fetch(`${at}/api/deck/companion-export?deck=pcr&page=1`, { headers: { 'x-forwarded-proto': 'https' } });
    assert.match((await fwd.json()).instances.qlx.config.prefix, /^https:\/\//);
    assert.equal((await (await fetch(`${at}/api/deck/companion-export?deck=pcr&page=5`)).json()).ok, false);
    assert.equal((await (await fetch(`${at}/api/deck/companion-export?deck=nope`)).json()).ok, false);
    const poll = await fetch(`${at}/api/deck/companion-poll?base=http://10.0.0.20:8080`);
    assert.match(poll.headers.get('content-disposition'), /qlx-tally-poll\.companionconfig/);
    assert.equal((await poll.json()).instances.qlx.config.prefix, 'http://10.0.0.20:8080');
  } finally { await s.close(); }
});

// A 'full' file as Companion 5.1.4's import reads it (ExportFullv6; ImportExport/Controller.ts + Import.ts importFull):
// pages keyed by Companion page number, triggers, custom_variables, instances. No surfaces or settings, so a Full
// Import never touches them.
const CUSTOM_VAR_KEYS = ['defaultValue', 'description', 'persistCurrentValue', 'sortOrder'];
function checkFullFile(f, model) {
  assert.equal(f.type, 'full');
  assert.equal(f.version, COMPANION_FILE_VERSION);
  assert.equal(typeof f.companionBuild, 'string');
  for (const k of ['surfaces', 'surfaceGroups', 'surfaceInstances', 'surfacesRemote', 'expressionVariables', 'imageLibrary', 'userconfig']) assert.ok(!(k in f), `no ${k}`);
  let controls = 0;
  const ids = new Set();
  for (const [num, page] of Object.entries(f.pages)) {
    assert.ok(Number.isInteger(Number(num)) && Number(num) >= 1, 'pages keyed by Companion page number');
    controls += checkPageFile({ version: f.version, type: 'page', companionBuild: f.companionBuild, page, instances: f.instances, oldPageNumber: Number(num) }, model);
    for (const c of Object.values(page.controls).flatMap(r => Object.values(r)))
      for (const e of [...Object.values(c.steps[0].action_sets).flat(), ...c.feedbacks]) { assert.ok(!ids.has(e.id), 'ids unique across pages'); ids.add(e.id); }
  }
  for (const [name, v] of Object.entries(f.custom_variables)) {
    assert.match(name, /^[\w-]+$/);
    assert.deepEqual(Object.keys(v).sort(), CUSTOM_VAR_KEYS);
  }
  return controls;
}

test('all pages: one Companion full export, pages consecutive from start', () => {
  const show = loadShow(sample()).show;
  for (const model of Object.keys(MODELS)) {
    const d = deckFor(show, model);
    const f = JSON.parse(JSON.stringify(companionDeckExport(show, 'pcr', d, { base: 'http://10.0.0.20:8080/' })));
    const want = d.pages.reduce((a, p) => a + Object.keys(p.keys).length + d.dials.filter(Boolean).length, 0);
    assert.equal(checkFullFile(f, model), want, `${model}: every key and dial of every page`);
    assert.deepEqual(Object.keys(f.pages).map(Number), d.pages.map((_, n) => n + 1));
    assert.equal(f.instances.qlx.config.prefix, 'http://10.0.0.20:8080');
    assert.deepEqual(Object.keys(f.custom_variables), ['qlx']);
    const [t] = Object.values(f.triggers);
    assert.equal(t.events[0].type, 'interval');
    assert.equal(t.actions[0].options.jsonResultDataVariable.value, 'qlx');
  }
  const d = deckFor(show, 'studio');
  const f = companionDeckExport(show, 'pcr', d, { start: 5 });
  assert.deepEqual(Object.keys(f.pages).map(Number), d.pages.map((_, n) => n + 5));
  // each page's keys still press their own deck page
  let presses = 0;
  for (const [num, page] of Object.entries(f.pages)) for (const c of Object.values(page.controls).flatMap(r => Object.values(r))) {
    const url = c.steps[0].action_sets.down[0]?.options.url?.value || '';
    if (url.startsWith('/api/deck/press')) { presses++; assert.match(url, new RegExp(`&page=${Number(num) - 5}&`)); }
  }
  assert.ok(presses);
  assert.equal(companionDeckExport(show, 'pcr', d, { poll: false }).triggers, undefined);
  assert.throws(() => companionDeckExport(show, 'pcr', { model: 'mk2', pages: [] }), /no pages/);
  // key header: custom variable for it, never a value
  const keyed = companionDeckExport(show, 'pcr', d, { key: true });
  assert.deepEqual(Object.keys(keyed.custom_variables).sort(), ['qlx', 'qlx_key']);
  assert.equal(keyed.custom_variables.qlx_key.defaultValue, '');
  assert.ok(!JSON.stringify(companionDeckExport(show, 'pcr', d, {})).includes(KEY_HEADER));
});

test('server: EXPORT COMPANION · ALL PAGES', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-cxa-'));
  const doc = sample();
  doc.decks = { pcr: { name: 'PCR', model: 'mk2', pages: [
    { name: 'A', keys: { 0: { do: 'look', id: 'night' }, 1: { do: 'page', page: 1 } } },
    { name: 'B', keys: { 0: { do: 'page', page: 0 } } }] }, empty: { name: 'E', model: 'mk2', pages: [] } };
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showFile, JSON.stringify(doc));
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  try {
    const at = `http://127.0.0.1:${s.port}`;
    const r = await fetch(`${at}/api/deck/companion-export-all?deck=pcr`);
    assert.match(r.headers.get('content-disposition'), /filename="qlx-pcr-all-pages\.companionconfig"/);
    const f = await r.json();
    assert.equal(checkFullFile(f, 'mk2'), 3);
    assert.deepEqual(Object.keys(f.pages), ['1', '2']);
    assert.equal(f.instances.qlx.config.prefix, at);
    const back = f.pages[2].controls[0][0].steps[0].action_sets.down[0];
    assert.deepEqual(back.options.page, { isExpression: true, value: '$(this:page) - 1' });
    const at3 = await (await fetch(`${at}/api/deck/companion-export-all?deck=pcr&start=3&key=1`)).json();
    assert.deepEqual(Object.keys(at3.pages), ['3', '4']);
    assert.ok('qlx_key' in at3.custom_variables);
    assert.equal((await (await fetch(`${at}/api/deck/companion-export-all?deck=pcr&start=0`)).json()).ok, false);
    assert.equal((await (await fetch(`${at}/api/deck/companion-export-all?deck=empty`)).json()).ok, false);
    assert.equal((await (await fetch(`${at}/api/deck/companion-export-all?deck=nope`)).json()).ok, false);
  } finally { await s.close(); }
});

test('MAIN + SPACES: MAIN keys jump back to the first page, in page and all-pages files', () => {
  const show = loadShow(sample()).show;
  const r = autoFillDeck(show, 'mk2');
  const d = { name: 'PCR', model: 'mk2', pages: r.pages };
  const n = r.plan[1].first;
  assert.ok(n > 0);
  const jump = c => c.steps[0].action_sets.down[0].options.page;
  const one = companionPageExport(show, 'pcr', d, n, {});
  assert.equal(one.page.controls[1][4].style.text, 'MAIN', 'key 9 on a 3 x 5: row 1, column 4');
  assert.deepEqual(jump(one.page.controls[1][4]), { isExpression: true, value: `$(this:page) - ${n}` });
  const all = companionDeckExport(show, 'pcr', d, { start: 4 });
  assert.deepEqual(jump(all.pages[4 + n].controls[1][4]), { isExpression: true, value: `$(this:page) - ${n}` });
  assert.ok(!Object.values(all.pages[4].controls).flatMap(x => Object.values(x)).some(c => c.style.text === 'MAIN'));
});
