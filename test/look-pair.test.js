// QLX look server as a primary/backup pair (SETUP > PAIR, src/look/pair.js): config checks, two real servers on
// loopback set up through the same API the wizard uses, the follower copying show and state, commands sent to
// the follower run on the leader, a wire input both copies get runs once, HAND OVER, and takeover when the
// leader stops. Plus the follower's lower sACN priority and the syncing hold.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { SacnOutput } from '../src/look/output.js';
import { pairConfig, pairEdit, pairProblems, peerUrl, linkError, keyMatches, pointsAtSelf, PAIR_DEFAULTS } from '../src/look/pair.js';

const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!fn()) { if (Date.now() - t0 > ms) return false; await wait(25); } return true; };

test('config: peer address, key, limits; edits refused whole', () => {
  assert.equal(peerUrl('10.0.0.12'), 'http://10.0.0.12:8080');
  assert.equal(peerUrl('lx-b:8081'), 'http://lx-b:8081');
  assert.equal(peerUrl('http://lx-b:8080/'), 'http://lx-b:8080');
  assert.equal(peerUrl('http://lx-b/x'), null);
  assert.equal(peerUrl(''), null);
  assert.deepEqual(pairConfig(null), PAIR_DEFAULTS);
  assert.equal(pairConfig({ node: 'b' }).node, 'B');
  assert.equal(pairConfig({ node: 'C' }).node, 'A');
  assert.equal(pairConfig({ failoverMs: 50 }).failoverMs, 1500, 'out of range: default');
  assert.deepEqual(pairProblems({ enabled: true }), ['PEER ADDRESS NEEDED', 'PAIR KEY NEEDED']);
  assert.match(pairProblems({ key: 'short' })[0], /^KEY/);
  assert.match(pairProblems({ failoverMs: 600, pollMs: 300 }).join(), /THIRD OF FAILOVER/);
  const ok = pairEdit({}, { enabled: true, node: 'B', peer: 'lx-a', key: 'k'.repeat(20) });
  assert.equal(ok.ok, true);
  assert.equal(ok.cfg.peer, 'http://lx-a:8080');
  assert.equal(pairEdit(ok.cfg, { failoverMs: 99999 }).ok, false);
  assert.equal(keyMatches('a'.repeat(20), 'a'.repeat(20)), true);
  assert.equal(keyMatches('a'.repeat(20), 'b'.repeat(20)), false);
  assert.equal(keyMatches('', ''), false);
  assert.equal(linkError('peer answered 403'), 'PAIR KEY REFUSED');
  assert.equal(linkError('fetch failed'), 'NO ANSWER');
});

test('sACN: a follower sends below the show priority; a syncing copy sends nothing', () => {
  const show = { output: { sourceName: 'test', rateHz: 40 }, spaces: { a: { id: 'a', universes: { 1: { priority: 150 } } } } };
  const sent = [];
  const socket = { send: (buf, port, ip, cb) => { sent.push(buf.readUInt8(108)); cb?.(); }, close() {} };
  const out = new SacnOutput({ show, frame: () => ({ a: { 1: new Uint8Array(512) } }), socket });
  out.tick(); assert.deepEqual(sent, [150]);
  out.priorityOffset = 10; out.tick(); assert.deepEqual(sent, [150, 140]);
  out.hold = true; out.tick(); assert.deepEqual(sent, [150, 140]);
});

async function copy(name, edit = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `qlx-pair-${name}-`));
  const show = path.join(dir, 'show.qlx.json');
  const doc = JSON.parse(fs.readFileSync('test/fixtures/sample-show.qlx.json', 'utf8'));
  edit?.(doc);
  fs.writeFileSync(show, JSON.stringify(doc));
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  const call = async (p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${s.port}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } : { headers });
    return { status: r.status, ...(await r.json()) };
  };
  const pin = { 'x-qlx-setup': (await call('/api/setup/unlock', { pin: '2468' })).key };
  return { s, dir, call, pin, addr: `127.0.0.1:${s.port}` };
}

