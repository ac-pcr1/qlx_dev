// QLX Stream Decks: layouts in the show (checked), AUTO FILL, key presses as Companion sends them, live tally,
// dials, and the Companion build sheet.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MODELS, autoFill, autoFillPage, autoFillOne, autoFillDeck, autoFillDeckInto, rankSpaces, moveKey, DECK_MAX_PAGES, keyLive, keyCommand, keyLabel, companionSheet } from '../src/look/deck.js';
import { loadShow } from '../src/look/show.js';
import { startLookServer } from '../src/look/server.js';

const sample = () => JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));

test('show file: decks are checked (model, keys on the deck, what each key names)', () => {
  const doc = sample();
  doc.decks = { pcr: { name: 'PCR', model: 'mk2', pages: [{ name: 'A', keys: { 0: { do: 'look', id: 'day' }, 1: { do: 'overlay', id: 'bg-red' }, 2: { do: 'page', page: 0 }, 14: { do: 'onair', space: 'interview' } } }] } };
  assert.deepEqual(loadShow(doc).errors, []);
  doc.decks.pcr.pages[0].keys[15] = { do: 'look', id: 'day' };
  doc.decks.pcr.pages[0].keys[3] = { do: 'look', id: 'nope' };
  doc.decks.pcr.pages[0].keys[4] = { do: 'page', page: 3 };
  doc.decks.pcr.pages[0].keys[5] = { do: 'fly' };
  doc.decks.bad = { model: 'huge' };
  const errs = loadShow(doc).errors.join('\n');
  for (const want of [/key 16: no such key/, /no look "nope"/, /no page 4/, /"do" must be one of/, /Deck bad: model/]) assert.match(errs, want);
});

test('AUTO FILL: a space laid out like the Dec 5 deck, paging when it does not fit', () => {
  const show = loadShow(sample()).show;
  const studio = autoFill(show, 'interview', 'studio');
  assert.equal(studio.length, 1);
  const keys = studio[0].keys, n = MODELS.studio.cols * MODELS.studio.rows;
  assert.deepEqual([keys[n - 3].do, keys[n - 2].do, keys[n - 1].do], ['release', 'onair', 'blackout']);
  assert.equal(keys[0].do, 'look');
  const mini = autoFill(show, 'interview', 'mini');
  assert.ok(mini.length > 1, 'a Mini needs more pages');
  assert.equal(mini[0].keys[4].do, 'page');
  assert.deepEqual(loadShow({ ...sample(), decks: { m: { model: 'mini', pages: mini } } }).errors, []);
});

test('AUTO FILL in the editor: replaces the selected page only, other pages kept', () => {
  const show = loadShow(sample()).show;
  const pages = [
    { name: 'MAIN', keys: { 0: { do: 'page', page: 1 }, 1: { do: 'page', page: 2 } } },
    { name: 'SUB A', keys: { 0: { do: 'look', id: 'day' }, 1: { do: 'page', page: 0 } } },
    { name: 'SUB B', keys: { 0: { do: 'look', id: 'night' }, 1: { do: 'page', page: 0 } } }];
  const before = JSON.stringify(pages);
  const { pages: out, added } = autoFillPage(pages, 0, show, 'interview', 'studio');
  assert.equal(JSON.stringify(pages), before, 'input not changed');
  assert.equal(added, 0);
  assert.equal(out.length, 3);
  assert.equal(out[0].name, 'MAIN', 'a named page keeps its name');
  assert.deepEqual(out[0].keys, autoFill(show, 'interview', 'studio')[0].keys);
  assert.deepEqual(out.slice(1), pages.slice(1), 'sub pages untouched');
  // filling a sub page leaves MAIN and the other sub page alone
  const b = autoFillPage(pages, 2, show, 'interview', 'studio').pages;
  assert.deepEqual(b.slice(0, 2), pages.slice(0, 2));
});

