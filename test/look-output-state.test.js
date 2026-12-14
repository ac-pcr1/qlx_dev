// Output state (src/look/output-state.js) and the priority / KILL settings behind the full-time banner, SETUP > PAIR
// and SETUP > OUTPUTS: what goes out live and standby against another console (e.g. Eos as backup), who holds each
// universe, KILL with stop or stream terminated, and the pair-wide kill.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { priorityPlan, controlOf, outputStatus, selfAddress, hostText } from '../src/look/output-state.js';
import { normalizeOutputs, defaultOutputs, editOutputs, outputsView, OutputsHost, parsePriority, senderTargets } from '../src/look/outputs.js';
import { SacnOutput } from '../src/look/output.js';
import { parsePacket } from '../src/sacn.js';

const ok = r => { assert.equal(r.ok, true, r.message); return r.cfg; };
const U4 = [1, 2, 3, 4].map(u => ({ u, priority: 100 }));
const ALL = [{ name: 'OS ROUTE', priority: null, universes: null }];

test('priority plan: QLX 100 over Eos 90, standby offset, warnings and the largest safe offset', () => {
  const eos = { name: 'EOS', priority: 90 };
  let p = priorityPlan({ universes: U4, targets: ALL, other: eos });
  assert.deepEqual(p.rows[0], { u: 1, show: 100, live: [100], standby: null, sent: true });
  assert.deepEqual(p.warnings, []);
  assert.equal(p.maxOffset, 9);
  p = priorityPlan({ universes: U4, targets: ALL, other: eos, pairOffset: 10 });
  assert.deepEqual(p.rows[0].standby, [90]);
  assert.deepEqual(p.warnings, ['U 1-4: STANDBY 90 = EOS 90 · EOS TAKES THE RIG BEFORE THE BACKUP DOES']);
  p = priorityPlan({ universes: U4, targets: ALL, other: eos, pairOffset: 5 });
  assert.deepEqual(p.rows[0].standby, [95]);
  assert.deepEqual(p.warnings, []);
  p = priorityPlan({ universes: U4, targets: ALL, other: { name: 'EOS', priority: 100 } });
  assert.deepEqual(p.warnings, ['U 1-4: LIVE 100 = EOS 100 · HTP MERGE WITH EOS']);
  p = priorityPlan({ universes: U4, targets: ALL, other: eos, mode: 'backup' });
  assert.deepEqual(p.rows[0].live, [90], 'mode BACKUP sends 10 below');
  assert.match(p.warnings[0], /LIVE 90 = EOS 90/);
  // Pair and mode BACKUP do not add: the larger offset wins.
  p = priorityPlan({ universes: U4, targets: ALL, mode: 'backup', pairOffset: 5 });
  assert.deepEqual(p.rows[0].standby, [90]);
});

test('priority plan: a target priority overrides the show; a universe no target sends is named', () => {
  const p = priorityPlan({ universes: [{ u: 1, priority: 150 }, { u: 2, priority: 150 }, { u: 9, priority: 150 }],
    targets: [{ name: 'LX', priority: 120, universes: [1] }, { name: 'PCR', priority: null, universes: [1, 2] }], other: { name: 'EOS', priority: 100 } });
  assert.deepEqual(p.rows.map(r => [r.u, r.live]), [[1, [120, 150]], [2, [150]], [9, []]]);
  assert.equal(p.maxOffset, 19, 'the lowest live priority bounds the offset');
  assert.deepEqual(p.warnings, ['U 9: NO TARGET SENDS IT']);
});

test('who holds the rig: self, the pair peer, another console, HTP ties, split universes', () => {
  const names = { peer: 'QLX B', peerLabel: 'QLX B' };
  assert.deepEqual(controlOf({ universes: [1, 2], own: { 1: 100, 2: 100 }, sources: [{ name: 'ETC Eos', priority: 90, u: 1 }], names, self: 'QLX A' }).text, 'QLX A');
  let c = controlOf({ universes: [1, 2], own: {}, sources: [{ name: 'ETC Eos', priority: 90, u: 1 }, { name: 'ETC Eos', priority: 90, u: 2 }], names, self: 'QLX A' });
  assert.equal(c.text, 'ETC EOS'); assert.equal(c.kind, 'other');
  c = controlOf({ universes: [1], own: { 1: 90 }, sources: [{ name: 'ETC Eos', priority: 90, u: 1 }], names, self: 'QLX A' });
  assert.equal(c.text, 'HTP QLX A + ETC EOS'); assert.equal(c.kind, 'tie');
  c = controlOf({ universes: [1, 2], own: { 1: 140, 2: 140 }, sources: [{ name: 'QLX B', priority: 150, u: 1 }, { name: 'QLX B', priority: 150, u: 2 }], names, self: 'QLX A' });
  assert.equal(c.text, 'QLX B'); assert.equal(c.kind, 'peer');
  c = controlOf({ universes: [1, 2, 3], own: { 1: 100 }, sources: [{ name: 'Eos', priority: 90, u: 2 }], names, self: 'QLX A' });
  assert.equal(c.text, 'QLX A U1 · EOS U2 · NONE U3'); assert.equal(c.kind, 'mixed');
});

