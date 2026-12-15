// SETUP > OUTPUTS (src/look/outputs.js): named network targets from the show-type profile, outputs.json made from
// sacn-out.json, remap that keeps the name, per-target RDM (never on sACN), the multi-homed sender (one socket per
// target, its own universes, Art-Net beside sACN), and the panel's API on a real look server.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dgram from 'node:dgram';
import { startLookServer } from '../src/look/server.js';
import { SacnOutput, buildArtDmx, ARTNET_PORT } from '../src/look/output.js';
import { parsePacket, SACN_PORT } from '../src/sacn.js';
import {
  normalizeOutputs, defaultOutputs, migrateSacnOut, sacnOutProjection, applyProfile, editOutputs, resolveTarget, senderTargets,
  outputsView, OutputsHost, parseUniverses, universesText, inCidr, directedBroadcast, listAdapters, profileFor,
} from '../src/look/outputs.js';

const NICS = [{ name: 'LX', ip: '10.101.1.5', netmask: '255.0.0.0' }, { name: 'LAN', ip: '172.16.4.166', netmask: '255.255.252.0' }];
const wait = ms => new Promise(r => setTimeout(r, ms));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-outputs-'));
const ok = r => { assert.equal(r.ok, true, r.message); return r.cfg; };

test('helpers: universes, subnets, broadcast, adapter list', () => {
  assert.equal(parseUniverses('ALL'), null);
  assert.deepEqual(parseUniverses('1-4,9'), [1, 2, 3, 4, 9]);
  assert.deepEqual(parseUniverses([3, '1']), [1, 3]);
  assert.throws(() => parseUniverses('0-2'), /BAD/);
  assert.equal(universesText([1, 2, 3, 4, 9]), '1-4,9');
  assert.equal(universesText(null), 'ALL');
  assert.equal(inCidr('10.101.1.5', '10.0.0.0/8'), true);
  assert.equal(inCidr('172.16.4.166', '10.0.0.0/8'), false);
  assert.equal(inCidr('1.2.3.4', '0.0.0.0/0'), true);
  assert.equal(directedBroadcast('10.101.1.5', '255.0.0.0'), '10.255.255.255');
  assert.equal(directedBroadcast('172.16.4.166', '255.255.252.0'), '172.16.7.255');
  assert.equal(directedBroadcast('172.16.4.166', null), '255.255.255.255');
  assert.deepEqual(listAdapters({ lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }], 'Ethernet 2': [{ address: '10.1.1.2', netmask: '255.255.0.0', family: 'IPv4', internal: false }, { address: 'fe80::1', family: 'IPv6' }] }),
    [{ name: 'Ethernet 2', ip: '10.1.1.2', netmask: '255.255.0.0' }]);
});

test('defaults and migration: OS route as today, --iface, sacn-out.json both ways', () => {
  assert.deepEqual(defaultOutputs().targets.map(t => [t.name, t.enabled, t.bind.strategy]), [['OS ROUTE', true, 'route']]);
  assert.deepEqual(defaultOutputs({ iface: '10.101.1.5' }).targets.map(t => [t.name, t.enabled]), [['OS ROUTE', false], ['NIC 10.101.1.5', true]]);
  assert.deepEqual(migrateSacnOut({ mode: 'backup', nics: null }).targets.map(t => t.name), ['OS ROUTE']);
  const m = migrateSacnOut({ mode: 'backup', nics: ['172.16.4.166', '10.101.1.5', 'x'] });
  assert.equal(m.mode, 'backup');
  assert.deepEqual(m.targets.map(t => [t.name, t.enabled, t.bind.ipv4 ?? null]), [['OS ROUTE', false, null], ['NIC 10.101.1.5', true, '10.101.1.5'], ['NIC 172.16.4.166', true, '172.16.4.166']]);
  assert.deepEqual(sacnOutProjection(m), { mode: 'backup', nics: ['10.101.1.5', '172.16.4.166'] });
  assert.deepEqual(sacnOutProjection(defaultOutputs()), { mode: 'on', nics: null });
  assert.deepEqual(normalizeOutputs({ mode: 'loud', targets: [{ name: 'a', bind: { strategy: 'route' } }, { name: 'b', bind: { strategy: 'route' } }] }).targets.length, 1);
});

