// Emptying the programmer (AC, Dec 13). A line puts each channel in its own space's programmer, so one line can fill
// several spaces; CLEAR empties the line's space and names what is left elsewhere; CLEAR PROGRAMMER ALL empties every
// space. Every way out of the programmer is saved with the runtime, so a restart does not bring it back.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { loadShowFile } from '../src/look/showfile.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';

const { show } = loadShowFile('test/fixtures/sample-show.qlx.json');

test('CLEAR [PROGRAMMER | MANUAL] ALL parses to space all and prints back', () => {
  const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };
  for (const [line, cmd] of [['CLEAR ALL', { op: 'clear', space: 'all', layer: 'programmer' }], ['CLEAR PROGRAMMER ALL', { op: 'clear', space: 'all', layer: 'programmer' }],
    ['CLEAR MANUAL ALL', { op: 'clear', space: 'all', layer: 'manual' }], ['CLEAR', { op: 'clear', space: 'interview', layer: 'programmer' }]]) {
    const p = parse(line, ctx, show);
    assert.equal(p.ok, true, line);
    assert.deepEqual(p.commands, [cmd], line);
    assert.deepEqual(parse(printCommand(show, cmd, ctx), ctx, show).commands, [cmd], `${line} round trip`);
  }
  assert.equal(parse('CLEAR PROGRAMMER ALL', { ...ctx, mode: 'run' }, show).commands[0].layer, 'programmer');
});

async function server(dir) {
  const show = path.join(dir, 'show.qlx.json');
  if (!fs.existsSync(show)) fs.copyFileSync('test/fixtures/sample-show.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  const line = async (l, space = 'interview', mode = 'edit') => (await fetch(`http://127.0.0.1:${s.port}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client: 't', mode, space, line: l }) })).json();
  const prog = () => Object.fromEntries(Object.entries(s.engine.status()).map(([id, st]) => [id, st.programmer]));
  const fill = () => {
    for (const [space, f] of [['interview', 'fix:key-l'], ['flash1', 'fix:flash1-key']]) assert.equal(s.engine.exec({ op: 'set', space, layer: 'programmer', targets: [f], values: { intensity: 99 } }).ok, true);
  };
  return { s, line, prog, fill };
}

test('CLEAR names the programmer left in other spaces; CLEAR PROGRAMMER ALL empties them; a restart keeps them empty', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-clear-'));
  let c = await server(dir);
  try {
    c.fill();
    assert.deepEqual(c.prog(), { interview: 1, flash1: 1 });
    const r = await c.line('CLEAR');
    assert.equal(r.message, 'CLEARED PROGRAMMER · 1 IN FLASH1 · CLEAR PROGRAMMER ALL');
    assert.deepEqual(c.prog(), { interview: 0, flash1: 1 });
    const all = await c.line('CLEAR PROGRAMMER ALL', 'interview', 'run');
    assert.equal(all.ok, true); assert.equal(all.message, 'CLEARED PROGRAMMER ALL');
    assert.deepEqual(c.prog(), { interview: 0, flash1: 0 });
    await c.s.close();
    c = await server(dir);
    assert.deepEqual(c.prog(), { interview: 0, flash1: 0 }, 'CLEAR PROGRAMMER ALL kept across a restart');

    c.fill();
    assert.equal((await c.line('RELEASE ALL')).ok, true);
    assert.equal((await c.s.close(), (c = await server(dir))).prog().interview, 0);
    assert.deepEqual(c.prog(), { interview: 0, flash1: 0 }, 'RELEASE ALL kept across a restart');

    c.fill();
    assert.equal(c.s.engine.exec({ op: 'clear', space: 'all', layer: 'programmer' }).ok, true, 'the PROG chip x');
    await c.s.close();
    c = await server(dir);
    assert.deepEqual(c.prog(), { interview: 0, flash1: 0 });
    // A programmer that is not cleared is still there after a restart (crash recovery), parked off stage.
    c.fill();
    await c.s.close();
    c = await server(dir);
    assert.deepEqual(c.prog(), { interview: 0, flash1: 0 });
    assert.deepEqual(Object.fromEntries(Object.entries(c.s.engine.status()).map(([id, st]) => [id, st.parked])), { interview: 1, flash1: 1 });
    assert.equal((await c.line('RESTORE PROGRAMMER ALL')).ok, true);
    assert.deepEqual(c.prog(), { interview: 1, flash1: 1 });
  } finally { await c.s.close(); }
});