test('banner: LIVE / STANDBY / OUTPUT OFF from what was sent, primary and secondary, Eos as backup', () => {
  const now = 10_000, sent = (offset, pri = 100) => ({ at: now - 100, universes: { 1: [pri - offset], 2: [pri - offset] }, offset });
  let s = outputStatus({ lastSend: sent(0), now, other: { name: 'EOS', priority: 90 }, universes: [1, 2], selfUrl: 'http://10.0.0.5:8081' });
  assert.equal(s.label, 'LIVE'); assert.equal(s.priority, '100'); assert.equal(s.universes, '1-2');
  assert.equal(s.primary, null); assert.deepEqual(s.backup, { name: 'EOS', priority: 90 });
  const pair = { paired: true, node: 'B', role: 'follower', peer: { node: 'A', role: 'leader', ok: true } };
  s = outputStatus({ lastSend: sent(10), now, pair, pairCfg: { peer: 'http://10.0.0.5:8081' }, selfUrl: 'http://10.0.0.6:8081', universes: [1, 2] });
  assert.equal(s.label, 'STANDBY'); assert.equal(s.reason, '−10 BELOW SHOW'); assert.equal(s.priority, '90');
  assert.deepEqual([s.primary.node, s.primary.url, s.primary.self, s.secondary.node, s.secondary.self], ['A', '10.0.0.5:8081', false, 'B', true]);
  s = outputStatus({ lastSend: sent(0), now: now + 5000, universes: [1, 2] });
  assert.deepEqual([s.label, s.reason], ['OUTPUT OFF', 'NOTHING SENT'], 'a stale send is not live');
  s = outputStatus({ lastSend: sent(0), now, kill: { how: 'terminate' } });
  assert.deepEqual([s.state, s.reason], ['off', 'KILLED · TERMINATED']);
  s = outputStatus({ lastSend: sent(0), now, hold: true });
  assert.equal(s.reason, 'SYNCING · HELD');
  // Another console holding the rig while this copy is live is named first.
  s = outputStatus({ lastSend: sent(0), now, control: { text: 'HTP QLX + EOS', kind: 'tie' } });
  assert.equal(s.warnings[0], 'RIG: HTP QLX + EOS');
  s = outputStatus({ lastSend: sent(10), now, pair, control: { text: 'QLX A', kind: 'peer' } });
  assert.deepEqual(s.warnings, [], 'the follower expects the leader to hold the rig');
  assert.equal(selfAddress([{ ip: '172.16.4.1', netmask: '255.255.0.0' }, { ip: '10.0.0.6', netmask: '255.0.0.0' }], 'http://10.0.0.5:8081'), '10.0.0.6');
  assert.equal(hostText('http://10.0.0.5:8081/'), '10.0.0.5:8081');
});