test('pair: set up through the API, follow, forward, one run per wire input, hand over, take over', async () => {
  const A = await copy('a'), B = await copy('b');
  try {
    // Setup is behind the PIN; reading the status is not.
    assert.equal((await A.call('/api/pair', { set: { enabled: true } })).status, 403);
    assert.equal((await A.call('/api/pair')).paired, false);
    const key = (await A.call('/api/pair/newkey', {}, A.pin)).key;
    assert.match(key, /^[A-Za-z0-9_-]{16,}$/);
    // Before B is set up, TEST reaches it but it is not paired.
    const t0 = await A.call('/api/pair/test', { peer: B.addr, key, node: 'A' }, A.pin);
    assert.equal(t0.ok, false); assert.equal(t0.message, 'PEER NOT PAIRED YET');
    assert.equal((await A.call('/api/pair', { set: { enabled: true, node: 'A', peer: B.addr, key } }, A.pin)).message, 'PAIRED AS A');
    assert.equal(A.s.pairStatus().role, 'leader', 'a running copy keeps the lead while it pairs');
    // Wrong key from B: reachable, refused.
    assert.equal((await B.call('/api/pair/test', { peer: A.addr, key: 'x'.repeat(24), node: 'B' }, B.pin)).message, 'PAIR KEY MISMATCH');
    const t1 = await B.call('/api/pair/test', { peer: A.addr, key, node: 'B' }, B.pin);
    assert.equal(t1.ok, true); assert.equal(t1.node, 'A'); assert.equal(t1.role, 'leader');
    assert.equal((await B.call('/api/pair/test', { peer: A.addr, key, node: 'A' }, B.pin)).ok, false, 'both copies A');
    // The peer API is closed without the key.
    assert.equal((await A.call('/api/peer/sync', { node: 'X' })).status, 403);

    // A takes NIGHT before B pairs. B takes A's state and A's show (its own kept in history).
    A.s.engine.exec({ op: 'fire', look: 'night' });
    assert.equal((await B.call('/api/pair', { set: { enabled: true, node: 'B', peer: A.addr, key } }, B.pin)).ok, true);
    assert.ok(await until(() => B.s.pairStatus().role === 'follower' && A.s.pairStatus().peer?.ok));
    assert.ok(await until(() => B.s.engine.status().interview.look === 'night'), 'state copied');
    assert.equal(fs.existsSync(path.join(B.dir, 'show.history')), true, 'B kept its own show in history');
    assert.equal(B.s.pairStatus().leader, 'A');
    assert.equal((await B.call('/api/pair')).role, 'follower');

    // A command on B's panel runs on A.
    const r = await B.call('/api/command', { cmd: { op: 'fire', look: 'day' } });
    assert.equal(r.forwarded, true); assert.equal(r.message, 'SENT TO A');
    assert.ok(await until(() => A.s.engine.status().interview.look === 'day'));
    assert.ok(await until(() => B.s.engine.status().interview.look === 'day'));
    // Show edits on the follower go to the leader; an import there is refused.
    assert.match(B.s.engine.replaceDoc(B.s.engine.doc, 'IMPORT').message, /^FOLLOWER: IMPORT ON A/);

    // A RossTalk line both copies get: B holds it, A runs it once, B matches it.
    const runs = () => A.s.engine.log.filter(e => e.input === 'RossTalk "TAKE night"' && e.ok && e.message !== 'HELD FOR A').length;
    const before = runs();
    assert.equal(B.s.pair.submit({ op: 'fire', look: 'night' }, { input: 'RossTalk "TAKE night"', by: 'rosstalk' }, 'rosstalk|TAKE night#0').message, 'HELD FOR A');
    A.s.pair.submit({ op: 'fire', look: 'night' }, { input: 'RossTalk "TAKE night"', by: 'rosstalk' }, 'rosstalk|TAKE night#0');
    assert.ok(await until(() => B.s.pairStatus().pending === 0));
    await wait(1000);   // past forwardAfterMs: nothing forwarded a second time
    assert.equal(runs() - before, 1);

    // HAND OVER from the follower's panel (PIN).
    assert.equal((await B.call('/api/pair/handover', {})).status, 403);
    const ho = await B.call('/api/pair/handover', {}, B.pin);
    assert.equal(ho.ok, true); assert.equal(ho.message, 'B LEADS');
    assert.ok(await until(() => A.s.pairStatus().role === 'follower' && B.s.pairStatus().role === 'leader'));

    // B stops: A takes the lead after failoverMs.
    await B.s.close();
    const at = Date.now();
    assert.ok(await until(() => A.s.pairStatus().role === 'leader', 5000));
    assert.ok(Date.now() - at >= 1000, 'not before the failover time');
    assert.equal(A.s.pairStatus().peer.ok, false);

    // UNPAIR: single copy again.
    assert.equal((await A.call('/api/pair', { set: { enabled: false } }, A.pin)).message, 'UNPAIRED');
    assert.equal(A.s.pairStatus().paired, false);
    assert.equal(JSON.parse(fs.readFileSync(path.join(A.dir, 'show.pair.json'), 'utf8')).enabled, false);
  } finally {
    await A.s.close(); await B.s.close().catch(() => {});
  }
});

