// SETUP > PAIR > SIMULATE FAILOVER: a backup test that needs no second copy and no pairing by hand.
// Two copies of this show and its live state run in memory as a pair, through the same pair code (LookPair /
// PeerNode) and the same peer calls as two real machines, with the network replaced by direct calls:
//   1. A leads with the live state; B starts syncing and should follow on its first poll.
//   2. B's output is checked against A's, channel by channel.
//   3. A stops answering. B should take the lead after the failover time.
//   4. B's output after takeover is checked against A's last output.
// Nothing here touches the running engine, its output, the pair file or the peer. (AC, Dec 13: a backup test done
// by pairing the copy with itself left it stuck in SYNC with every command unrun.)
import { LookEngine } from './engine.js';
import { LookPair, pairConfig } from './pair.js';
import { allFrames } from './output.js';

const wait = ms => new Promise(r => setTimeout(r, ms));

// Channels that differ between two allFrames() results, and how many were compared.
export function frameDiff(a, b) {
  let compared = 0, differ = 0;
  for (const [space, unis] of Object.entries(a)) {
    for (const [u, buf] of Object.entries(unis || {})) {
      const other = b?.[space]?.[u];
      for (let i = 0; i < buf.length; i++) { compared++; if (!other || other[i] !== buf[i]) differ++; }
    }
  }
  return { compared, differ };
}

// show/doc/state: the running engine's. cfg: pair timing (failoverMs, pollMs); defaults when not paired.
export async function simulateFailover({ show, doc, state, cfg = {}, limitMs = 12000 } = {}) {
  const c = pairConfig({ ...cfg, enabled: true, peer: 'sim-b', key: 'sim'.repeat(6) });
  const steps = [];
  const step = (label, ok, detail) => { steps.push({ label, ok, detail }); return ok; };
  const make = st => {
    const e = new LookEngine(structuredClone(show), { doc: structuredClone(doc) });
    if (st) e.loadState(structuredClone(st), { force: true });
    return e;
  };
  // A has the live state. B starts blank, as a backup with nothing saved: only the sync can give it the live state.
  const engA = make(state), engB = make(null);
  const peers = {};
  let aDown = false;
  // fetch stand-in: http://sim-a / http://sim-b and the peer API path, answered by that copy's PeerNode.
  const fetchTo = name => async (url, init) => {
    if (name === 'a' && aDown) throw new Error('fetch failed');
    const p = peers[name];
    const body = JSON.parse(init.body);
    const path = new URL(url).pathname;
    const fn = { '/api/peer/sync': 'handleSync', '/api/peer/apply': 'handleApply', '/api/peer/promote': 'handlePromote' }[path];
    if (!p || !fn) return { ok: false, status: 404, json: async () => ({}) };
    const out = JSON.parse(JSON.stringify(await p.node[fn](body)));
    return { ok: true, status: 200, json: async () => out };
  };
  const mk = (name, eng, startAs) => new LookPair({ ...c, node: name === 'a' ? 'A' : 'B', peer: name === 'a' ? 'sim-b' : 'sim-a' }, {
    engine: eng, rawExec: eng.exec.bind(eng), rawReplaceDoc: eng.replaceDoc.bind(eng), startAs,
    instance: `sim-${name}`, tag: { get: () => 'sim', adopt() {} }, fetchImpl: fetchTo(name === 'a' ? 'b' : 'a'),
  });
  const t0 = Date.now();
  try {
    peers.a = mk('a', engA, 'leader');
    peers.b = mk('b', engB, undefined);
    // 1. sync
    let t = Date.now();
    while (peers.b.role !== 'follower' && Date.now() - t < Math.min(limitMs, c.failoverMs * 3 + 3000)) await wait(10);
    const syncMs = Date.now() - t;
    if (!step('BACKUP FOLLOWS', peers.b.role === 'follower', peers.b.role === 'follower' ? `${syncMs} MS` : `STILL ${String(peers.b.role).toUpperCase()}`)) {
      return { ok: false, steps, failoverMs: c.failoverMs, pollMs: c.pollMs };
    }
    // 2. output match while following (same instant on both)
    await wait(c.pollMs * 2);
    let now = Date.now();
    const before = frameDiff(allFrames(engA.show, engA.resolved(now)), allFrames(engB.show, engB.resolved(now)));
    step('OUTPUT MATCH', before.differ === 0, `${before.compared - before.differ}/${before.compared} CH`);
    // 3. leader stops
    const lastA = (n => allFrames(engA.show, engA.resolved(n)))(now = Date.now());
    peers.a.close(); aDown = true;
    t = Date.now();
    while (peers.b.role !== 'leader' && Date.now() - t < c.failoverMs * 2 + 1000) await wait(5);
    const takeoverMs = Date.now() - t;
    const took = peers.b.role === 'leader';
    step('BACKUP TAKES LEAD', took && takeoverMs <= c.failoverMs + c.pollMs * 2 + 200, took ? `${takeoverMs} MS · SET ${c.failoverMs} MS` : 'NO TAKEOVER');
    // 4. output after takeover, against A's last output at the same instant
    const after = frameDiff(lastA, allFrames(engB.show, engB.resolved(now)));
    step('OUTPUT AFTER TAKEOVER', after.differ === 0, `${after.compared - after.differ}/${after.compared} CH`);
    // 5. the new leader runs commands
    // (BLACKOUT set to what it already is: a real command through the pair, no change to the output.)
    const sp = Object.keys(engB.show.spaces)[0];
    const r = peers.b.submit({ op: 'blackout', space: sp, on: !!engB.runtime.spaces[sp]?.blackout }, { input: 'SIM', by: 'sim' });
    step('NEW LEADER RUNS COMMANDS', !!r?.ok && !r.forwarded, r?.ok ? (r.forwarded ? 'FORWARDED' : 'RUN') : String(r?.message || 'REFUSED').toUpperCase());
    return { ok: steps.every(s => s.ok), steps, syncMs, takeoverMs: took ? takeoverMs : null, failoverMs: c.failoverMs, pollMs: c.pollMs, channels: before.compared, totalMs: Date.now() - t0 };
  } finally {
    peers.a?.close(); peers.b?.close();
  }
}