test('show-type profile: TV studio is ETC and PCR with a third slot; corporate LOBBY; remote one row', () => {
  const tv = applyProfile(defaultOutputs(), 'tv-studio');
  assert.deepEqual(tv.added, ['ETC', 'PCR']);
  assert.deepEqual(tv.cfg.targets.map(t => [t.role, t.name, resolveTarget(t, NICS).state]), [['route', 'OS ROUTE', 'ok'], ['plant', 'ETC', 'unbound'], ['control', 'PCR', 'unbound']]);
  assert.deepEqual(applyProfile(tv.cfg, 'tv-studio').added, [], 'idempotent by role');
  assert.deepEqual(applyProfile(defaultOutputs(), 'corporate').added, ['ETC', 'LOBBY']);
  assert.deepEqual(applyProfile(defaultOutputs(), 'remote').added, ['ETC']);
  assert.equal(profileFor('').kind, 'tv-studio');
  const v = outputsView(tv.cfg, NICS, { showKind: 'tv-studio' });
  assert.equal(v.optionalSlot, true);
  assert.equal(outputsView(tv.cfg, NICS, { showKind: 'corporate' }).optionalSlot, false);
  // the optional third network is added by hand, named, and then the slot goes
  const third = ok(editOutputs(tv.cfg, { add: { name: 'Studio VLAN', role: 'optional', ipv4: '172.16.4.166', universes: '3' } }, NICS));
  assert.equal(outputsView(third, NICS, { showKind: 'tv-studio' }).optionalSlot, false);
  assert.equal(third.targets.at(-1).name, 'STUDIO VLAN');
  assert.equal(editOutputs(third, { add: { name: 'Again', role: 'optional' } }, NICS).ok, false);
});

test('remap keeps the name; a missing adapter is DOWN, never another adapter', () => {
  let c = applyProfile(defaultOutputs(), 'tv-studio').cfg;
  c = ok(editOutputs(c, { id: 't_plant', remap: { ipv4: '10.101.1.5' } }, NICS));
  const etc = c.targets.find(t => t.id === 't_plant');
  assert.deepEqual([etc.name, etc.bind.ipv4, etc.bind.ifname, resolveTarget(etc, NICS).ifname], ['ETC', '10.101.1.5', null, 'LX']);
  // the plant adapter's address moves (DHCP, a dock): ETC is DOWN until remapped, and stays ETC after
  const moved = [{ name: 'LX', ip: '10.101.1.77', netmask: '255.0.0.0' }, NICS[1]];
  assert.equal(resolveTarget(etc, moved).state, 'down');
  assert.deepEqual(senderTargets(c, moved).map(t => t.id), ['t_route']);
  c = ok(editOutputs(c, { id: 't_plant', remap: { ipv4: '10.101.1.77' } }, moved));
  assert.deepEqual([c.targets[1].name, c.targets[1].bind.ipv4], ['ETC', '10.101.1.77']);
  assert.equal(editOutputs(c, { id: 't_plant', remap: { ipv4: '10.9.9.9' } }, moved).ok, false);
  assert.equal(editOutputs(c, { id: 't_route', remap: { ipv4: '10.101.1.77' } }, moved).ok, false);
  // subnet bind: one adapter in it binds; two is AMBIGUOUS
  c = ok(editOutputs(c, { id: 't_control', set: { subnet: '172.16.0.0/12' } }, moved));
  assert.equal(resolveTarget(c.targets[2], moved).ip, '172.16.4.166');
  assert.equal(resolveTarget(c.targets[2], [...moved, { name: 'X', ip: '172.20.0.1' }]).state, 'ambiguous');
  // rename and universes
  c = ok(editOutputs(c, { id: 't_control', set: { name: 'control room', universes: '1-2' } }, moved));
  assert.deepEqual([c.targets[2].name, c.targets[2].universes], ['CONTROL ROOM', [1, 2]]);
  assert.match(editOutputs(c, { id: 't_control', set: { name: 'etc' } }, moved).message, /IN USE/);
});

