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

const sample = () => JSON.parse(fs.readFileSync('test/fixtures/sample-show.qlx.json', 'utf8'));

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

test('AUTO FILL DECK (MAIN + SPACES): AC\'s 3 x 5 layout, generic', () => {
  // the shape of AC's hand-built deck (Dec 13): a big space with 4 looks, 3 overlays, 2 FX; small spaces after it
  const show = { spaces: { big: { name: 'Big' } }, fixtures: {}, looks: {}, overlays: {}, fx: {} };
  for (let i = 0; i < 4; i++) show.looks[`l${i}`] = { space: 'big', number: i + 1 };
  for (let i = 0; i < 3; i++) show.overlays[`o${i}`] = { space: 'big', number: i + 1 };
  for (let i = 0; i < 2; i++) show.fx[`f${i}`] = { space: 'big', number: i + 1 };
  for (let i = 0; i < 20; i++) show.fixtures[`x${i}`] = { space: 'big' };
  show.spaces.green = { name: 'Green' }; show.spaces.talk = { name: 'Talk' };
  for (let i = 0; i < 5; i++) show.looks[`t${i}`] = { space: 'talk', number: i + 1 };
  const r = autoFillDeck(show, 'mk2');
  assert.deepEqual(r.pages.map(p => p.name), ['BIG', 'GREEN', 'TALK', 'SPACES']);
  assert.equal(r.hub, 3);
  const big = r.pages[0].keys;
  assert.deepEqual([0, 1, 2, 3].map(k => big[k].id), ['l0', 'l1', 'l2', 'l3']);
  assert.equal(big[4], undefined, 'overlays start a new row');
  assert.deepEqual([5, 6, 7, 8, 9].map(k => big[k].id), ['o0', 'o1', 'o2', 'f0', 'f1']);
  assert.deepEqual(big[10], { do: 'page', page: 3, label: 'SPACES' });
  assert.deepEqual([11, 12, 13, 14].map(k => big[k].do), ['fxstop', 'release', 'onair', 'blackout']);
  const talk = r.pages[2].keys;
  assert.deepEqual([0, 1, 2, 3, 4].map(k => talk[k].id), ['t0', 't1', 't2', 't3', 't4']);
  assert.equal(talk[11], undefined, 'no FX: no STOP ALL FX');
  assert.deepEqual(talk[10], { do: 'page', page: 3, label: 'SPACES' });
  assert.deepEqual([12, 13, 14].map(k => talk[k].do), ['release', 'onair', 'blackout']);
  assert.deepEqual(talk[9], { do: 'page', page: 0, label: 'MAIN' }, 'other spaces: MAIN at the end of the row above');
  assert.deepEqual(r.pages[1].keys[9], { do: 'page', page: 0, label: 'MAIN' });
  assert.ok(!Object.values(big).some(k => k.label === 'MAIN'), 'no MAIN on the main space');
  assert.deepEqual(r.pages[3].keys, { 0: { do: 'page', page: 1, label: 'GREEN' }, 1: { do: 'page', page: 2, label: 'TALK' }, 2: { do: 'page', page: 0, label: 'DECK' } });
  // overlays tagged "main" sit with the looks, and stay overlays
  show.overlays.o2.tags = ['Main'];
  const t = autoFillDeck(show, 'mk2').pages[0].keys;
  assert.deepEqual(t[4], { do: 'overlay', id: 'o2' });
  assert.deepEqual([5, 6].map(k => t[k].id), ['o0', 'o1']);
});

test('AUTO FILL DECK: sample show passes the show checker; one space has no SPACES page or key', () => {
  const doc = sample(), show = loadShow(doc).show;
  assert.deepEqual(rankSpaces(show), ['interview', 'flash1']);
  const r = autoFillDeck(show, 'mk2');
  assert.equal(r.left, 0);
  assert.deepEqual(loadShow({ ...doc, decks: { pcr: { name: 'PCR', model: 'mk2', pages: r.pages } } }).errors, []);
  for (const m of Object.keys(MODELS)) {
    const x = autoFillDeck(show, m);
    assert.deepEqual(loadShow({ ...doc, decks: { d: { model: m, pages: x.pages } } }).errors, [], m);
  }
  const one = { spaces: { s: { name: 'Stage' } }, looks: { x: { space: 's' } }, overlays: {}, fx: {} };
  const o = autoFillDeck(one, 'mk2');
  assert.equal(o.hub, null);
  assert.equal(o.pages.length, 1);
  assert.deepEqual(o.pages[0].keys[0], { do: 'look', id: 'x' });
  assert.ok(!Object.values(o.pages[0].keys).some(k => k.do === 'page'));
});

