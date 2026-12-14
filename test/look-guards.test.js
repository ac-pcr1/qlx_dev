// Guards against a programmer nobody meant to leave up (AC, Dec 13: 696 MAIN fixtures at 99 came back on every
// restart). A level line over 50 fixtures asks first; a programmer restored at start waits parked, off stage; RESET
// STATE takes every space home, with the Setup PIN, a question and a copy of the old state.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { loadShowFile } from '../src/look/showfile.js';
import { LookEngine } from '../src/look/engine.js';
import { CommandLine } from '../src/look/cli/commandline.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';
import { CONFIRM_OVER, needsSetup } from '../src/look/commands.js';
import { programmerOnStage } from '../src/look/resolve.js';

const news = loadShowFile('examples/news-studio.qlx.json');
const progCount = e => e.status().studio.programmer;
const engineOf = (t = { now: 1_000_000 }) => new LookEngine(news.show, { doc: news.doc, now: () => t.now });

test('a level line over 50 fixtures asks first and changes nothing until answered', () => {
  const e = engineOf();
  const all = Object.keys(news.show.fixtures).map(f => `fix:${f}`);
  assert.ok(all.length > CONFIRM_OVER);
  const r = e.exec({ op: 'set', space: 'studio', layer: 'programmer', targets: all, values: { intensity: 99 } });
  assert.equal(r.ok, false);
  assert.equal(r.message, `${all.length} CH INTO PROGRAMMER?`);
  assert.equal(r.ask.options[0].label, `SET ${all.length} CH`);
  assert.equal(progCount(e), 0, 'nothing set before the answer');
  assert.equal(e.exec(r.ask.options[0].cmd).ok, true);
  assert.equal(progCount(e), all.length);
  // 50 or fewer: no question.
  const few = all.slice(0, CONFIRM_OVER);
  assert.equal(engineOf().exec({ op: 'set', space: 'studio', layer: 'manual', targets: few, values: { intensity: 50 } }).ok, true);
});

test('command line: the question, a typed answer, ! and the wheel on the same selection', () => {
  const t = { now: 1_000_000 }, e = engineOf(t), b = new CommandLine({ engine: e, mode: 'edit' });
  const n = Object.keys(news.show.fixtures).length;
  const q = b.enter('1 TT AT 99');
  assert.equal(q.ok, false); assert.equal(q.message, `${n} CH INTO PROGRAMMER?`); assert.equal(q.ask.answers.length, 1);
  assert.equal(progCount(e), 0);
  assert.equal(b.answer(0).ok, true);
  assert.equal(progCount(e), n);
  // The wheel / arrow keys on the confirmed selection: no question while it keeps going.
  t.now += 10_000; assert.equal(b.enter('AT -1').ok, true);
  t.now += 20_000; assert.equal(b.enter('AT -1').ok, true);
  t.now += 31_000; assert.equal(b.enter('AT -1').ok, false, 'asks again after 30 s idle');
  // ! answers yes; a typed answer line works too.
  const b2 = new CommandLine({ engine: engineOf(), mode: 'edit' });
  assert.match(b2.enter('1 TT FULL!').message, /\(! SET \d+ CH\)/);
  const b3 = new CommandLine({ engine: engineOf(), mode: 'edit' });
  const ask = b3.enter('1 TT AT 40');
  assert.equal(b3.enter(ask.ask.answers[0].line).ok, true);
  // A set-up line (deck key, RossTalk, OSC) runs without the question.
  const e4 = engineOf(), b4 = new CommandLine({ engine: e4, mode: 'edit', by: 'deck pcr' });
  assert.equal(b4.enter('1 TT AT 20', { confirmed: true }).ok, true);
  assert.equal(progCount(e4), n);
});

test('RESTORE / DISCARD PROGRAMMER and RESET STATE parse and print back', () => {
  const ctx = { space: 'studio', mode: 'edit', selection: [], open: null };
  for (const [line, cmd] of [['RESTORE PROGRAMMER', { op: 'parked', space: 'studio', action: 'restore' }], ['RESTORE PROGRAMMER ALL', { op: 'parked', space: 'all', action: 'restore' }],
    ['DISCARD PROGRAMMER ALL', { op: 'parked', space: 'all', action: 'discard' }], ['RESET STATE', { op: 'reset' }]]) {
    const p = parse(line, ctx, news.show);
    assert.equal(p.ok, true, line);
    assert.deepEqual(p.commands, [cmd], line);
    assert.deepEqual(parse(printCommand(news.show, cmd, ctx), ctx, news.show).commands, [cmd], `${line} round trip`);
  }
  assert.equal(needsSetup({ op: 'reset' }), true);
  assert.equal(needsSetup({ op: 'parked', space: 'all', action: 'restore' }), false);
});