test('OUTPUTS settings: target priority, other console, kill and release', () => {
  assert.equal(parsePriority('', 'X'), null); assert.equal(parsePriority('SHOW', 'X'), null); assert.equal(parsePriority('120', 'X'), 120);
  assert.throws(() => parsePriority(201, 'X'), /0-200/);
  let cfg = defaultOutputs();
  const id = cfg.targets[0].id;
  cfg = ok(editOutputs(cfg, { id, set: { priority: 120 } }));
  assert.equal(cfg.targets[0].priority, 120);
  assert.equal(senderTargets(cfg, []).find(t => t.id === id).priority, 120);
  cfg = ok(editOutputs(cfg, { id, set: { priority: null } }));
  assert.equal(cfg.targets[0].priority ?? null, null);
  const r = editOutputs(cfg, { other: { name: 'eos', priority: 90 } });
  cfg = ok(r); assert.deepEqual(cfg.other, { name: 'EOS', priority: 90 }); assert.equal(r.message, 'OTHER CONSOLE EOS 90');
  assert.equal(editOutputs(cfg, { other: { name: 'EOS', priority: 300 } }).ok, false);
  cfg = ok(editOutputs(cfg, { kill: { how: 'terminate', by: 'AC' } }));
  assert.equal(cfg.kill.how, 'terminate'); assert.equal(cfg.kill.by, 'AC');
  const v = outputsView(cfg, []);
  assert.equal(v.summary, 'KILLED'); assert.equal(v.targets[0].state, 'killed');
  cfg = ok(editOutputs(cfg, { release: true }));
  assert.equal(cfg.kill ?? null, null);
  assert.deepEqual(normalizeOutputs(JSON.parse(JSON.stringify(ok(editOutputs(cfg, { kill: { how: 'stop' } }))))).kill.how, 'stop', 'kill survives a restart');
});

// A fake socket: every packet the sender hands it, parsed.
const fakeSock = () => { const got = []; return { got, send(buf, port, ip, cb) { got.push(parsePacket(buf)); cb?.(); }, close() {} }; };
const SHOW = { output: { sourceName: 'QLX', rateHz: 40 }, spaces: { a: { id: 'a', universes: { 1: { priority: 100 }, 2: { priority: 100 } } } } };
const FRAME = () => ({ a: { 1: new Uint8Array(512).fill(5), 2: new Uint8Array(512).fill(5) } });

test('sender: kill sends nothing; stream terminated is three packets per universe; standby offset; lastSend', () => {
  let t = 1000;
  const sock = fakeSock();
  const out = new SacnOutput({ show: SHOW, socket: sock, frame: FRAME, now: () => t });
  out.tick();
  assert.deepEqual(sock.got.map(p => [p.universe, p.priority, p.terminated]), [[1, 100, false], [2, 100, false]]);
  assert.deepEqual(out.lastSend, { at: 1000, universes: { 1: [100], 2: [100] }, offset: 0 });
  out.priorityOffset = 10; t = 1100; sock.got.length = 0;
  out.tick();
  assert.deepEqual(sock.got.map(p => p.priority), [90, 90]);
  assert.equal(out.lastSend.offset, 10);
  out.priorityOffset = 0; out.killed = true; sock.got.length = 0; t = 1200;
  out.tick();
  assert.equal(sock.got.length, 0, 'killed: nothing on the wire');
  assert.equal(out.lastSend.at, 1100, 'lastSend not refreshed while killed');
  out.terminateAll();
  assert.equal(sock.got.length, 6);
  assert.ok(sock.got.every(p => p.terminated), 'option bit 6 on all three');
  sock.got.length = 0;
  out.stop();
  assert.equal(sock.got.length, 0, 'stop while killed sends no second terminate');
});

test('OutputsHost: kill with terminate sends it once; release sends again; adoptKill from the pair leader persists', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-kill-'));
  const sock = fakeSock();
  const out = new SacnOutput({ show: SHOW, socket: sock, frame: FRAME });
  out.setTargets = () => {};   // keep the injected socket
  const host = new OutputsHost({ dir, out, adapters: () => [], pollMs: 0 });
  out.tick();
  const before = sock.got.length;
  assert.ok(before > 0);
  let r = host.edit({ kill: { how: 'terminate', by: 'T' } });
  assert.equal(r.ok, true, r.message);
  assert.equal(out.killed, true);
  assert.equal(sock.got.slice(before).filter(p => p.terminated).length, 6);
  out.tick();
  assert.equal(sock.got.length, before + 6);
  r = host.edit({ release: true });
  assert.equal(out.killed, false);
  out.tick();
  assert.equal(sock.got.length, before + 8);
  assert.equal(host.adoptKill({ how: 'stop', at: new Date().toISOString(), by: 'PAIR A' }), true);
  assert.equal(out.killed, true);
  assert.equal(host.adoptKill({ how: 'stop', at: host.kill.at, by: 'PAIR A' }), false, 'same kill: no change');
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'outputs.json'), 'utf8')).kill.how, 'stop');
  assert.equal(host.adoptKill(null), true); assert.equal(out.killed, false);
});
