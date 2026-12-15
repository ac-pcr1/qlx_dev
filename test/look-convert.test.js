// LOOK n AS OVERLAY / OVERLAY n AS LOOK (AC, Dec 13): an operator decides whether an object is a primary look or an
// overlay. Same id, name and levels; what points at it follows; never while it is on stage; the move back restores it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadShow } from '../src/look/show.js';
import { LookEngine } from '../src/look/engine.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';
import { checkCommand } from '../src/look/commands.js';

const sample = () => JSON.parse(fs.readFileSync('test/fixtures/sample-show.qlx.json', 'utf8'));
const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };
const engine = doc => {
  const { show, doc: d, errors } = loadShow(doc);
  assert.deepEqual(errors, []);
  const saved = [];
  const e = new LookEngine(show, { now: () => 1_000_000, doc: d, onShowChange: x => saved.push(structuredClone(x)) });
  return { e, saved, last: () => saved.at(-1) };
};

test('CLI: LOOK n AS OVERLAY / OVERLAY n AS LOOK parse, print back and check', () => {
  const { show } = loadShow(sample());
  for (const [line, cmd] of [['LOOK night AS OVERLAY', { op: 'convert', kind: 'look', id: 'night', to: 'overlay' }],
    ['OVERLAY bg-red AS LOOK', { op: 'convert', kind: 'overlay', id: 'bg-red', to: 'look' }]]) {
    const p = parse(line, ctx, show);
    assert.equal(p.ok, true, p.message);
    assert.deepEqual(p.commands, [cmd]);
    assert.equal(checkCommand(show, cmd), null);
    assert.deepEqual(parse(printCommand(show, cmd, ctx), ctx, show).commands, [cmd]);
  }
  assert.match(parse('LOOK night AS LOOK', ctx, show).message, /ALREADY A LOOK/);
  assert.equal(parse('FX win AS LOOK', ctx, show).ok, false);
  assert.match(checkCommand(show, { op: 'convert', kind: 'fx', id: 'x', to: 'look' }), /look <-> overlay/);
});

test('look -> overlay keeps id, name, levels and tags; triggers, deck keys and kiosk items follow; the move back restores it', () => {
  const doc = sample();
  doc.looks.night.timing = { intensity: { up: 2, down: 4 }, color: 2, other: 2 };
  doc.looks.night.archived = true;
  doc.triggers.gpi['2'] = [{ op: 'fire', space: 'interview', look: 'night', fade: 1 }];
  doc.triggers.closures = { 9: { op: 'release', space: 'interview', onOpen: { op: 'fire', space: 'interview', look: 'night' } } };
  doc.decks = { pcr: { name: 'PCR', model: 'mk2', pages: [{ name: 'A', keys: { 0: { do: 'look', id: 'night' }, 1: { do: 'line', line: 'LOOK night' } } }] } };
  doc.kiosks = { k: { name: 'K', space: 'interview', items: [{ look: 'night' }, { look: 'day' }], style: { labels: { 'look:night': 'Night' } } } };
  const { e, last } = engine(doc);
  const before = structuredClone(e.doc.looks.night);
  const r = e.exec({ op: 'convert', kind: 'look', id: 'night', to: 'overlay' });
  assert.equal(r.ok, true, r.message);
  assert.match(r.message, /LOOK NIGHT AS OVERLAY/);
  assert.match(r.message, /1 COMMAND KEY NAME IT/);
  const d = last();
  assert.equal(d.looks.night, undefined);
  const O = d.overlays.night;
  assert.equal(O.name, before.name);
  assert.deepEqual(O.set, before.set);
  assert.deepEqual(O.tags, before.tags);
  assert.equal(O.in, 2, 'look intensity up time -> IN');
  assert.equal(O.out, 4);
  assert.deepEqual(O.asLook, { timing: before.timing, archived: true, ...(O.number !== before.number ? { number: before.number } : {}) }, 'look-only fields (and a changed number) wait for the move back');
  assert.equal(O.timing, undefined);
  assert.deepEqual(d.triggers.gpi['2'], [{ op: 'overlay', space: 'interview', overlay: 'night', on: true }]);
  assert.deepEqual(d.triggers.closures['9'].onOpen, { op: 'overlay', space: 'interview', overlay: 'night', on: true });
  assert.deepEqual(d.decks.pcr.pages[0].keys['0'], { do: 'overlay', id: 'night' });
  assert.deepEqual(d.kiosks.k.items, [{ overlay: 'night' }, { look: 'day' }]);
  assert.deepEqual(d.kiosks.k.style.labels, { 'overlay:night': 'Night' });
  // It plays as an overlay now, from the same trigger.
  assert.equal(e.exec({ op: 'overlay', space: 'interview', overlay: 'night', on: true }).ok, true);
  assert.ok(e.status().interview.overlays.some(o => o.overlay === 'night'));
  assert.match(e.exec({ op: 'convert', kind: 'overlay', id: 'night', to: 'look' }).message, /IS IN · TAKE IT OUT FIRST/);
  assert.equal(e.exec({ op: 'overlay', space: 'interview', overlay: 'night', on: false }).ok, true);
  e.tick?.(); e.now = () => 2_000_000; e.tick?.();
  // Back again: everything as it was.
  const b = e.exec({ op: 'convert', kind: 'overlay', id: 'night', to: 'look' });
  assert.equal(b.ok, true, b.message);
  const d2 = last();
  assert.equal(d2.overlays.night, undefined);
  const { number: n1, ...L1 } = d2.looks.night;
  const { number: n0, ...L0 } = before;
  assert.deepEqual(L1, { ...L0, asOverlay: { in: 2, out: 4, ...(O.number !== n0 ? { number: O.number } : {}) } });
  assert.equal(n1, n0, 'number kept where free');
  assert.deepEqual(d2.triggers.gpi['2'], [{ op: 'fire', space: 'interview', look: 'night' }]);
  assert.deepEqual(d2.decks.pcr.pages[0].keys['0'], { do: 'look', id: 'night' });
});