test('a parked programmer is off stage; RESTORE asks over 50, then puts it back; DISCARD drops it', () => {
  const e = engineOf();
  const all = Object.keys(news.show.fixtures).map(f => `fix:${f}`);
  e.exec({ op: 'set', space: 'studio', layer: 'programmer', targets: all, values: { intensity: 99 }, confirmBig: true });
  const before = e.space('studio');
  assert.equal(e.parkProgrammer(), all.length);
  assert.equal(progCount(e), 0);
  assert.equal(e.status().studio.parked, all.length);
  assert.equal(programmerOnStage(e.rt('studio')), false);
  assert.notDeepEqual(e.space('studio'), before, 'parked values are not on stage');
  const q = e.exec({ op: 'parked', space: 'all', action: 'restore' });
  assert.equal(q.ok, false); assert.equal(q.message, `RESTORE ${all.length} CH INTO PROGRAMMER?`);
  assert.equal(e.exec(q.ask.options[0].cmd).message, `RESTORED ${all.length} TO PROGRAMMER ALL`);
  assert.equal(progCount(e), all.length);
  assert.equal(e.status().studio.parked, 0);
  e.parkProgrammer();
  // Something typed since the restart wins over the parked value for the same channel.
  const first = Object.keys(news.show.fixtures)[0];
  e.exec({ op: 'set', space: 'studio', layer: 'programmer', targets: [`fix:${first}`], values: { intensity: 10 } });
  e.exec({ op: 'parked', space: 'studio', action: 'restore', confirmBig: true });
  assert.equal(e.rt('studio').programmer.find(x => x.f === first && x.p === 'intensity').v, 10);
  e.parkProgrammer();
  assert.equal(e.exec({ op: 'parked', space: 'all', action: 'discard' }).message, `DISCARDED ${all.length} PARKED ALL`);
  assert.equal(e.status().studio.parked, 0);
  assert.equal(e.exec({ op: 'parked', space: 'all', action: 'discard' }).message, 'NOTHING PARKED');
});

test('RESET STATE: Setup PIN, asks first, takes every layer home, keeps masters; a failed copy stops it', () => {
  const kept = [];
  const e = new LookEngine(news.show, { doc: news.doc, now: () => 1_000_000, onReset: st => { kept.push(st); return { ok: true, file: 'x.state.json' }; } });
  const look = Object.keys(news.show.looks)[0];
  e.exec({ op: 'fire', look });
  e.exec({ op: 'set', space: 'studio', layer: 'programmer', targets: ['fix:' + Object.keys(news.show.fixtures)[0]], values: { intensity: 50 } });
  e.exec({ op: 'set', space: 'studio', layer: 'manual', targets: ['fix:' + Object.keys(news.show.fixtures)[1]], values: { intensity: 50 } });
  e.exec({ op: 'gm', space: 'studio', level: 80 });
  e.exec({ op: 'panic', space: 'studio', on: true });
  e.parkProgrammer();
  e.exec({ op: 'set', space: 'studio', layer: 'programmer', targets: ['fix:' + Object.keys(news.show.fixtures)[2]], values: { intensity: 50 } });
  assert.equal(e.exec({ op: 'reset' }).message, 'SETUP PIN');
  const q = e.exec({ op: 'reset' }, { setup: true });
  assert.equal(q.ok, false); assert.match(q.message, /^RESET STATE/);
  assert.equal(kept.length, 0);
  const r = e.exec(q.ask.options[0].cmd, { setup: true });
  assert.equal(r.ok, true); assert.equal(r.message, 'STATE RESET · HOME · OLD STATE x.state.json');
  assert.equal(kept.length, 1); assert.equal(kept[0].spaces.studio.base.look, look, 'the copy is the state before the reset');
  const st = e.status().studio;
  assert.deepEqual([st.look, st.programmer, st.manual, st.parked, st.gm, st.safe], [null, 0, 0, 0, 80, true]);
  assert.equal(e.rt('studio').prev, null);
  const no = new LookEngine(news.show, { doc: news.doc, onReset: () => ({ ok: false, message: 'STATE NOT RESET: COPY FAILED (EACCES)' }) });
  no.exec({ op: 'fire', look });
  assert.equal(no.exec({ op: 'reset', confirm: true }, { setup: true }).message, 'STATE NOT RESET: COPY FAILED (EACCES)');
  assert.equal(no.status().studio.look, look);
});

async function server(dir, extra = {}) {
  const show = path.join(dir, 'show.qlx.json');
  if (!fs.existsSync(show)) fs.copyFileSync('examples/news-studio.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234', ...extra });
  const at = p => `http://127.0.0.1:${s.port}${p}`;
  const post = async (p, body, headers = {}) => (await fetch(at(p), { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })).json();
  const line = (l, headers) => post('/api/cmd', { client: 't', mode: 'edit', space: 'studio', line: l }, headers);
  const unlock = async () => ({ 'x-qlx-setup': (await post('/api/setup/unlock', { pin: '1234' })).key });
  return { s, at, post, line, unlock, show };
}

