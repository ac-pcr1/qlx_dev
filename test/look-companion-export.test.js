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
import { companionPageExport, companionDeckExport, companionPollExport, gridPos, dialPos, litVar, COMPANION_FILE_VERSION, KEY_HEADER, URL_VAR, PAIR_VARS, PAIR_MISS_LIMIT } from '../src/look/companion-export.js';
import { startLookServer } from '../src/look/server.js';

const sample = () => JSON.parse(fs.readFileSync('test/fixtures/sample-show.qlx.json', 'utf8'));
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
  for (const [g, list] of Object.entries(e.children || {})) list.forEach((c, i) => checkEntity(c, instances, ids, `${where} ${g}[${i}]`));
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
  assert.equal(first.steps[0].action_sets.down[0].options.url.value, `/api/deck/press?deck=pcr&page=0&key=0&do=look&id=${encodeURIComponent(d.pages[0].keys[0].id)}`);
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

// ---- pair: the files follow whichever copy is up ----

// Companion's expression rules that the pair trigger leans on (@companion-app/expressions 1.1.1, as locked by
// Companion v5.1.4, src/ExpressionResolve.ts): member access on null/undefined/'' gives undefined, == is loose,
// < compares Number()s, ?: and ?? as in JavaScript. $(a:b) is a variable. Enough to run the trigger's logic here.
function evalCompanion(expr, vars, current) {
  const js = expr.replace(/\$\(([a-z_]+:[a-z_]+)\)\["([a-z_]+)"\]/g, 'M(V("$1"),"$2")').replace(/\$\(([a-z_]+:[a-z_]+)\)/g, 'V("$1")');
  assert.doesNotMatch(js, /\$\(/, 'every variable reference understood');
  const V = id => (id === 'this:current' ? current : id.startsWith('custom:') ? vars[id.slice(7)] : undefined);
  const M = (o, k) => (o == null ? o : Object.prototype.propertyIsEnumerable.call(Object(o), k) ? o[k] : undefined);
  return Function('V', 'M', `return (${js});`)(V, M); // every < here has a number on the right: JS coerces as Number()
}

const PAIR = { A: 'http://10.0.0.11:8080', B: 'http://10.0.0.12:8080' };
const pairDeck = () => {
  const show = sample();
  return { show, d: { name: 'PCR', model: 'mk2', pages: [{ name: 'P1', keys: { 0: { do: 'look', id: 'day' }, 1: { do: 'handover' }, 2: { do: 'pair' } } }], dials: [] } };
};

test('pair: keys and dials go to $(custom:qlx_url); HAND OVER and PAIR keys; variables in the ALL PAGES file', () => {
  const { show, d } = pairDeck();
  const f = JSON.parse(JSON.stringify(companionDeckExport(show, 'pcr', d, { base: PAIR.A, pair: PAIR })));
  const page = f.pages['1'];
  checkPageFile({ type: 'page', version: f.version, companionBuild: f.companionBuild, oldPageNumber: 1, page, instances: f.instances }, 'mk2');
  const [look, handover, pairKey] = [0, 1, 2].map(k => { const p = gridPos('mk2', k); return page.controls[p.row][p.column]; });
  assert.equal(look.steps['0'].action_sets.down[0].options.url.value, `$(custom:${URL_VAR})/api/deck/press?deck=pcr&page=0&key=0&do=look&id=day`);
  assert.equal(look.steps['0'].action_sets.up[0].options.url.value, `$(custom:${URL_VAR})/api/companion`);
  assert.equal(handover.style.text, 'HAND OVER');
  assert.equal(handover.steps['0'].action_sets.down[0].options.url.value, `$(custom:${URL_VAR})/api/deck/press?deck=pcr&page=0&key=1`);
  assert.match(handover.feedbacks[0].options.expression.value, /"pair_armed"\] == 1/);
  assert.equal(pairKey.style.textExpression, true);
  assert.match(pairKey.style.text, /^\$\(custom:qlx\)\["pair_text"\] \?\? "PAIR"$/);
  assert.equal(pairKey.feedbacks.length, 2, 'green both up, red one down');
  assert.equal(f.instances.qlx.config.prefix, PAIR.A, 'empty qlx_url: relative, the exporting copy');
  for (const v of [URL_VAR, ...Object.values(PAIR_VARS.A), ...Object.values(PAIR_VARS.B)]) assert.ok(f.custom_variables[v], `custom variable ${v}`);
  assert.equal(f.custom_variables[PAIR_VARS.A.url].defaultValue, PAIR.A);
  assert.equal(f.custom_variables[PAIR_VARS.B.url].defaultValue, PAIR.B);
  // Unpaired files are unchanged: relative URLs, no pair variables.
  const one = companionDeckExport(show, 'pcr', d, { base: PAIR.A });
  assert.equal(one.pages['1'].controls[0][0].steps['0'].action_sets.down[0].options.url.value, '/api/deck/press?deck=pcr&page=0&key=0&do=look&id=day');
  assert.equal(one.custom_variables[URL_VAR], undefined);
});