test('AUTO FILL DECK: main space + six small ones on a 3 x 5 deck; content picked to fit 30 pages', () => {
  const show = mainAndSubs(), r = autoFillDeck(show, 'mk2');
  assert.deepEqual(rankSpaces(show), ['big', 'a', 'b', 'c', 'd', 'e', 'f'], 'largest first, then show order; _ spaces skipped');
  assert.deepEqual(r.include, { look: true, fx: true, overlay: false }, 'overlays dropped: all of them would not fit');
  assert.equal(r.left, 0);
  assert.ok(r.fits && r.pages.length <= DECK_MAX_PAGES);
  deckChecks(r.pages, 'mk2');
  const big = r.plan[0];
  assert.equal(big.items, 91);
  const bigPages = r.pages.slice(big.first, big.first + big.pages);
  assert.equal(bigPages[0].keys[0].id, 'bl84', 'by library number');
  bigPages.forEach((pg, q) => assert.equal(pg.keys[9].page, big.first + (q + 1) % big.pages, 'MORE/BACK cycles inside the space'));
  assert.equal(bigPages[0].name, `BIG ROOM 1/${big.pages}`);
  const hub = r.pages[r.hub].keys;
  assert.deepEqual(Object.values(hub).map(k => k.label), ['ROOM A', 'ROOM B', 'ROOM C', 'ROOM D', 'ROOM E', 'ROOM F', 'DECK']);
  for (const x of r.plan.slice(1)) { assert.equal(x.pages, 1); assert.equal(r.pages[x.first].name, x.name); assert.equal(r.pages[x.first].keys[10].page, r.hub); }
});

test('AUTO FILL DECK: everything asked for; over 30 pages cuts the largest space from the tail and counts it', () => {
  const show = mainAndSubs(), r = autoFillDeck(show, 'mk2', { include: { look: true, fx: true, overlay: true } });
  assert.equal(r.pages.length, DECK_MAX_PAGES);
  assert.ok(r.fits);
  assert.equal(r.plan[0].left, 85 + 6 + 220 - r.plan[0].items);
  assert.ok(r.left > 0 && r.plan.slice(1).every(x => x.left === 0), 'small spaces untouched');
  const kept = r.pages.slice(0, r.plan[0].pages).flatMap(pg => Object.values(pg.keys));
  assert.equal(kept.filter(k => k.do === 'look').length, 85, 'looks kept; overlays and FX cut from the tail');
  deckChecks(r.pages, 'mk2');
});

