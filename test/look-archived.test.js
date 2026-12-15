// ARCHIVED looks (AC, Dec 13): kept in the show and callable by command, deck key, Companion, RossTalk, closures and
// triggers; left off the PLAYBACK look buttons, deck auto fill and dials. Old show files load unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { loadShow } from '../src/look/show.js';
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';
import { checkCommand } from '../src/look/commands.js';
import { autoFill, autoFillOne, autoFillDeck, rankSpaces } from '../src/look/deck.js';
import { startLookServer } from '../src/look/server.js';

const sample = () => JSON.parse(fs.readFileSync('test/fixtures/sample-show.qlx.json', 'utf8'));
const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };

test('show file: archived is optional; old files load unchanged; a bad value is refused', () => {
  const plain = loadShow(sample());
  assert.deepEqual(plain.errors, []);
  assert.equal(plain.show.looks.night.archived, false);
  const doc = sample();
  doc.looks.night.archived = true;
  const r = loadShow(doc);
  assert.deepEqual(r.errors, []);
  assert.equal(r.show.looks.night.archived, true);
  doc.looks.night.archived = 'yes';
  assert.match(loadShow(doc).errors.join('\n'), /Look night: archived must be true or false/);
});

test('CLI: LOOK n ARCHIVE / UNARCHIVE parse, print back and pass the engine check', () => {
  const { show } = loadShow(sample());
  for (const [line, value] of [['LOOK day ARCHIVE', true], ['LOOK day UNARCHIVE', false]]) {
    const p = parse(line, ctx, show);
    assert.equal(p.ok, true, p.message);
    assert.deepEqual(p.commands, [{ op: 'fields', kind: 'look', id: 'day', set: { archived: value } }]);
    assert.equal(checkCommand(show, p.commands[0]), null);
    const again = parse(printCommand(show, p.commands[0], ctx), ctx, show);
    assert.deepEqual(again.commands, p.commands);
  }
  assert.equal(parse('OVERLAY bg-red ARCHIVE', ctx, show).ok, false, 'looks only');
  assert.match(checkCommand(show, { op: 'fields', kind: 'overlay', id: 'bg-red', set: { archived: true } }), /archived is a look field/);
});

test('engine: ARCHIVE writes the flag, UNARCHIVE removes it; an archived look still takes', () => {
  const { show, doc } = loadShowFile('test/fixtures/sample-show.qlx.json');
  const saved = [];
  const e = new LookEngine(show, { now: () => 1_000_000, doc, onShowChange: d => saved.push(d) });
  assert.equal(e.exec({ op: 'fields', kind: 'look', id: 'night', set: { archived: true } }).ok, true);
  assert.equal(saved.at(-1).looks.night.archived, true);
  assert.equal(e.show.looks.night.archived, true);
  assert.equal(e.exec({ space: 'interview', op: 'fire', look: 'night' }).ok, true, 'callable by command');
  assert.equal(e.status().interview.look, 'night');
  assert.equal(e.exec({ op: 'fields', kind: 'look', id: 'night', set: { archived: false } }).ok, true);
  assert.equal(Object.hasOwn(saved.at(-1).looks.night, 'archived'), false, 'no false left in the file');
});

test('deck AUTO FILL skips archived looks (every template); ranking ignores them', () => {
  const doc = sample();
  doc.looks.night.archived = true;
  const { show } = loadShow(doc);
  const ids = pages => pages.flatMap(p => Object.values(p.keys)).filter(k => k?.do === 'look').map(k => k.id);
  assert.deepEqual(ids(autoFill(show, 'interview', 'mk2')), ['day']);
  assert.deepEqual(ids([autoFillOne(show, 'interview', 'mk2').page]), ['day']);
  assert.ok(!ids(autoFillDeck(show, 'mk2').pages).includes('night'));
  assert.ok(ids(autoFillDeck(loadShow(sample()).show, 'mk2').pages).includes('night'), 'unarchived: on the deck');
  assert.ok(rankSpaces(show).length > 0);
});

test('server: a deck key fires an archived look; the dial skips it; the panel summary marks it', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-archived-'));
  const doc = sample();
  doc.looks.night.archived = true;
  doc.decks = { pcr: { name: 'PCR', model: 'plus', dials: ['interview'], pages: [{ name: 'A', keys: { 0: { do: 'look', id: 'night' } } }] } };
  const showFile = path.join(tmp, 'show.qlx.json');
  fs.writeFileSync(showFile, JSON.stringify(doc));
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  try {
    const get = async p => (await fetch(`http://127.0.0.1:${s.port}${p}`)).json();
    const press = await get('/api/deck/press?deck=pcr&page=0&key=0');
    assert.equal(press.ok, true);
    assert.equal(s.engine.status().interview.look, 'night', 'existing deck key still fires');
    assert.equal((await get('/api/companion')).look_night, 1, 'its Companion key still lights');
    for (const step of [1, 1, 1]) assert.equal((await get(`/api/deck/dial?deck=pcr&dial=0&step=${step}`)).look, 'day', 'the dial only walks unarchived looks');
    const { looks } = (await get('/api/look')).show;
    assert.equal(looks.night.archived, true);
    assert.equal(looks.day.archived, undefined);
  } finally { await s.close(); fs.rmSync(tmp, { recursive: true, force: true }); }
});

test('panel: PLAYBACK and phone leave archived looks off; EDIT has SHOW ARCHIVED and the ARCHIVED toggle', () => {
  const run = fs.readFileSync('public/look/run.js', 'utf8');
  const phone = fs.readFileSync('public/look/phone.js', 'utf8');
  const edit = fs.readFileSync('public/look/edit.js', 'utf8');
  assert.match(run, /L\.space === sid && !L\.archived/);
  assert.match(phone, /L\.space === sid && !L\.archived/);
  assert.match(edit, /SHOW ARCHIVED/);
  assert.match(edit, /'ARCHIVED'\) : null/);
  assert.match(run, /Q\.contextMenu\(\(\) => lookMenu\(id\)\)/, 'look buttons have the shortcut menu');
  const index = fs.readFileSync('public/look/index.html', 'utf8');
  assert.match(index, /\/look\/context-menu\.js/);
  assert.doesNotMatch(fs.readFileSync('public/look/kiosk.html', 'utf8'), /context-menu\.js/, 'kiosk keeps the browser menu off');
});