test('pair: --node/--peer/--pair-key start a copy paired, read-only in SETUP > PAIR', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-pair-cli-'));
  const show = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('test/fixtures/sample-show.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false,
    node: 'b', peer: '127.0.0.1:9', pairKey: 'k'.repeat(24) });
  try {
    const st = s.pairStatus();
    assert.equal(st.paired, true); assert.equal(st.node, 'B'); assert.equal(st.role, 'syncing', 'a copy starting paired syncs first');
    assert.ok(await until(() => s.pairStatus().role === 'leader', 6000), 'leads when the peer never answers');
    const base = `http://127.0.0.1:${s.port}`;
    const key = (await (await fetch(`${base}/api/setup/unlock`, { method: 'POST', body: JSON.stringify({ pin: '2468' }) })).json()).key;
    const r = await (await fetch(`${base}/api/pair`, { method: 'POST', headers: { 'x-qlx-setup': key }, body: JSON.stringify({ set: { enabled: false } }) })).json();
    assert.equal(r.ok, false); assert.match(r.message, /--peer/);
  } finally { await s.close(); }
});

// AC, Dec 13: a copy paired with its own address stayed SYNC forever (it answered its own polls, so it never timed
// out, and both ends were node A, so neither led). Every command went to "the leader", which was itself, and was
// never run: CLEAR and RELEASE did nothing and the programmer came back after a restart.
const freePort = async () => { const net = await import('node:net'); return new Promise(ok => { const srv = net.createServer().listen(0, '127.0.0.1', () => { const p = srv.address().port; srv.close(() => ok(p)); }); }); };
const progCount = s => s.engine.status().interview.programmer;

test('pair: a peer address that is this copy is refused in SETUP > PAIR and TEST', async () => {
  const A = await copy('self');
  try {
    const key = (await A.call('/api/pair/newkey', {}, A.pin)).key;
    const t = await A.call('/api/pair/test', { peer: A.addr, key, node: 'A' }, A.pin);
    assert.equal(t.ok, false); assert.equal(t.message, 'PEER IS THIS COPY');
    const r = await A.call('/api/pair', { set: { enabled: true, node: 'A', peer: A.addr, key } }, A.pin);
    assert.equal(r.ok, false); assert.equal(r.message, 'PEER IS THIS COPY');
    assert.equal(A.s.pairStatus().paired, false);
  } finally { await A.s.close(); }
});