test('server: a programmer saved before a restart comes back parked; RESTORE and DISCARD from the command line', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-guards-'));
  let c = await server(dir);
  try {
    assert.equal((await c.line('1 TT AT 99!')).ok, true);
    const n = c.s.engine.status().studio.programmer;
    assert.ok(n > CONFIRM_OVER);
    await c.s.close();
    c = await server(dir);
    assert.deepEqual([c.s.engine.status().studio.programmer, c.s.engine.status().studio.parked], [0, n]);
    assert.match(c.s.engine.log.at(-1).message, new RegExp(`PROGRAMMER PARKED ${n}$`));
    // Parked stays parked across another restart.
    await c.s.close();
    c = await server(dir);
    assert.equal(c.s.engine.status().studio.parked, n);
    const q = await c.line('RESTORE PROGRAMMER ALL');
    assert.equal(q.ok, false); assert.equal(q.ask.answers[0].label, `RESTORE ${n} CH`);
    assert.equal((await c.post('/api/cmd', { client: 't', answer: 0 })).ok, true);
    assert.equal(c.s.engine.status().studio.programmer, n);
    await c.s.close();
    c = await server(dir);
    assert.equal((await c.line('DISCARD PROGRAMMER ALL')).message, `DISCARDED ${n} PARKED ALL`);
    await c.s.close();
    c = await server(dir);
    assert.deepEqual([c.s.engine.status().studio.programmer, c.s.engine.status().studio.parked], [0, 0]);
  } finally { await c.s.close(); }
});

test('server: over 50 asks on the API and the command line; a saved deck key does not ask', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-guards-'));
  const c = await server(dir);
  try {
    const all = Object.keys(c.s.engine.show.fixtures).map(f => `fix:${f}`);
    const set = { op: 'set', space: 'studio', layer: 'programmer', targets: all, values: { intensity: 99 } };
    const api = await c.post('/api/command', { cmds: [set], by: 'test' });
    assert.equal(api.ok, false); assert.equal(api.ask.options[0].cmd.confirmBig, true);
    assert.equal(c.s.engine.status().studio.programmer, 0);
    assert.equal((await c.post('/api/command', { cmds: [api.ask.options[0].cmd], by: 'test' })).ok, true);
    assert.equal((await c.line('CLEAR PROGRAMMER ALL')).ok, true);
    const cli = await c.line('1 TT AT 50');
    assert.equal(cli.ok, false); assert.match(cli.message, /CH INTO PROGRAMMER\?$/);
    const key = await c.unlock();
    const deck = { name: 'PCR', model: 'mk2', pages: [{ name: 'A', keys: { 0: { do: 'line', line: '1 TT AT 30' } } }] };
    assert.equal((await c.post('/api/command', { cmds: [{ op: 'config', section: 'decks', key: 'pcr', value: deck }], by: 'test' }, { ...key, 'x-qlx-mode': 'setup' })).ok, true);
    const press = await (await fetch(c.at('/api/deck/press?deck=pcr&page=0&key=0'))).json();
    assert.equal(press.ok, true, press.message);
    assert.equal(c.s.engine.status().studio.programmer, all.length);
  } finally { await c.s.close(); }
});

test('server: RESET STATE needs the PIN, asks, copies the old state to <show>.state-history, then goes home', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-guards-'));
  const c = await server(dir);
  try {
    assert.equal((await c.line('1 TT AT 99!')).ok, true);
    assert.equal((await c.line('RESET STATE')).message, 'SETUP PIN');
    assert.equal((await c.post('/api/command', { cmds: [{ op: 'reset', confirm: true }], by: 'test' })).message, 'SETUP PIN');
    const key = await c.unlock();
    const q = await c.line('RESET STATE', key);
    assert.equal(q.ok, false); assert.equal(q.ask.answers[0].label, 'RESET');
    assert.ok(c.s.engine.status().studio.programmer > 0);
    const r = await c.post('/api/cmd', { client: 't', answer: 0 }, key);
    assert.equal(r.ok, true, r.message); assert.match(r.message, /^STATE RESET · HOME · OLD STATE .+__reset\.state\.json$/);
    assert.equal(c.s.engine.status().studio.programmer, 0);
    const hist = path.join(dir, 'show.state-history');
    const files = fs.readdirSync(hist);
    assert.equal(files.length, 1);
    assert.ok(JSON.parse(fs.readFileSync(path.join(hist, files[0]), 'utf8')).spaces.studio.programmer.length > CONFIRM_OVER);
    // The panel button: one command with confirm, the PIN session.
    assert.equal((await c.post('/api/command', { cmds: [{ op: 'reset', confirm: true }], by: 'test' }, key)).ok, true);
    assert.equal(fs.readdirSync(hist).length, 2);
  } finally { await c.s.close(); }
});
