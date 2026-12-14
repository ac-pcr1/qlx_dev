// QLX output state: the full-time banner (LIVE / STANDBY / OUTPUT OFF, which copy is primary, the sACN priority this
// copy sends, its universes, who holds the rig) and the priority plan behind SETUP > OUTPUTS > PRIORITY and the pair's
// warnings. Pure: the server passes what the engine sent, the pair status and what the sACN monitor hears.
import { universesText } from './outputs.js';

const isIPv4 = s => typeof s === 'string' && /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(s) && s.split('.').every(x => +x <= 255);
const ipNum = ip => ip.split('.').reduce((n, x) => n * 256 + +x, 0);
const range = list => {
  const v = [...new Set(list.filter(x => x != null))].sort((a, b) => a - b);
  return v.length ? (v[0] === v[v.length - 1] ? String(v[0]) : `${v[0]}-${v[v.length - 1]}`) : '—';
};
// 'http://10.0.0.12:8080' -> '10.0.0.12:8080'
export const hostText = url => String(url || '').replace(/^https?:\/\//, '').replace(/\/$/, '');

// This machine's address on the link to the peer: the adapter in the peer's subnet, else the first adapter.
export function selfAddress(nics, peerUrl) {
  const list = Array.isArray(nics) ? nics : [];
  let host = null;
  try { host = peerUrl ? new URL(peerUrl).hostname : null; } catch {}
  if (isIPv4(host)) {
    const hit = list.find(n => isIPv4(n.ip) && isIPv4(n.netmask) && (ipNum(n.ip) & ipNum(n.netmask)) >>> 0 === (ipNum(host) & ipNum(n.netmask)) >>> 0);
    if (hit) return hit.ip;
  }
  return list[0]?.ip || null;
}

// What each universe goes out at, live and standby, against the other console.
//   universes: [{ u, priority }] (the show's, per universe)
//   targets:   enabled sACN targets [{ name, priority: null | n, universes: null | [u] }]
//   mode:      OUTPUTS mode (on | backup | off); backupOffset 10
//   pairOffset: the pair's standby offset when this copy is paired, else null
//   other:     { name, priority } or null
// rows: [{ u, show, live: [n], standby: [n] | null }]. warnings: short upper-case lines. maxOffset: the largest pair
// offset that keeps the standby copy above the other console (null with no other console).
export function priorityPlan({ universes = [], targets = [], mode = 'on', backupOffset = 10, pairOffset = null, other = null } = {}) {
  const modeOff = mode === 'backup' ? backupOffset : 0;
  const rows = [];
  for (const { u, priority } of [...universes].sort((a, b) => a.u - b.u)) {
    const on = targets.filter(t => !t.universes || t.universes.includes(u));
    const bases = on.length ? on.map(t => t.priority ?? priority) : [];
    const live = bases.map(p => Math.max(0, p - modeOff));
    const standby = pairOffset != null ? bases.map(p => Math.max(0, p - Math.max(pairOffset, modeOff))) : null;
    rows.push({ u, show: priority, live: [...new Set(live)].sort((a, b) => a - b), standby: standby && [...new Set(standby)].sort((a, b) => a - b), sent: on.length > 0 });
  }
  const warnings = [];
  const group = (pick, test) => {
    const hit = new Map();
    for (const r of rows) {
      const v = pick(r);
      if (!v?.length) continue;
      const lo = Math.min(...v);
      if (!test(lo)) continue;
      if (!hit.has(lo)) hit.set(lo, []);
      hit.get(lo).push(r.u);
    }
    return [...hit];
  };
  if (other) {
    for (const [p, us] of group(r => r.live, lo => lo <= other.priority)) {
      warnings.push(`U ${universesText(us)}: LIVE ${p} ${p === other.priority ? '=' : '<'} ${other.name} ${other.priority} · ${p === other.priority ? `HTP MERGE WITH ${other.name}` : `${other.name} KEEPS CONTROL`}`);
    }
    if (pairOffset != null) {
      for (const [p, us] of group(r => r.standby, lo => lo <= other.priority)) {
        warnings.push(`U ${universesText(us)}: STANDBY ${p} ${p === other.priority ? '=' : '<'} ${other.name} ${other.priority} · ${other.name} TAKES THE RIG BEFORE THE BACKUP DOES`);
      }
    }
  }
  if (pairOffset != null) {
    for (const [, us] of group(r => r.standby, lo => lo <= 0)) warnings.push(`U ${universesText(us)}: STANDBY PRIORITY 0`);
  }
  const lows = rows.filter(r => r.live.length).map(r => Math.min(...r.live));
  const maxOffset = other && lows.length ? Math.max(0, Math.min(...lows) - other.priority - 1) : null;
  const unsent = rows.filter(r => !r.sent).map(r => r.u);
  if (unsent.length) warnings.push(`U ${universesText(unsent)}: NO TARGET SENDS IT`);
  return { rows, warnings, maxOffset };
}

// Who wins each universe on the wire (sACN: highest priority, HTP between equals).
//   own: { u: priority } this copy sent in the last frame; sources: foreign live streams [{ name, priority, u }]
//   names: { peer: '<source name> B' } to tell the pair peer from another console
export function controlOf({ universes = [], own = {}, sources = [], names = {}, self = 'QLX' } = {}) {
  const per = [];
  for (const u of universes) {
    const c = [];
    if (own[u] != null) c.push({ who: self, kind: 'self', priority: own[u] });
    for (const s of sources) if (s.u === u && s.priority != null) c.push({ who: s.name === names.peer ? names.peerLabel || 'PEER' : (s.name || 'UNNAMED').toUpperCase().slice(0, 24), kind: s.name === names.peer ? 'peer' : 'other', priority: s.priority });
    if (!c.length) { per.push({ u, who: 'NONE', kind: 'none', tie: false }); continue; }
    const top = Math.max(...c.map(x => x.priority));
    const win = c.filter(x => x.priority === top);
    const uniq = [...new Set(win.map(x => x.who))];
    per.push({ u, who: uniq.join(' + '), kind: uniq.length > 1 ? 'tie' : win[0].kind, tie: uniq.length > 1, priority: top });
  }
  const by = new Map();
  for (const p of per) { const k = `${p.who}|${p.kind}`; if (!by.has(k)) by.set(k, { who: p.who, kind: p.kind, us: [] }); by.get(k).us.push(p.u); }
  const groups = [...by.values()];
  const text = !groups.length ? '—' : groups.length === 1 ? (groups[0].kind === 'tie' ? `HTP ${groups[0].who}` : groups[0].who)
    : groups.slice(0, 3).map(g => `${g.kind === 'tie' ? `HTP ${g.who}` : g.who} U${universesText(g.us)}`).join(' · ') + (groups.length > 3 ? ' · …' : '');
  const kinds = new Set(groups.map(g => g.kind));
  return { per, text, kind: kinds.size === 1 ? [...kinds][0] : 'mixed' };
}

// The banner. Every field comes from what this copy does now, not from its settings alone:
//   sacn: false when started --no-sacn; hold: pair syncing; kill: OUTPUTS kill or null; mode: OUTPUTS mode
//   lastSend: SacnOutput.lastSend ({ at, universes: { u: [priority | 'artnet'] }, offset }); now
//   pair: LookPair status (or { paired: false }); pairCfg: { enabled, peer, priorityOffset }; selfUrl
//   other: { name, priority } | null; control: controlOf(...) | null; universes: show universe numbers
export const SEND_STALE_MS = 1500;
export function outputStatus({ sacn = true, hold = false, kill = null, mode = 'on', lastSend = null, now = Date.now(), pair = { paired: false }, pairCfg = {},
  selfUrl = null, other = null, control = null, universes = [], warnings = [] } = {}) {
  const fresh = !!lastSend && now - lastSend.at <= SEND_STALE_MS;
  const sentU = fresh ? Object.keys(lastSend.universes).map(Number).sort((a, b) => a - b) : [];
  const pris = fresh ? Object.values(lastSend.universes).flat().filter(p => typeof p === 'number') : [];
  const artnet = fresh && Object.values(lastSend.universes).some(v => v.includes('artnet'));
  let state, reason = '';
  if (kill) { state = 'off'; reason = `KILLED · ${kill.how === 'terminate' ? 'TERMINATED' : 'STOPPED'}`; }
  else if (!sacn) { state = 'off'; reason = 'SACN OUT DISABLED'; }
  else if (mode === 'off') { state = 'off'; reason = 'MODE OFF'; }
  else if (hold) { state = 'off'; reason = 'SYNCING · HELD'; }
  else if (!fresh || !sentU.length) { state = 'off'; reason = 'NOTHING SENT'; }
  else if (lastSend.offset > 0) { state = 'standby'; reason = pair.paired && pair.role === 'follower' ? `−${lastSend.offset} BELOW SHOW` : 'MODE BACKUP'; }
  else state = 'live';
  const label = { live: 'LIVE', standby: 'STANDBY', off: 'OUTPUT OFF' }[state];

  // Primary / secondary. Paired: the leader is primary. Unpaired: this copy, with the other console as backup.
  let primary = null, secondary = null;
  const peerUrl = hostText(pairCfg.peer), me = hostText(selfUrl);
  if (pair.paired) {
    const peerNode = pair.peer?.node || (pair.node === 'A' ? 'B' : 'A');
    const self = { node: pair.node, self: true, url: me || null, ok: true };
    const peer = { node: peerNode, self: false, url: peerUrl || null, ok: !!pair.peer?.ok };
    if (pair.role === 'leader') { primary = self; secondary = peer; }
    else if (pair.peer?.role === 'leader' && pair.peer?.ok) { primary = peer; secondary = self; }
    else { primary = null; secondary = self; }
  }
  const lines = [...warnings];
  if (control && state !== 'off' && control.kind !== 'self' && control.kind !== 'none') {
    if (control.kind === 'peer' && pair.paired && pair.role === 'follower') { /* expected: the leader holds the rig */ }
    else lines.unshift(`RIG: ${control.text}`);
  }
  // A pair file that points at this copy was ignored at start: first on the banner, so the operator knows it runs alone.
  if (pair.ignored) lines.unshift(pair.ignored);
  return {
    state, label, reason,
    paired: !!pair.paired, node: pair.node || null, role: pair.role || null,
    primary, secondary,
    backup: !pair.paired && other ? { name: other.name, priority: other.priority } : null,
    other: other || null,
    priority: pris.length ? range(pris) : null, artnet,
    universes: universesText(sentU.length ? sentU : [...universes].sort((a, b) => a - b)), sentUniverses: sentU,
    control: control ? { text: control.text, kind: control.kind } : null,
    kill: kill || null,
    warnings: lines,
  };
}

// One line for logs, Companion and the status page: 'LIVE · A PRIMARY · B OK · sACN 150 · U 1-4'.
export function outputText(st) {
  if (!st) return '';
  const who = st.paired
    ? `${st.primary ? `${st.primary.node} PRIMARY` : 'NO PRIMARY'} · ${st.secondary ? `${st.secondary.node} ${st.secondary.self || st.secondary.ok ? 'SECONDARY' : 'DOWN'}` : ''}`
    : `SINGLE${st.backup ? ` · ${st.backup.name} BACKUP ${st.backup.priority}` : ''}`;
  return [st.label + (st.reason && st.state !== 'live' ? ` (${st.reason})` : ''), who, st.priority != null ? `sACN ${st.priority}` : null, `U ${st.universes}`]
    .filter(Boolean).join(' · ');
}