test('AUTO FILL in the editor: overflow inserts pages after the selected one; page keys follow', () => {
  const show = loadShow(sample()).show;
  const fill = autoFill(show, 'interview', 'mini');
  assert.ok(fill.length > 1);
  const pages = [
    { name: 'MAIN', keys: { 0: { do: 'page', page: 1 }, 1: { do: 'page', page: 2 } } },
    { name: 'PAGE 2', keys: { 0: { do: 'look', id: 'day' } } },
    { name: 'SUB B', keys: { 0: { do: 'look', id: 'night' }, 1: { do: 'page', page: 0 }, 2: { do: 'page', page: 1 } } }];
  const { pages: out, added } = autoFillPage(pages, 1, show, 'interview', 'mini');
  assert.equal(added, fill.length - 1);
  assert.equal(out.length, pages.length + added);
  assert.equal(out[1].name, fill[0].name, 'a default "PAGE n" name takes the space name');
  assert.deepEqual(out[0].keys, { 0: { do: 'page', page: 1 }, 1: { do: 'page', page: 2 + added } }, 'MAIN still reaches SUB B');
  const subB = out[2 + added];
  assert.equal(subB.name, 'SUB B');
  assert.deepEqual(subB.keys[1], { do: 'page', page: 0 });
  assert.deepEqual(subB.keys[2], { do: 'page', page: 1 }, 'key to the filled page still points at it');
  const n = MODELS.mini.cols * MODELS.mini.rows, pk = n - 2; // mini: ALL OFF only, then the MORE/BACK key before it
  for (let q = 0; q <= added; q++) assert.equal(out[1 + q].keys[pk].page, 1 + ((q + 1) % fill.length), `fill page ${q + 1} MORE/BACK stays inside the fill`);
  assert.deepEqual(loadShow({ ...sample(), decks: { m: { model: 'mini', pages: out } } }).errors, []);
});

test('AUTO FILL ONE PAGE: looks + ALL OFF, ON AIR, BLACKOUT on the selected page, no overlays/FX, no pages added', () => {
  const show = loadShow(sample()).show;
  const looks = Object.entries(show.looks).filter(([, o]) => o.space === 'interview').map(([id]) => id);
  const pages = [{ name: 'MAIN', keys: { 0: { do: 'page', page: 1 } } }, { name: 'SUB', keys: { 0: { do: 'page', page: 0 } } }];
  const r = autoFillPage(pages, 0, show, 'interview', 'studio', { onePage: true });
  assert.equal(r.added, 0);
  assert.equal(r.pages.length, 2);
  assert.deepEqual(r.pages[1], pages[1]);
  const keys = Object.values(r.pages[0].keys);
  assert.ok(keys.every(k => ['look', 'release', 'onair', 'blackout'].includes(k.do)), 'no overlays, FX or page keys');
  assert.equal(keys.filter(k => k.do === 'look').length, Math.min(looks.length, 29));
  const n = MODELS.studio.cols * MODELS.studio.rows;
  assert.deepEqual([r.pages[0].keys[n - 3].do, r.pages[0].keys[n - 2].do, r.pages[0].keys[n - 1].do], ['release', 'onair', 'blackout']);
  // a Mini: 5 look keys + ALL OFF; the rest are counted as left out
  const mini = autoFillOne(show, 'interview', 'mini');
  assert.equal(Object.values(mini.page.keys).filter(k => k.do === 'look').length, Math.min(looks.length, 5));
  assert.equal(mini.left, Math.max(0, looks.length - 5));
  assert.equal(mini.page.keys[5].do, 'release');
  const m = autoFillPage([{ name: 'PAGE 1', keys: {} }], 0, show, 'interview', 'mini', { onePage: true });
  assert.equal(m.pages.length, 1);
  assert.equal(m.left, mini.left);
});