test('conflicts: one adapter, one protocol, shared universes is refused', () => {
  let c = ok(editOutputs(defaultOutputs(), { add: { name: 'ETC', ipv4: '10.101.1.5', universes: '1-4' } }, NICS));
  assert.match(editOutputs(c, { add: { name: 'B', ipv4: '10.101.1.5', universes: '4-6' } }, NICS).message, /CONFLICT: ETC AND B/);
  c = ok(editOutputs(c, { add: { name: 'B', ipv4: '10.101.1.5', universes: '5-6' } }, NICS));
  c = ok(editOutputs(c, { add: { name: 'ART', ipv4: '10.101.1.5', protocol: 'artnet' } }, NICS));
  assert.match(editOutputs(c, { add: { name: 'R2', route: true } }, NICS).message, /ALREADY/);
});

test('RDM: off by default, per target, only on Art-Net; sACN never has a switch', () => {
  let c = ok(editOutputs(defaultOutputs(), { add: { name: 'ETC', ipv4: '10.101.1.5' } }, NICS));
  assert.equal(editOutputs(c, { id: 't_etc', set: { rdm: true } }, NICS).message, 'RDM: NOT ON sACN');
  c = ok(editOutputs(c, { add: { name: 'NODE', ipv4: '172.16.4.166', protocol: 'artnet', dest: '172.16.4.20' } }, NICS));
  assert.equal(c.targets.at(-1).rdm, false);
  const r = editOutputs(c, { id: 't_node', set: { rdm: true } }, NICS);
  assert.equal(r.message, 'NODE RDM ON');
  c = r.cfg;
  const v = outputsView(c, NICS);
  const by = id => v.targets.find(t => t.id === id);
  assert.deepEqual([by('t_etc').rdmCapable, by('t_etc').rdm, by('t_etc').rdmText], [false, null, null]);
  assert.deepEqual([by('t_node').rdmCapable, by('t_node').rdm, by('t_node').rdmText], [true, true, 'ARMED · NO RDM ENGINE']);
  assert.equal(by('t_node').enabled, true, 'RDM is independent of OUT');
  // back to sACN drops the switch and the Art-Net destination
  c = ok(editOutputs(c, { id: 't_node', set: { protocol: 'sacn' } }, NICS));
  assert.deepEqual([c.targets.at(-1).rdm, c.targets.at(-1).dest], [false, null]);
  assert.equal(normalizeOutputs({ targets: [{ name: 'x', protocol: 'sacn', rdm: true }] }).targets[0].rdm, false);
});

test('mode OFF sends nothing; BACKUP keeps the targets', () => {
  const c = ok(editOutputs(defaultOutputs(), { mode: 'off' }, NICS));
  assert.deepEqual(senderTargets(c, NICS), []);
  assert.equal(outputsView(c, NICS).targets[0].stateText, 'MODE OFF');
  assert.equal(editOutputs(c, { mode: 'loud' }, NICS).ok, false);
  assert.equal(senderTargets(ok(editOutputs(c, { mode: 'backup' }, NICS)), NICS).length, 1);
});

test('host: outputs.json made from sacn-out.json, which stays in step; edits apply to the sender', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'sacn-out.json'), JSON.stringify({ mode: 'on', nics: ['10.101.1.5'] }));
  const calls = [];
  const out = { setTargets: l => calls.push(l.map(t => `${t.id}@${t.ip}`)), targetStats: () => ({}), last: null, hold: false, priorityOffset: 0 };
  const h = new OutputsHost({ dir, out, adapters: () => NICS, pollMs: 0 });
  const saved = JSON.parse(fs.readFileSync(path.join(dir, 'outputs.json'), 'utf8'));
  assert.deepEqual(saved.targets.map(t => t.name), ['OS ROUTE', 'NIC 10.101.1.5']);
  assert.deepEqual(calls.at(-1), ['t_nic_10_101_1_5@10.101.1.5']);
  assert.equal(h.edit({ id: 't_nic_10_101_1_5', set: { name: 'ETC' } }).ok, true);
  assert.equal(h.edit({ id: 't_route', set: { enabled: true } }).ok, true);
  assert.deepEqual(calls.at(-1), ['t_route@null', 't_nic_10_101_1_5@10.101.1.5']);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'sacn-out.json'), 'utf8')), { mode: 'on', nics: ['10.101.1.5'] });
  assert.equal(h.edit({ mode: 'backup' }).ok, true);
  assert.equal(out.backup, true);
  // a second start reads outputs.json, not the old file
  const h2 = new OutputsHost({ dir, out, adapters: () => NICS, pollMs: 0 });
  assert.equal(h2.cfg.targets[1].name, 'ETC');
  assert.equal(h2.cfg.mode, 'backup');
});