test('AUTO FILL DECK: more spaces than keys spill SPACES onto more pages', () => {
  const show = mainAndSubs(), r = autoFillDeck(show, 'mini');
  const h = r.hub;
  assert.deepEqual([r.pages[h].name, r.pages[h + 1].name], ['SPACES', 'SPACES 2']);
  assert.deepEqual(r.pages[h].keys[5], { do: 'page', page: h + 1, label: 'MORE ▶' });
  assert.deepEqual(r.pages[h + 1].keys[5], { do: 'page', page: h, label: '◀ BACK' });
  assert.equal(Object.values(r.pages[h].keys).length + Object.values(r.pages[h + 1].keys).length - 2, 7, '6 spaces + DECK');
  assert.ok(r.pages.length <= DECK_MAX_PAGES);
  deckChecks(r.pages, 'mini');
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
  assert.equal(add.added, rep.pages.length);
  assert.equal(add.hub, 2 + rep.hub);
  assert.deepEqual(add.pages[2].keys[10], { do: 'page', page: add.hub, label: 'SPACES' });
  assert.deepEqual(add.pages[add.plan[1].first].keys[9], { do: 'page', page: 2, label: 'MAIN' }, 'MAIN: the first generated page');
  assert.deepEqual(add.pages[add.hub].keys, { 0: { do: 'page', page: add.plan[1].first, label: 'FLASH 1' }, 1: { do: 'page', page: 2, label: 'DECK' } });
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

test('COMPANION MAP: an unsaved deck is an error the panel shows; saved after AUTO FILL DECK, the sheet downloads', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-deck-'));
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showFile, JSON.stringify(sample()));
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234' });
  try {
    const at = p => `http://127.0.0.1:${s.port}${p}`;
    const key = (await (await fetch(at('/api/setup/unlock'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pin: '1234' }) })).json()).key;
    const none = await fetch(at('/api/deck/companion?deck=new'));
    assert.equal(none.headers.get('content-disposition'), null);
    assert.deepEqual(await none.json(), { ok: false, message: 'NO SUCH DECK' });
    const pages = autoFillDeck(s.engine.show, 'mk2').pages;
    const r = await (await fetch(at('/api/command'), { method: 'POST', headers: { 'content-type': 'application/json', 'x-qlx-mode': 'setup', 'x-qlx-setup': key },
      body: JSON.stringify({ cmds: [{ op: 'config', section: 'decks', key: 'new', value: { name: 'NEW', model: 'mk2', pages } }], by: 'test' }) })).json();
    assert.equal(r.ok, true, r.message);
    const md = await fetch(at('/api/deck/companion?deck=new'));
    assert.match(md.headers.get('content-disposition'), /filename="companion-new\.md"/);
    const text = await md.text();
    assert.match(text, /## Page 1: INTERVIEW/);
    assert.match(text, new RegExp(`## Page ${pages.length}: SPACES`));
    assert.match(text, new RegExp(`Companion: go to page ${pages.length}`));
  } finally { await s.close(); }
  // the panel: companion links go through the save-first sheet, not a bare navigation
  const ui = fs.readFileSync('public/look/deck.js', 'utf8');
  assert.match(ui, /querySelectorAll\('a\[href\^="\/api\/deck\/companion"\]'\)/);
  assert.match(ui, /uses the saved deck\. Save deck/);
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
    // Companion keys carry their action (Dec 15): they work on a server whose deck layout differs or is missing,
    // and a key that names nothing here answers 404 and is logged, never silently dropped.
    const raw = async p => { const r = await fetch(`http://127.0.0.1:${s.port}${p}`); return { status: r.status, body: await r.json() }; };
    let r = await raw('/api/deck/press?deck=other&page=4&key=7&do=look&id=night');
    assert.equal(r.status, 200); assert.equal(r.body.echo, 'TAKE LOOK night', 'no such deck here: the URL action runs');
    assert.equal(s.engine.status().interview.look, 'night');
    r = await raw('/api/deck/press?deck=pcr&page=0&key=1&do=look&id=day');
    assert.equal(r.body.echo, 'TAKE LOOK day', 'the URL action wins over a saved key that has moved on');
    r = await raw('/api/deck/press?deck=pcr&page=1&key=0&do=onair&kspace=interview');
    assert.equal(r.body.ok, true); assert.equal(s.engine.status().interview.onAir, true);
    await raw('/api/deck/press?deck=pcr&page=1&key=0&do=onair&kspace=interview');
    r = await raw('/api/deck/press?deck=pcr&page=0&key=0&do=look&id=nope');
    assert.equal(r.status, 404); assert.match(r.body.message, /NO LOOK NOPE ON THIS SERVER/);
    assert.equal(s.engine.status().interview.look, 'day', 'a key naming nothing here never falls back to the saved key');
    r = await raw('/api/deck/press?deck=gone&page=0&key=0');
    assert.equal(r.status, 404); assert.match(r.body.message, /NO DECK GONE ON THIS SERVER/);
    const logged = (await get('/api/log')).filter(e => e.ok === false && /ON THIS SERVER/.test(e.message));
    assert.ok(logged.length >= 2, 'refused presses are in the log');
    await get('/api/deck/press?deck=pcr&page=0&key=3');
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

test('AUTO FILL DECK: MAIN on every page of the other spaces, every model; MORE moves left of it; nothing dropped', () => {
  const show = mainAndSubs();
  for (let i = 0; i < 14; i++) show.looks[`ral${i + 10}`] = { space: 'a', number: i + 10 }; // Room A: 18 looks, pages on mk2
  for (const m of Object.keys(MODELS)) {
    const r = autoFillDeck(show, m, { include: { look: true, fx: false, overlay: false } });
    deckChecks(r.pages, m);
    const first = r.plan[0].first;
    for (const [i, x] of r.plan.entries()) for (let q = 0; q < x.pages; q++) {
      const keys = Object.values(r.pages[x.first + q].keys);
      const main = keys.filter(k => k.label === 'MAIN');
      if (i === 0) assert.equal(main.length, 0, `${m}: none on the main space`);
      else assert.deepEqual(main, [{ do: 'page', page: first, label: 'MAIN' }], `${m} ${x.name} ${q + 1}: one MAIN`);
      if (x.pages > 1) assert.equal(keys.filter(k => /MORE|BACK/.test(k.label || '')).length, 1, `${m} ${x.name}: MORE/BACK kept`);
    }
    for (const x of r.plan) {
      const looks = r.pages.slice(x.first, x.first + x.pages).flatMap(pg => Object.values(pg.keys)).filter(k => k.do === 'look');
      assert.equal(looks.length, x.items, `${m} ${x.name}: every item placed`);
    }
  }
  const r = autoFillDeck(show, 'mk2', { include: { look: true, fx: false, overlay: false } });
  const a = r.plan[1];
  assert.ok(a.pages > 1);
  const pg = r.pages[a.first].keys;
  assert.deepEqual(pg[9], { do: 'page', page: 0, label: 'MAIN' });
  assert.deepEqual(pg[8], { do: 'page', page: a.first + 1, label: 'MORE ▶' });
  assert.deepEqual(pg[10], { do: 'page', page: r.hub, label: 'SPACES' });
});

test('pair keys: HAND OVER and PAIR STATUS need no space and send no command', async () => {
  const D = await import('../src/look/deck.js');
  const show = { spaces: { a: { name: 'A' } }, looks: {}, overlays: {}, fx: {} };
  const d = { name: 'PCR', model: 'mini', pages: [{ name: 'P', keys: { 0: { do: 'handover' }, 1: { do: 'pair' } } }] };
  assert.deepEqual(D.deckProblems(show, 'pcr', d), []);
  assert.equal(D.keyLabel(show, { do: 'handover' }), 'HAND OVER');
  assert.equal(D.keyLabel(show, { do: 'pair' }), 'PAIR');
  assert.equal(D.keySub(show, { do: 'pair' }), 'PAIR');
  assert.equal(D.keyCommand(show, {}, { do: 'handover' }), null);
  assert.match(D.companionSheet(show, 'pcr', d, 'http://x:8080'), /pair_armed/);
});