// A main space and six small ones, as a big studio with satellite rooms: 85 looks, 220 overlays, 6 FX in the main
// space; 4 looks each in the others. Generic ids: nothing here is from a real show.
function mainAndSubs() {
  const show = { spaces: { a: { name: 'Room A' }, big: { name: 'Big Room' } }, fixtures: {}, looks: {}, overlays: {}, fx: {} };
  for (let i = 0; i < 85; i++) show.looks[`bl${i}`] = { space: 'big', number: 85 - i };
  for (let i = 0; i < 220; i++) show.overlays[`bo${i}`] = { space: 'big', number: i + 1 };
  for (let i = 0; i < 6; i++) show.fx[`bf${i}`] = { space: 'big', number: i + 1 };
  for (let i = 0; i < 200; i++) show.fixtures[`bx${i}`] = { space: 'big' };
  for (const s of ['b', 'c', 'd', 'e', 'f']) show.spaces[s] = { name: `Room ${s.toUpperCase()}` };
  show.spaces._hidden = { name: 'hidden' };
  for (const s of ['a', 'b', 'c', 'd', 'e', 'f']) { for (let i = 0; i < 4; i++) show.looks[`r${s}l${i}`] = { space: s, number: i + 1 }; show.fixtures[`r${s}x`] = { space: s }; }
  return show;
}
const deckChecks = (pages, model) => { // every key on the deck and every page key inside the deck
  const n = MODELS[model].cols * MODELS[model].rows;
  for (const [p, pg] of pages.entries()) for (const [k, key] of Object.entries(pg.keys)) {
    assert.ok(Number(k) < n, `page ${p + 1} key ${k} on the deck`);
    if (key.do === 'page') assert.ok(key.page >= 0 && key.page < pages.length, `page ${p + 1} key ${k} -> ${key.page}`);
  }
};

test('AUTO FILL DECK: MAIN with a key per space (largest first), each opening that space; ◀ MAIN on every space page', () => {
  const doc = sample(), show = loadShow(doc).show;
  assert.deepEqual(rankSpaces(show), ['interview', 'flash1']);
  const r = autoFillDeck(show, 'mk2');
  assert.equal(r.main, 0);
  assert.equal(r.pages[0].name, 'MAIN');
  assert.deepEqual(r.pages[0].keys, { 0: { do: 'page', page: 1, label: 'INTERVIEW' }, 1: { do: 'page', page: 2, label: 'FLASH 1' } });
  for (const pg of r.pages.slice(1)) assert.deepEqual(pg.keys[0], { do: 'page', page: 0, label: '◀ MAIN' });
  const iv = r.pages[1].keys;
  assert.deepEqual([iv[12].do, iv[13].do, iv[14].do], ['release', 'onair', 'blackout']);
  assert.equal(iv[11].do, 'fxstop', 'FX on the page: STOP ALL FX');
  const kinds = Object.values(iv).filter(k => ['look', 'fx', 'overlay'].includes(k.do)).map(k => k.do);
  assert.deepEqual(kinds, [...kinds].sort((a, b) => ['look', 'fx', 'overlay'].indexOf(a) - ['look', 'fx', 'overlay'].indexOf(b)), 'looks, then FX, then overlays');
  assert.equal(r.left, 0);
  assert.deepEqual(loadShow({ ...doc, decks: { pcr: { name: 'PCR', model: 'mk2', pages: r.pages } } }).errors, []);
});

test('AUTO FILL DECK: main space + six small ones on a 3 x 5 deck; content picked to fit 30 pages', () => {
  const show = mainAndSubs(), r = autoFillDeck(show, 'mk2');
  assert.deepEqual(rankSpaces(show), ['big', 'a', 'b', 'c', 'd', 'e', 'f'], 'most fixtures first, then show order; _ spaces skipped');
  assert.deepEqual(r.include, { look: true, fx: true, overlay: false }, 'overlays dropped: all of them would not fit');
  assert.equal(r.left, 0);
  assert.ok(r.fits && r.pages.length <= DECK_MAX_PAGES);
  deckChecks(r.pages, 'mk2');
  const main = r.pages[0].keys;
  assert.deepEqual(Object.values(main).map(k => k.label), ['BIG ROOM', 'ROOM A', 'ROOM B', 'ROOM C', 'ROOM D', 'ROOM E', 'ROOM F']);
  for (const x of r.plan) assert.equal(main[r.plan.indexOf(x)].page, x.first);
  const big = r.plan[0];
  assert.equal(big.items, 91);
  const bigPages = r.pages.slice(big.first, big.first + big.pages);
  assert.equal(bigPages[0].keys[1].id, 'bl84', 'by library number');
  // MORE/BACK cycles inside the space
  bigPages.forEach((pg, q) => assert.equal(pg.keys[11].page, big.first + (q + 1) % big.pages));
  assert.equal(bigPages[0].name, `BIG ROOM 1/${big.pages}`);
  for (const x of r.plan.slice(1)) { assert.equal(x.pages, 1); assert.equal(r.pages[x.first].name, x.name); }
});