test('overlay -> look: overlay fields wait on the look; a number the looks use moves to the next free one', () => {
  const doc = sample();
  const bg = structuredClone(doc.overlays['bg-red']);
  const { e, last } = engine(doc);
  const lookNumbers = Object.values(loadShow(sample()).show.looks).map(L => L.number);
  const r = e.exec({ op: 'convert', kind: 'overlay', id: 'goal', to: 'look' });
  assert.equal(r.ok, true, r.message);
  const r2 = e.exec({ op: 'convert', kind: 'overlay', id: 'bg-gold', to: 'look' });
  assert.equal(r2.ok, true, r2.message);
  const d = last();
  const nums = Object.values(d.looks).map(L => `${L.space}/${L.number}`);
  assert.equal(new Set(nums).size, nums.length, 'no duplicate look numbers in a space');
  assert.ok(lookNumbers.length >= 1);
  assert.ok(d.looks['bg-gold'].asOverlay.exclusive, 'overlay-only fields parked');
  assert.equal(d.looks['bg-gold'].priority, undefined);
  assert.equal(e.exec({ op: 'fire', space: 'interview', look: 'bg-gold' }).ok, true, 'takes as a look');
  assert.match(e.exec({ op: 'convert', kind: 'look', id: 'bg-gold', to: 'overlay' }).message, /IS UP · TAKE ANOTHER LOOK FIRST/);
  // A trigger that takes the overlay OUT has no look equivalent: refused, nothing changed.
  const before = e.doc;
  const no = e.exec({ op: 'convert', kind: 'overlay', id: 'bg-red', to: 'look' });
  assert.equal(no.ok, false);
  assert.match(no.message, /GPI 4 TAKES BG-RED OUT · CHANGE IT FIRST/);
  assert.equal(e.doc, before);
  assert.deepEqual(e.doc.overlays['bg-red'].set, bg.set);
});

test('convert refuses an id the other type already has, and UNDO puts it back', () => {
  const doc = sample();
  doc.overlays.day = { name: 'Day OL', space: 'interview', set: { bg: { intensity: 10 } } };
  const { e, last } = engine(doc);
  assert.match(e.exec({ op: 'convert', kind: 'look', id: 'day', to: 'overlay' }).message, /OVERLAY DAY EXISTS/);
  assert.equal(e.exec({ op: 'convert', kind: 'look', id: 'night', to: 'overlay' }).ok, true);
  assert.ok(last().overlays.night);
  assert.equal(e.exec({ op: 'undo' }).ok, true);
  assert.ok(last().looks.night);
  assert.equal(last().overlays.night, undefined);
});

test('panel: TYPE switch in the EDIT editor, AS menu items on EDIT rows and PLAYBACK', () => {
  const edit = fs.readFileSync('public/look/edit.js', 'utf8'), run = fs.readFileSync('public/look/run.js', 'utf8');
  assert.match(edit, /Q\.convertLibrary = async/);
  assert.match(edit, /class: 'seg lib-type'/);
  assert.match(edit, /'AS OVERLAY' : 'AS LOOK'/);
  assert.match(run, /label: 'AS OVERLAY'/);
  assert.match(run, /label: 'AS LOOK'/);
});