test('ArtDmx: header, port-address from the universe, levels', () => {
  const b = buildArtDmx({ universe: 258, data: Uint8Array.from({ length: 512 }, (_, i) => i & 0xff), sequence: 7 });
  assert.equal(b.toString('latin1', 0, 8), 'Art-Net\0');
  assert.equal(b.readUInt16LE(8), 0x5000);
  assert.equal(b.readUInt16BE(10), 14);
  assert.equal(b[12], 7);
  assert.deepEqual([b[14], b[15]], [1, 1], 'universe 258 is port-address 257 = net 1, sub-uni 1');
  assert.equal(b.readUInt16BE(16), 512);
  assert.equal(b[18 + 300], 300 & 0xff);
});

// Real sockets on loopback: each target sends only its universes from its own socket; Art-Net beside sACN.
test('multi-homed sender: per-target sockets and universes; a target taken off hears stream terminated', async () => {
  const show = { output: { sourceName: 'T', rateHz: 40 }, spaces: { a: { id: 'a', universes: { 4091: { priority: 150 }, 4092: { priority: 120 } } } } };
  const data = new Uint8Array(512).fill(9);
  const rx = dgram.createSocket({ type: 'udp4', reuseAddr: true }), got = [];
  rx.on('message', (m, ri) => { const p = parsePacket(m); if (p && p.universe >= 4091) got.push({ port: ri.port, u: p.universe, pri: p.priority, term: p.terminated }); });
  const art = dgram.createSocket({ type: 'udp4', reuseAddr: true }), arts = [];
  art.on('message', m => { if (m.toString('latin1', 0, 8) === 'Art-Net\0') arts.push(m.readUInt8(14) | (m.readUInt8(15) << 8)); });
  await new Promise(r => rx.bind(SACN_PORT, '127.0.0.1', r));
  await new Promise(r => art.bind(ARTNET_PORT, '127.0.0.1', r));
  const out = new SacnOutput({ show, unicast: '127.0.0.1', frame: () => ({ a: { 4091: data, 4092: data } }), targets: [
    { id: 'etc', ip: '127.0.0.1', protocol: 'sacn', universes: new Set([4091]) },
    { id: 'pcr', ip: null, protocol: 'sacn', universes: new Set([4092]) },
    { id: 'node', ip: '127.0.0.1', protocol: 'artnet', universes: new Set([4092]), dest: '127.0.0.1' },
  ] });
  await wait(150);
  out.tick(); out.tick();
  await wait(150);
  const ports = u => [...new Set(got.filter(g => g.u === u).map(g => g.port))];
  assert.equal(got.filter(g => g.u === 4091).length, 2);
  assert.equal(got.filter(g => g.u === 4092).length, 2);
  assert.equal(ports(4091).length, 1); assert.equal(ports(4092).length, 1);
  assert.notEqual(ports(4091)[0], ports(4092)[0], 'two sockets');
  assert.deepEqual(arts, [4091, 4091], 'Art-Net port-address 4091 = sACN universe 4092');
  const st = out.targetStats();
  assert.deepEqual([st.etc.packets, st.pcr.packets, st.node.packets], [2, 2, 2]);
  // BACKUP: sACN below the show priority, Art-Net held
  got.length = 0; arts.length = 0;
  out.backup = true; out.tick(); await wait(100);
  assert.deepEqual(got.map(g => g.pri).sort(), [110, 140]);
  assert.deepEqual(arts, []);
  out.backup = false;
  // PCR taken off: stream terminated on its universe, from its socket; ETC keeps its counters
  got.length = 0;
  out.setTargets([{ id: 'etc', ip: '127.0.0.1', protocol: 'sacn', universes: new Set([4091]) }]);
  await wait(150);
  assert.ok(got.length >= 3 && got.every(g => g.u === 4092 && g.term), 'stream terminated on 4092 only');
  assert.equal(out.targetStats().etc.packets, 3, 'two ticks and the BACKUP tick');
  out.close();
  await wait(150);
  rx.close(); art.close();
});