test('AUTO FILL DECK: everything asked for; over 30 pages cuts the largest space from the tail and counts it', () => {
  const show = mainAndSubs(), r = autoFillDeck(show, 'mk2', { include: { look: true, fx: true, overlay: true } });
  assert.equal(r.pages.length, DECK_MAX_PAGES);
  assert.ok(r.fits);
  assert.equal(r.plan[0].left, 85 + 6 + 220 - r.plan[0].items);
  assert.ok(r.left > 0 && r.plan.slice(1).every(x => x.left === 0), 'small spaces untouched');
  const kept = r.pages.slice(1, 1 + r.plan[0].pages).flatMap(pg => Object.values(pg.keys));
  assert.equal(kept.filter(k => k.do === 'look').length, 85, 'looks and FX kept, overlays cut');
  assert.equal(kept.filter(k => k.do === 'fx').length, 6);
  deckChecks(r.pages, 'mk2');
});

test('AUTO FILL DECK: more spaces than keys spill MAIN onto more pages; one space has no MAIN', () => {
  const show = mainAndSubs(), r = autoFillDeck(show, 'mini');
  assert.deepEqual([r.pages[0].name, r.pages[1].name], ['MAIN', 'MAIN 2']);
  assert.deepEqual(r.pages[0].keys[5], { do: 'page', page: 1, label: 'MORE ▶' });
  assert.deepEqual(r.pages[1].keys[5], { do: 'page', page: 0, label: '◀ BACK' });
  assert.equal(Object.values(r.pages[0].keys).length + Object.values(r.pages[1].keys).length - 2, 7, 'one key per space');
  assert.ok(r.pages.length <= DECK_MAX_PAGES);
  deckChecks(r.pages, 'mini');
  const one = { spaces: { s: { name: 'Stage' } }, looks: { x: { space: 's' } }, overlays: {}, fx: {} };
  const o = autoFillDeck(one, 'mk2');
  assert.equal(o.main, null);
  assert.equal(o.pages.length, 1);
  assert.deepEqual(o.pages[0].keys[0], { do: 'look', id: 'x' });
});

test('AUTO FILL DECK into a deck: REPLACE makes the deck; ADD keeps every page and appends, page keys shifted', () => {
  const doc = sample(), show = loadShow(doc).show;
  const pages = [{ name: 'MINE', keys: { 0: { do: 'look', id: 'day' }, 1: { do: 'page', page: 1 } } }, { name: 'TWO', keys: { 0: { do: 'page', page: 0 } } }];
  const before = JSON.stringify(pages);
  const rep = autoFillDeckInto(pages, show, 'mk2', 'replace');
  assert.deepEqual(rep.pages, autoFillDeck(show, 'mk2').pages);
  const add = autoFillDeckInto(pages, show, 'mk2', 'add');
  assert.equal(JSON.stringify(pages), before, 'input not changed');
  assert.deepEqual(add.pages.slice(0, 2), pages);
  assert.equal(add.added, 3);
  assert.equal(add.main, 2);
  assert.deepEqual(add.pages[2].keys[0], { do: 'page', page: 3, label: 'INTERVIEW' });
  assert.deepEqual(add.pages[3].keys[0], { do: 'page', page: 2, label: '◀ MAIN' });
  assert.deepEqual(loadShow({ ...doc, decks: { pcr: { model: 'mk2', pages: add.pages } } }).errors, []);
  const full = Array.from({ length: 29 }, (_, i) => ({ name: `P${i}`, keys: {} }));
  assert.equal(autoFillDeckInto(full, show, 'mk2', 'add').fits, false, 'ADD past 30 pages: not applied');
});