test('pair: a pair file pointing at this copy is ignored at start; it runs alone, says so, and CLEAR sticks', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-pair-self-'));
  const show = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('test/fixtures/sample-show.qlx.json', show);
  const port = await freePort();
  fs.writeFileSync(path.join(dir, 'show.pair.json'), JSON.stringify({ enabled: true, node: 'A', peer: `127.0.0.1:${port}`, key: 'k'.repeat(24) }));
  const start = () => startLookServer({ show, port, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  let s = await start();
  try {
    const st = s.pairStatus();
    assert.equal(st.paired, false, 'not started');
    assert.equal(st.ignored, 'PAIR FILE POINTS AT THIS COPY · IGNORED');
    assert.ok(s.engine.log.some(e => e.message === 'PAIR FILE POINTS AT THIS COPY · IGNORED'));
    const view = await (await fetch(`http://127.0.0.1:${port}/api/pair`)).json();
    assert.equal(view.output.warnings[0], 'PAIR FILE POINTS AT THIS COPY · IGNORED', 'first line on the output banner');
    assert.equal(s.engine.exec({ op: 'set', space: 'interview', layer: 'programmer', targets: ['fix:key-l', 'fix:fill'], values: { intensity: 99 } }).ok, true);
    assert.equal(progCount(s), 2);
    const r = await (await fetch(`http://127.0.0.1:${port}/api/cmd`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client: 't', mode: 'edit', space: 'interview', line: 'CLEAR' }) })).json();
    assert.equal(r.ok, true); assert.equal(r.message, 'CLEARED PROGRAMMER');
    assert.equal(progCount(s), 0);
    await s.close();
    s = await start();
    assert.equal(progCount(s), 0, 'still clear after a restart');
    assert.equal(s.pairStatus().ignored, 'PAIR FILE POINTS AT THIS COPY · IGNORED');
  } finally { await s.close(); }
});

test('pair: own address check: loopback, own host name and interfaces on this port; another port is a real copy', () => {
  assert.equal(pointsAtSelf('http://127.0.0.1:8080', 8080), true);
  assert.equal(pointsAtSelf('http://localhost:8080', 8080), true);
  assert.equal(pointsAtSelf('http://127.0.0.2:8080', 8080), true);
  assert.equal(pointsAtSelf('http://[::1]:8080', 8080), true);
  assert.equal(pointsAtSelf(`http://${os.hostname()}:8080`, 8080), true);
  const ip = Object.values(os.networkInterfaces()).flat().find(a => a && a.family === 'IPv4' && !a.internal)?.address;
  if (ip) assert.equal(pointsAtSelf(`http://${ip}:8080`, 8080), true);
  assert.equal(pointsAtSelf('http://127.0.0.1:8081', 8080), false, 'second copy on this machine');
  assert.equal(pointsAtSelf('http://203.0.113.7:8080', 8080), false);
});

test('pair: TEST and the PAIR view show host and instance id on both ends before linking', async () => {
  const A = await copy('id-a'), B = await copy('id-b');
  try {
    const key = (await A.call('/api/pair/newkey', {}, A.pin)).key;
    assert.equal((await B.call('/api/pair', { set: { enabled: true, node: 'B', peer: A.addr, key } }, B.pin)).ok, true);
    const view = await A.call('/api/pair');
    assert.equal(view.self.host, os.hostname()); assert.match(view.self.instance, /^[0-9a-f-]{36}$/); assert.equal(view.self.port, A.s.port);
    const t = await A.call('/api/pair/test', { peer: B.addr, key, node: 'A' }, A.pin);
    assert.equal(t.ok, true);
    assert.equal(t.host, os.hostname()); assert.equal(t.instance, (await B.call('/api/pair')).self.instance);
    assert.notEqual(t.instance, view.self.instance);
    assert.ok(t.show);
    const self = await A.call('/api/pair/test', { peer: `localhost:${A.s.port}`, key, node: 'A' }, A.pin);
    assert.equal(self.ok, false); assert.equal(self.message, 'PEER IS THIS COPY');
  } finally { await A.s.close(); await B.s.close(); }
});

test('pair: SIMULATE FAILOVER runs an in-memory pair, PIN only, and leaves the live copy alone', async () => {
  const A = await copy('sim');
  try {
    A.s.engine.exec({ op: 'fire', look: 'night' });
    A.s.engine.exec({ op: 'set', space: 'interview', layer: 'programmer', targets: ['fix:key-l'], values: { intensity: 40 } });
    const seq = A.s.engine.runtime.seq, st = JSON.stringify(A.s.engine.state());
    assert.equal((await A.call('/api/pair/simulate', {})).status, 403);
    const r = await A.call('/api/pair/simulate', {}, A.pin);
    assert.equal(r.ok, true, JSON.stringify(r.steps));
    assert.deepEqual(r.steps.map(x => x.label), ['BACKUP FOLLOWS', 'OUTPUT MATCH', 'BACKUP TAKES LEAD', 'OUTPUT AFTER TAKEOVER', 'NEW LEADER RUNS COMMANDS']);
    assert.ok(r.takeoverMs <= r.failoverMs + 600, `takeover ${r.takeoverMs}`);
    assert.ok(r.channels > 0);
    assert.equal(A.s.engine.runtime.seq, seq); assert.equal(JSON.stringify(A.s.engine.state()), st, 'live state untouched');
    assert.equal(A.s.pairStatus().paired, false);
    assert.equal(fs.existsSync(path.join(A.dir, 'show.pair.json')), false, 'no pair file');
    assert.ok(A.s.engine.log.some(e => /^SIMULATE FAILOVER · PASS/.test(e.message)));
  } finally { await A.s.close(); }
});