test('API: profile rows, remap, RDM refused on sACN, LIVE for one target, Setup PIN for changes', async () => {
  const dir = tmp();
  const show = path.join(dir, 'show.qlx.json');
  const doc = JSON.parse(fs.readFileSync('test/fixtures/sample-show.qlx.json', 'utf8'));
  doc.showKind = 'tv-studio';
  fs.writeFileSync(show, JSON.stringify(doc));
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, unicast: '127.0.0.1', sacnMonitor: false, tsl: false, quiet: true, log: false,
    adapters: () => [{ name: 'LO', ip: '127.0.0.1', netmask: '255.0.0.0' }], outputsPollMs: 0 });
  const call = async (p, body, headers = {}) => {
    const r = await fetch(`http://127.0.0.1:${s.port}${p}`, body ? { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) } : { headers });
    return { status: r.status, ...(await r.json()) };
  };
  try {
    let v = await call('/api/outputs');
    assert.deepEqual(v.targets.map(t => [t.name, t.state]), [['OS ROUTE', 'ok']]);
    assert.equal(v.profile.kind, 'tv-studio');
    assert.deepEqual(v.missingRoles.map(r => r.label), ['ETC', 'PCR']);
    assert.equal(v.unicast, '127.0.0.1');
    const locked = await call('/api/outputs', { set: { applyProfile: true } });
    assert.equal(locked.status, 403);
    const pin = { 'x-qlx-setup': (await call('/api/setup/unlock', { pin: '2468' })).key };
    v = await call('/api/outputs', { set: { applyProfile: true } }, pin);
    assert.equal(v.message, 'ADDED ETC, PCR');
    v = await call('/api/outputs', { set: { id: 't_plant', remap: { ipv4: '127.0.0.1' } } }, pin);
    assert.equal(v.ok, true, v.message);
    const etc = v.targets.find(t => t.id === 't_plant');
    assert.deepEqual([etc.name, etc.state, etc.bindText, etc.rdmCapable], ['ETC', 'ok', '127.0.0.1 · LO', false]);
    v = await call('/api/outputs', { set: { id: 't_plant', set: { rdm: true } } }, pin);
    assert.deepEqual([v.ok, v.message], [false, 'RDM: NOT ON sACN']);
    v = await call('/api/outputs', { set: { id: 't_plant', set: { universes: '6' } } }, pin);
    assert.equal(v.ok, true, v.message);
    await wait(200);
    v = await call('/api/outputs');
    assert.ok(v.targets.find(t => t.id === 't_plant').packets > 0, 'ETC sends');
    const live = await call('/api/outputs/live?id=t_plant');
    assert.equal(live.ok, true);
    assert.deepEqual(live.universes.map(u => u.universe), [6], 'only its own universe (the sample show has 6 and 8)');
    assert.equal(Buffer.from(live.universes[0].data, 'base64').length, 512);
    assert.equal((await call('/api/outputs/live?id=t_none')).ok, false);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'outputs.json'), 'utf8'));
    assert.deepEqual(saved.targets.map(t => [t.name, t.bind.ipv4 ?? null]), [['OS ROUTE', null], ['ETC', '127.0.0.1'], ['PCR', null]]);
    assert.equal(JSON.parse(fs.readFileSync(show, 'utf8')).outputs, undefined, 'never in the show file');
    const h = await call('/api/health');
    assert.equal(h.sacn.outputs, 'SENDING 2 NET');
  } finally { await s.close(); }
});