test('pair: tally trigger polls both copies and routes to the leader that answers, else any copy that answers', () => {
  const f = JSON.parse(JSON.stringify(companionPollExport({ base: PAIR.B, pair: PAIR, id: (() => { let n = 0; return () => `id${n++}`; })() })));
  const [t] = Object.values(f.triggers);
  const ids = new Set();
  t.actions.forEach((e, i) => checkEntity(e, f.instances, ids, `action ${i}`));
  const [group, getA, getB, getRouted] = t.actions;
  assert.equal(group.definitionId, 'action_group');
  assert.equal(group.options.execution_mode.value, 'sequential', 'miss counters before the route, in order');
  assert.equal(getA.options.url.value, `$(custom:${PAIR_VARS.A.url})/api/companion`); assert.equal(getA.options.jsonResultDataVariable.value, PAIR_VARS.A.state);
  assert.equal(getB.options.url.value, `$(custom:${PAIR_VARS.B.url})/api/companion`); assert.equal(getB.options.jsonResultDataVariable.value, PAIR_VARS.B.state);
  assert.equal(getRouted.options.url.value, `$(custom:${URL_VAR})/api/companion`); assert.equal(getRouted.options.jsonResultDataVariable.value, 'qlx');
  const steps = group.children.default;
  for (const s of steps) {
    assert.equal(s.definitionId, 'custom_variable_set_value');
    assert.equal(s.options.create.value, true, 'a trigger-only import creates its variables');
    assert.equal(s.options.value.isExpression, true);
  }

  // Run the trigger tick by tick against two simulated copies (no variables at first: trigger file only).
  const vars = {}, copies = { A: { up: true, lead: 1, n: 0 }, B: { up: true, lead: 0, n: 0 } };
  const tick = () => {
    for (const s of steps) vars[s.options.name.value] = evalCompanion(s.options.value.value, vars, vars[s.options.name.value]);
    for (const L of ['A', 'B']) if (copies[L].up) vars[PAIR_VARS[L].state] = { pair_n: ++copies[L].n, pair_lead: copies[L].lead };
    return vars[URL_VAR];
  };
  assert.equal(tick(), '', 'nothing heard yet: relative URLs (Base URL)');
  assert.equal(tick(), PAIR.A, 'A leads');
  assert.equal(vars[PAIR_VARS.A.url], PAIR.A); assert.equal(vars[PAIR_VARS.B.url], PAIR.B);
  // A's cable pulled: no answer, no error. B takes the lead 1.5 s later.
  copies.A.up = false;
  const seen = [];
  for (let i = 0; i < PAIR_MISS_LIMIT + 2; i++) { if (i === 1) copies.B.lead = 1; seen.push(tick()); }
  assert.equal(seen.at(-1), PAIR.B, 'keys move to B');
  assert.ok(seen.indexOf(PAIR.B) <= PAIR_MISS_LIMIT + 1, `moved within ${PAIR_MISS_LIMIT + 1} s: ${seen}`);
  // A back as follower: keys stay on the leader (B). HAND OVER: back to A.
  copies.A.up = true; copies.A.lead = 0; tick(); assert.equal(tick(), PAIR.B);
  copies.A.lead = 1; copies.B.lead = 0; tick(); assert.equal(tick(), PAIR.A);
  // The leader answers Companion but B (follower) does not: still A. Then A down while B is up and following
  // (B not yet leading): any copy that answers, since a follower passes presses to the leader.
  copies.B.up = false; tick(); tick(); assert.equal(tick(), PAIR.A);
  copies.B.up = true; copies.A.up = false; for (let i = 0; i < 4; i++) tick();
  assert.equal(vars[URL_VAR], PAIR.B);
  // Both down: stays where it was.
  copies.B.up = false; for (let i = 0; i < 4; i++) tick();
  assert.equal(vars[URL_VAR], PAIR.B);
  // An address edited in Companion is kept.
  vars[PAIR_VARS.B.url] = 'http://192.168.1.12:8080'; tick();
  assert.equal(vars[PAIR_VARS.B.url], 'http://192.168.1.12:8080');
});

test('server: a paired copy exports both copies; pair=0 and peer= override; /api/companion has the pair', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-cx-pair-'));
  const doc = sample();
  doc.decks = { pcr: pairDeck().d };
  const showPath = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showPath, JSON.stringify(doc));
  fs.writeFileSync(path.join(tmp, 'show.pair.json'), JSON.stringify({ enabled: true, node: 'B', peer: '127.0.0.1:9', key: 'k'.repeat(24) }));
  const s = await startLookServer({ show: showPath, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  const get = async p => (await fetch(`http://127.0.0.1:${s.port}${p}`)).json();
  try {
    const base = `http://127.0.0.1:${s.port}`;
    const all = await get('/api/deck/companion-export-all?deck=pcr');
    assert.equal(all.custom_variables[PAIR_VARS.B.url].defaultValue, base, 'this copy is B');
    assert.equal(all.custom_variables[PAIR_VARS.A.url].defaultValue, 'http://127.0.0.1:9');
    const peer = await get('/api/deck/companion-export-all?deck=pcr&peer=10.0.0.11');
    assert.equal(peer.custom_variables[PAIR_VARS.A.url].defaultValue, 'http://10.0.0.11:8080');
    const single = await get('/api/deck/companion-export?deck=pcr&page=0&pair=0');
    assert.equal(single.page.controls[0][0].steps['0'].action_sets.down[0].options.url.value, '/api/deck/press?deck=pcr&page=0&key=0&do=look&id=day');
    const poll = await fetch(`${base}/api/deck/companion-poll`);
    assert.match(poll.headers.get('content-disposition') || '', /qlx-tally-poll-pair/);
    const v = await get('/api/companion');
    for (const k of ['pair_n', 'pair_on', 'pair_node', 'pair_role', 'pair_lead', 'pair_leader', 'pair_peer_ok', 'pair_term', 'pair_armed', 'pair_text']) assert.ok(k in v, k);
    assert.equal(v.pair_on, 1); assert.equal(v.pair_node, 'B'); assert.equal(v.pair_peer_ok, 0);
    assert.ok((await get('/api/companion')).pair_n > v.pair_n, 'pair_n moves on every answer');
  } finally { await s.close(); }
});
