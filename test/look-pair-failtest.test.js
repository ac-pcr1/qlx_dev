// TEST FAILOVER (SETUP > PAIR, CLI TEST FAILOVER [s]): a real handover to the other copy of a pair with output on,
// held, then handed back; both times and a levels check shown and logged. Two real servers on loopback.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { parse } from '../src/look/cli/parse.js';
import { printCommand } from '../src/look/cli/print.js';
import { needsSetup } from '../src/look/commands.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await wait(25); } return true; };

test('CLI: TEST FAILOVER [seconds] is op pairtest, needs the Setup PIN, prints back', () => {
  const show = { spaces: { interview: {} } };
  const ctx = { space: 'interview', mode: 'run' };
  assert.deepEqual(parse('TEST FAILOVER', ctx, show).commands, [{ op: 'pairtest' }]);
  assert.deepEqual(parse('test failover 15', ctx, show).commands, [{ op: 'pairtest', holdMs: 15000 }]);
  assert.equal(parse('TEST FAILOVER 10 X', ctx, show).ok, false);
  assert.equal(needsSetup({ op: 'pairtest' }), true);
  assert.equal(printCommand(show, { op: 'pairtest', holdMs: 12000 }), 'TEST FAILOVER 12');
});

async function copy(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `qlx-failtest-${name}-`));
  const show = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  const call = async (p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${s.port}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } : { headers });
    return { status: r.status, ...(await r.json()) };
  };
  const pin = { 'x-qlx-setup': (await call('/api/setup/unlock', { pin: '2468' })).key };
  return { s, dir, call, pin, addr: `127.0.0.1:${s.port}` };
}

test('TEST FAILOVER: PIN, paired peer, not ON AIR; B leads for the hold, hands back; times and levels', async () => {
  const A = await copy('a'), B = await copy('b');
  try {
    // Not paired: refused.
    assert.match((await A.call('/api/pair/failtest', {}, A.pin)).message, /REFUSED · NOT PAIRED/);
    const key = (await A.call('/api/pair/newkey', {}, A.pin)).key;
    A.s.engine.exec({ op: 'fire', look: 'night' });
    A.s.engine.exec({ op: 'set', space: 'interview', layer: 'programmer', targets: ['fix:key-l'], values: { intensity: 40 } });
    assert.equal((await A.call('/api/pair', { set: { enabled: true, node: 'A', peer: B.addr, key } }, A.pin)).ok, true);
    assert.equal((await B.call('/api/pair', { set: { enabled: true, node: 'B', peer: A.addr, key } }, B.pin)).ok, true);
    assert.ok(await until(() => B.s.pairStatus().role === 'follower' && A.s.pairStatus().peer?.ok && B.s.pairStatus().leader === 'A'));

    // The peer's levels call needs the pair key.
    assert.equal((await A.call('/api/peer/frames', { at: 0 })).status, 403);
    const fr = await A.call('/api/peer/frames', { at: A.s.engine.now() }, { 'x-qlx-pair': key });
    assert.equal(fr.ok, true); assert.ok(Object.keys(fr.frames).length > 0);

    // Setup PIN; ON AIR refuses.
    assert.equal((await B.call('/api/pair/failtest', {})).status, 403);
    A.s.engine.exec({ op: 'onair', space: 'interview', on: true });
    assert.ok(await until(() => B.s.engine.runtime.spaces.interview.onAir));
    assert.match((await B.call('/api/pair/failtest', {}, B.pin)).message, /REFUSED · ON AIR \(INTERVIEW\)/);
    A.s.engine.exec({ op: 'onair', space: 'interview', on: false });
    assert.ok(await until(() => !B.s.engine.runtime.spaces.interview.onAir));

    // The CLI asks first and runs nothing until TEST.
    const line = (l, h = {}) => B.call('/api/cmd', { client: 't', mode: 'run', space: 'interview', line: l }, h);
    assert.equal((await line('TEST FAILOVER 3')).message, 'SETUP PIN');
    const ask = await line('TEST FAILOVER 3', B.pin);
    assert.equal(ask.ok, false); assert.match(ask.message, /^TEST FAILOVER · B LEADS FOR 3 S WITH REAL OUTPUT, THEN HANDS BACK TO A/);
    assert.equal(A.s.pairStatus().role, 'leader');
    assert.equal(B.s.pairStatus().failTest, undefined);

    // Run from the follower (B): B takes the lead for 3 s, then hands back to A.
    const go = await B.call('/api/cmd', { client: 't', answer: 0 }, B.pin);
    assert.equal(go.ok, true, go.message);
    assert.ok(await until(() => B.s.pairStatus().role === 'leader' && A.s.pairStatus().role === 'follower', 3000), 'B leads');
    assert.ok(await until(() => B.s.pairStatus().failTest?.step === 'HOLD', 3000));
    // A second test while one runs is refused.
    assert.match((await A.call('/api/pair/failtest', {}, A.pin)).message, /REFUSED/);
    assert.ok(await until(() => B.s.pairStatus().failTest?.running === false, 8000), 'finished');
    const t = B.s.pairStatus().failTest;
    assert.equal(t.ok, true, t.message);
    assert.equal(t.from, 'A'); assert.equal(t.to, 'B'); assert.equal(t.holdMs, 3000);
    assert.ok(t.takeoverMs >= 0 && t.handbackMs >= 0);
    assert.ok(t.levelsTakeover.compared > 0); assert.equal(t.levelsTakeover.differ, 0);
    assert.ok(t.levelsHandback.compared > 0); assert.equal(t.levelsHandback.differ, 0);
    assert.match(t.message, /^PASS · TAKEOVER \d+ MS · HANDBACK \d+ MS · LEVELS MATCH · A LEADS$/);
    assert.equal(A.s.pairStatus().role, 'leader'); assert.equal(B.s.pairStatus().role, 'follower');
    assert.ok(B.s.engine.log.some(e => e.input === 'SETUP PAIR' && /^TEST FAILOVER · PASS/.test(e.message)), 'logged');
    assert.equal((await B.call('/api/pair')).failTest.ok, true, 'in the pair view');

    // From the leader's panel (A): A hands to B and takes it back. Hold below 3 s is raised to 3 s.
    const r2 = await A.call('/api/pair/failtest', { holdMs: 500 }, A.pin);
    assert.equal(r2.ok, true, r2.message); assert.match(r2.message, /B LEADS FOR 3 S/);
    assert.ok(await until(() => A.s.pairStatus().failTest?.running === false, 9000), 'finished');
    assert.equal(A.s.pairStatus().failTest.ok, true, A.s.pairStatus().failTest.message);
    assert.equal(A.s.pairStatus().role, 'leader');
  } finally {
    await A.s.close(); await B.s.close();
  }
});

test('TEST FAILOVER: SETUP > PAIR wiring', async () => {
  const src = fs.readFileSync('public/look/pair.js', 'utf8');
  assert.match(src, /\/api\/pair\/failtest/);
  assert.match(src, /TEST FAILOVER/);
  assert.match(src, /if \(!p\.paired\) return liveWaiting\(\);/, 'live test only on a paired copy; unpaired says when');
  assert.match(src, /ON AIR/);
});