test('drag to rearrange: onto a key swaps, onto an empty key moves, input unchanged', () => {
  const keys = { 0: { do: 'look', id: 'day' }, 1: { do: 'look', id: 'night' }, 4: { do: 'release', space: 'interview' } };
  const before = JSON.stringify(keys);
  assert.deepEqual(moveKey(keys, 0, 1), { 0: { do: 'look', id: 'night' }, 1: { do: 'look', id: 'day' }, 4: { do: 'release', space: 'interview' } });
  assert.deepEqual(moveKey(keys, 4, 7), { 0: { do: 'look', id: 'day' }, 1: { do: 'look', id: 'night' }, 7: { do: 'release', space: 'interview' } });
  assert.deepEqual(moveKey(keys, '1', '0'), moveKey(keys, 0, 1), 'object keys as strings');
  assert.deepEqual(moveKey(keys, 2, 0), keys, 'nothing on the dragged key: no change');
  assert.deepEqual(moveKey(keys, 1, 1), keys);
  assert.equal(JSON.stringify(keys), before);
  const doc = sample();
  doc.decks = { pcr: { model: 'mk2', pages: [{ name: 'A', keys: moveKey(keys, 4, 14) }] } };
  assert.deepEqual(loadShow(doc).errors, []);
});

test('STOP ALL FX key: checked, labelled, armed while FX run, stops every FX in its space', () => {
  const show = loadShow(sample()).show;
  const key = { do: 'fxstop', space: 'interview' };
  assert.equal(keyLabel(show, key), 'STOP ALL FX');
  assert.equal(keyLive(show, { interview: { fx: [] } }, key), false);
  assert.equal(keyLive(show, { interview: { fx: [{ fx: 'back-pulse' }] } }, key), true);
  assert.deepEqual(keyCommand(show, {}, key), { op: 'fx', space: 'interview', fx: 'all', on: false });
  assert.deepEqual(loadShow({ ...sample(), decks: { a: { model: 'mini', pages: [{ keys: { 0: key } }] } } }).errors, []);
  assert.match(loadShow({ ...sample(), decks: { a: { model: 'mini', pages: [{ keys: { 0: { do: 'fxstop', space: 'nope' } } }] } } }).errors.join('\n'), /no space "nope"/);
});

test('AUTO FILL: every page with FX keys gets STOP ALL FX; pages without FX do not', () => {
  const show = loadShow(sample()).show;
  for (const model of Object.keys(MODELS)) {
    const pages = autoFill(show, 'interview', model);
    const n = MODELS[model].cols * MODELS[model].rows;
    const all = pages.flatMap(p => Object.values(p.keys));
    assert.equal(all.filter(k => k.do === 'fx').length, 5, `${model}: all 5 FX placed`);
    assert.equal(all.filter(k => k.do === 'look').length, 2, `${model}: both looks placed`);
    for (const p of pages) {
      const ks = Object.values(p.keys), hasFx = ks.some(k => k.do === 'fx'), stops = ks.filter(k => k.do === 'fxstop');
      assert.equal(stops.length, hasFx ? 1 : 0, `${model} ${p.name}: STOP ALL FX only with FX`);
      assert.ok(Object.keys(p.keys).every(k => Number(k) < n));
    }
    assert.deepEqual(loadShow({ ...sample(), decks: { m: { model, pages } } }).errors, [], model);
  }
  const studio = autoFill(show, 'interview', 'studio'), n = 32;
  assert.equal(studio.length, 1);
  assert.equal(studio[0].keys[n - 4].do, 'fxstop', 'Studio: just before ALL OFF');
  assert.equal(autoFill(show, 'flash1', 'studio')[0].keys[n - 4], undefined, 'no FX in the space: no key');
  assert.ok(!Object.values(autoFillOne(show, 'interview', 'studio').page.keys).some(k => k.do === 'fxstop'), 'ONE PAGE: no FX, no key');
});