test('pair: with no leader answering, a command is refused, not reported as sent', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-pair-noleader-'));
  const show = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('test/fixtures/sample-show.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false,
    node: 'b', peer: '127.0.0.1:9', pairKey: 'k'.repeat(24) });
  try {
    assert.equal(s.pairStatus().role, 'syncing');
    const r = s.engine.exec({ op: 'clear', space: 'interview', layer: 'programmer' });
    assert.equal(r.ok, false); assert.equal(r.message, 'NO LEADER · NOT RUN');
  } finally { await s.close(); }
});

test('pair: Companion presses on either copy run on the leader; HAND OVER key needs two presses; PAIR key', async () => {
  const deck = doc => { doc.decks = { pcr: { name: 'PCR', model: 'mk2', pages: [{ name: 'P1', keys: { 0: { do: 'look', id: 'day' }, 1: { do: 'look', id: 'night' }, 2: { do: 'handover' }, 3: { do: 'pair' } } }] } }; };
  const A = await copy('ca', deck), B = await copy('cb', deck);
  try {
    const key = (await A.call('/api/pair/newkey', {}, A.pin)).key;
    await A.call('/api/pair', { set: { enabled: true, node: 'A', peer: B.addr, key } }, A.pin);
    await B.call('/api/pair', { set: { enabled: true, node: 'B', peer: A.addr, key } }, B.pin);
    assert.ok(await until(() => B.s.pairStatus().role === 'follower' && A.s.pairStatus().peer?.ok));
    const press = (X, k) => X.call(`/api/deck/press?deck=pcr&page=0&key=${k}`);

    // What Companion reads: each copy's role, and which copy leads.
    let va = await A.call('/api/companion'), vb = await B.call('/api/companion');
    assert.deepEqual([va.pair_lead, va.pair_leader, va.pair_role, va.pair_text], [1, 'A', 'leader', 'A LEAD · B OK']);
    assert.deepEqual([vb.pair_lead, vb.pair_leader, vb.pair_role, vb.pair_text], [0, 'A', 'follower', 'B FOLLOW · A OK']);
    assert.equal(va.pair_term, vb.pair_term);

    // A key pressed on the follower (Companion routed to B) runs on the leader.
    const r = await press(B, 0);
    assert.equal(r.forwarded, true); assert.equal(r.message, 'SENT TO A');
    assert.ok(await until(() => A.s.engine.status().interview.look === 'day'));
    assert.ok(await until(() => B.s.engine.status().interview.look === 'day'));
    assert.equal((await press(A, 1)).ok, true);
    assert.ok(await until(() => B.s.engine.status().interview.look === 'night'));

    // PAIR key: status only.
    assert.equal((await press(B, 3)).message, 'B FOLLOW · A OK');

    // HAND OVER key on the follower: first press arms (Companion lights it), second hands over.
    const arm = await press(B, 2);
    assert.equal(arm.armed, true); assert.equal(arm.message, 'HAND OVER ARMED · PRESS AGAIN');
    assert.equal((await B.call('/api/companion')).pair_armed, 1);
    assert.equal(A.s.pairStatus().role, 'leader', 'one press does nothing');
    const ho = await press(B, 2);
    assert.equal(ho.ok, true); assert.equal(ho.message, 'B LEADS');
    assert.ok(await until(() => A.s.pairStatus().role === 'follower' && B.s.pairStatus().role === 'leader'));
    vb = await B.call('/api/companion');
    assert.deepEqual([vb.pair_lead, vb.pair_leader, vb.pair_armed], [1, 'B', 0]);
    assert.ok(B.s.engine.log.some(e => /^HAND OVER · B LEADS$/.test(e.message)), 'logged');

    // An armed press times out.
    const t0 = Date.now(); assert.equal((await press(B, 2)).armed, true);
    await wait(Math.max(0, 3100 - (Date.now() - t0)));
    assert.equal((await press(B, 2)).armed, true, 'armed again, not handed over');
    assert.equal(B.s.pairStatus().role, 'leader');

    // The leader stops: the follower takes over and Companion's presses there run at once.
    await B.s.close();
    assert.ok(await until(() => A.s.pairStatus().role === 'leader', 5000));
    va = await A.call('/api/companion');
    assert.deepEqual([va.pair_lead, va.pair_peer_ok, va.pair_text], [1, 0, 'A LEAD · B DOWN']);
    const after = await press(A, 0);
    assert.equal(after.forwarded, undefined); assert.equal(after.ok, true);
    assert.equal(A.s.engine.status().interview.look, 'day');
  } finally {
    await A.s.close(); await B.s.close().catch(() => {});
  }
});

