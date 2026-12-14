// sACN page mini level map (AC, Dec 14): each universe row carries its merged levels when asked (mini).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { buildPacket } from '../src/sacn.js';
import { SacnMonitor } from '../src/sacn-monitor.js';

const cidA = Buffer.alloc(16, 0xaa), cidB = Buffer.alloc(16, 0xbb);
const frame = vals => { const d = new Uint8Array(512); for (const [k, v] of Object.entries(vals)) d[+k - 1] = v; return d; };
const clock = () => { let t = 1_000_000; return () => t; };

test('snapshot mini: merged levels per universe, only when asked', () => {
  const m = new SacnMonitor({ bind: false, now: clock(), universes: [1, 2] });
  const A = o => buildPacket({ cid: cidA, sourceName: 'A', priority: 100, sequence: 0, universe: 1, data: new Uint8Array(512), ...o });
  const B = o => buildPacket({ cid: cidB, sourceName: 'B', priority: 100, sequence: 0, universe: 1, data: new Uint8Array(512), ...o });
  m.ingest(A({ data: frame({ 1: 100, 512: 7 }) }));
  m.ingest(B({ data: frame({ 1: 40, 2: 200 }) }));
  const plain = m.snapshot();
  assert.ok(!('mini' in plain.universes[0]), 'no mini unless asked');
  const snap = m.snapshot({ mini: true });
  const u1 = snap.universes.find(u => u.universe === 1), u2 = snap.universes.find(u => u.universe === 2);
  const lv = Buffer.from(u1.mini, 'base64');
  assert.equal(lv.length, 512);
  assert.deepEqual([lv[0], lv[1], lv[511]], [100, 200, 7], 'HTP merge, same as the full grid');
  assert.equal(u2.mini, null, 'watched universe with no live source');
});

test('sACN page: mini map in each universe row, WebSocket asks for mini', () => {
  const js = fs.readFileSync(new URL('../public/sacn/sacn.js', import.meta.url), 'utf8');
  assert.match(js, /universe: sel, mini: true/);
  assert.match(js, /<canvas class="mini"/);
  assert.match(js, /drawMini\(b\.querySelector\('canvas\.mini'\), u\.mini/);
  const srv = fs.readFileSync(new URL('../src/look/server.js', import.meta.url), 'utf8');
  assert.match(srv, /mini: m\.mini === true/);
});