test('keys: lit from what is live; toggles read it; labels', () => {
  const show = loadShow(sample()).show;
  const status = { interview: { look: 'day', overlays: [{ overlay: 'bg-red' }], fx: [], onAir: false } };
  assert.equal(keyLive(show, status, { do: 'look', id: 'day' }), true);
  assert.equal(keyLive(show, status, { do: 'look', id: 'night' }), false);
  assert.deepEqual(keyCommand(show, status, { do: 'overlay', id: 'bg-red' }), { op: 'overlay', space: 'interview', overlay: 'bg-red', on: false });
  assert.deepEqual(keyCommand(show, status, { do: 'onair', space: 'interview' }), { op: 'onair', space: 'interview', on: true });
  assert.equal(keyLabel(show, { do: 'look', id: 'day', label: 'Daytime' }), 'Daytime');
  const sheet = companionSheet(show, 'pcr', { name: 'PCR', model: 'mk2', pages: [{ name: 'A', keys: { 0: { do: 'look', id: 'day' } } }] }, 'http://10.0.0.20:8080');
  assert.match(sheet, /\/api\/deck\/press\?deck=pcr&page=0&key=0/);
  assert.match(sheet, /\$\(generic:look_day\)/);
});

test('server: presses (look, toggle, page, command line), dials, the Companion sheet', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-deck-'));
  const doc = sample();
  doc.decks = { pcr: { name: 'PCR', model: 'plus', dials: ['interview'], pages: [
    { name: 'A', keys: { 0: { do: 'look', id: 'night' }, 1: { do: 'overlay', id: 'bg-red' }, 2: { do: 'page', page: 1 }, 3: { do: 'line', line: 'TAKE LOOK day' } } },
    { name: 'B', keys: { 0: { do: 'release', space: 'interview' }, 1: { do: 'fx', id: 'back-pulse' }, 2: { do: 'fxstop', space: 'interview' } } }] } };
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showFile, JSON.stringify(doc));
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  try {
    const get = async p => { const r = await fetch(`http://127.0.0.1:${s.port}${p}`); return r.headers.get('content-type')?.includes('json') ? r.json() : r.text(); };
    const take = await get('/api/deck/press?deck=pcr&page=0&key=0');
    assert.equal(take.ok, true);
    assert.equal(take.echo, 'TAKE LOOK night');
    assert.equal(s.engine.status().interview.look, 'night');
    assert.equal((await get('/api/deck/press?deck=pcr&page=0&key=1')).echo, 'TAKE OVERLAY bg-red');
    assert.ok(s.engine.runtime.spaces.interview.overlays.some(i => i.overlay === 'bg-red' && i.rel == null), 'overlay on');
    const page = await get('/api/deck/press?deck=pcr&page=0&key=2');
    assert.equal(page.page, 1);
    assert.equal(page.echo, undefined, 'a page switch is not a playback command');
    assert.equal((await get('/api/deck/press?deck=pcr&page=0&key=3')).ok, true);
    assert.equal(s.engine.status().interview.look, 'day', 'the command line key ran');
    assert.equal((await get('/api/deck/press?deck=pcr&page=0&key=9')).ok, false);
    // dial: turn shows, push takes
    const t = await get('/api/deck/dial?deck=pcr&dial=0&step=1');
    assert.equal(t.ok, true);
    assert.notEqual(t.look, 'day');
    assert.equal(t.echo, undefined, 'turning a dial only selects a look');
    assert.equal(s.engine.status().interview.look, 'day');
    const push = await get('/api/deck/dial?deck=pcr&dial=0&push=1');
    assert.equal(push.echo, `TAKE LOOK ${t.look}`);
    assert.equal(s.engine.status().interview.look, t.look);
    // STOP ALL FX: lit while any FX runs in the space; a press stops them all (OUT fade)
    assert.equal((await get('/api/companion')).interview_fx_running, 0);
    assert.equal((await get('/api/deck/press?deck=pcr&page=1&key=1')).ok, true);
    assert.ok(s.engine.status().interview.fx.length > 0, 'FX running');
    assert.equal((await get('/api/companion')).interview_fx_running, 1);
    const stop = await get('/api/deck/press?deck=pcr&page=1&key=2');
    assert.equal(stop.ok, true);
    assert.ok(s.engine.runtime.spaces.interview.fx.every(i => i.rel != null), 'every FX released');
    const md = await get('/api/deck/companion?deck=pcr&base=http://10.0.0.20:8080');
    assert.match(md, /# Companion: PCR \(Stream Deck \+/);
    assert.match(md, /api\/deck\/dial\?deck=pcr&dial=0&push=1/);
    assert.match(md, /\$\(generic:interview_fx_running\)/);
  } finally { await s.close(); }
});