test('pair: PAIR and HAND OVER keys on a copy that is not paired', async () => {
  const deck = doc => { doc.decks = { pcr: { name: 'PCR', model: 'mini', pages: [{ name: 'P1', keys: { 0: { do: 'handover' }, 1: { do: 'pair' } } }] } }; };
  const X = await copy('cx', deck);
  try {
    assert.equal((await X.call('/api/deck/press?deck=pcr&page=0&key=0')).message, 'NOT PAIRED');
    assert.equal((await X.call('/api/deck/press?deck=pcr&page=0&key=1')).message, 'NO PAIR');
    const v = await X.call('/api/companion');
    assert.deepEqual([v.pair_on, v.pair_lead, v.pair_role, v.pair_text], [0, 1, 'single', 'NO PAIR']);
  } finally { await X.s.close(); }
});

const untilA = async (fn, ms = 4000) => { const t0 = Date.now(); while (!await fn()) { if (Date.now() - t0 > ms) return false; await wait(50); } return true; };
test('pair: KILL on the leader silences both copies; RELEASE on the follower releases both; no takeover', async () => {
  const A = await copy('ka'), B = await copy('kb');
  try {
    const key = (await A.call('/api/pair/newkey', {}, A.pin)).key;
    await A.call('/api/pair', { set: { enabled: true, node: 'A', peer: B.addr, key } }, A.pin);
    await B.call('/api/pair', { set: { enabled: true, node: 'B', peer: A.addr, key } }, B.pin);
    assert.ok(await until(() => B.s.pairStatus().role === 'follower' && A.s.pairStatus().peer?.ok));
    assert.equal((await A.call('/api/outputs/kill', { how: 'stop' })).status, 403, 'KILL is behind the Setup PIN');
    const k = await A.call('/api/outputs/kill', { how: 'stop' }, A.pin);
    assert.equal(k.ok, true, k.message); assert.match(k.message, /^OUTPUT KILLED · STOPPED/);
    assert.ok(await untilA(async () => (await B.call('/api/outputs')).kill?.how === 'stop'), 'the follower copies the kill');
    const st = await B.call('/api/outputs');
    assert.equal(st.output.label, 'OUTPUT OFF'); assert.match(st.output.reason, /^KILLED/);
    const c = await A.call('/api/companion');
    assert.equal(c.out_killed, 1); assert.equal(c.out_state, 'OUTPUT OFF');
    await wait(1600);
    assert.equal(B.s.pairStatus().role, 'follower', 'a killed leader is still the leader');
    const r = await B.call('/api/outputs/release', {}, B.pin);
    assert.equal(r.ok, true, r.message);
    assert.ok(await untilA(async () => !(await A.call('/api/outputs')).kill && !(await B.call('/api/outputs')).kill), 'both released');
    assert.equal((await A.call('/api/outputs', { set: { kill: { how: 'stop' } } }, A.pin)).ok, false, 'kill only through its own route');
  } finally {
    await A.s.close(); await B.s.close();
  }
});
