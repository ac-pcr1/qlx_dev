// QLX output targets (SETUP > OUTPUTS): named network targets, each bound to one network adapter of this machine,
// sending the show's universes (all, or a list) by sACN or Art-Net. Design: docs/handoff/qlx-multi-adapter-output-panel.md.
//
// The bind store is per machine, never in the show file and never copied to a pair peer: <data folder>/outputs.json
//   { version: 1, mode: 'on' | 'backup' | 'off', targets: [target] }
//   target: { id, role, name, enabled, rdm, kind: 'net', protocol: 'sacn' | 'artnet', universes: null | [u],
//             bind: { strategy: 'route' } | { strategy: 'ipv4', ipv4, subnet, ifname }, dest }
// role: 'route' (the OS route, today's default), 'plant' / 'control' (named by the show-type profile), 'optional'
// (the third network a profile may offer), or null (added by hand).
//
// Names stay with the target: REMAP changes bind.ipv4 only, so ETC stays ETC when its adapter's address moves.
// A target whose adapter is gone stays in the list as DOWN; it never takes another adapter.
//
// sacn-out.json (the station controller's NIC list, src/sacn.js) is read once when outputs.json does not exist:
// nics null gives the OS ROUTE target, a list gives one target per address. While that file exists it is kept
// up to date (enabled sACN addresses), so the station page reads the same choice.
//
// RDM: a per-target switch, OFF by default, on RDM-capable protocols only. sACN never has one. Art-Net is capable
// (ArtRdm) but the RDM engine is not built: ON is stored and shown as ARMED, nothing is sent.
// Serial (USB Pro / Open DMX) targets and the Rust engine's multi-homing are later work.
//
// Priority (docs/PAIR.md, "QLX primary, Eos backup"): target.priority (0-200) overrides the show's per-universe sACN
// priority on that target; null sends the show's. other: { name, priority } is the console that backs QLX up on the
// same universes (e.g. EOS 90): priorityPlan() warns when this copy, live or standby, would not beat it.
//
// KILL: kill { how: 'stop' | 'terminate', at, by } stops every target. stop: nothing more is sent, receivers apply
// their own data-loss setting (hold last look) after the sACN timeout. terminate: stream terminated (x3) first, so
// receivers drop QLX at once. Kept in outputs.json until RELEASE (a restart stays killed). On a pair the leader's
// kill is copied to the follower every poll (src/look/pair.js), so killing the leader never hands the rig to B.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isIPv4, ipCmp, OUT_MODES } from '../sacn.js';

export const OUTPUTS_VERSION = 1;
export const PROTOCOLS = Object.freeze({
  sacn: Object.freeze({ id: 'sacn', label: 'sACN', kind: 'net', rdmCapable: false, priority: true }),
  artnet: Object.freeze({ id: 'artnet', label: 'ART-NET', kind: 'net', rdmCapable: true, priority: false }),
});
// Default names by show type (SETUP > SHOW INFO, src/look/demos.js SHOW_KINDS). Renameable afterwards.
// optionalNet: the profile offers a third named network slot.
export const PROFILES = Object.freeze({
  'tv-studio': Object.freeze({ plant: 'ETC', control: 'PCR', optionalNet: true }),
  corporate: Object.freeze({ plant: 'ETC', control: 'LOBBY', optionalNet: false }),
  film: Object.freeze({ plant: 'ETC', control: 'VIDEO VILLAGE', optionalNet: false }),
  remote: Object.freeze({ plant: 'ETC', control: null, optionalNet: false }),
  other: Object.freeze({ plant: 'PLANT', control: 'CONTROL', optionalNet: true }),
});
export const DEFAULT_KIND = 'tv-studio';
export const profileFor = kind => ({ kind: PROFILES[kind] ? kind : DEFAULT_KIND, set: !!PROFILES[kind], ...(PROFILES[kind] || PROFILES[DEFAULT_KIND]) });

const NAME_MAX = 24;
export const KILL_HOW = Object.freeze(['stop', 'terminate']);
const PRI_OK = v => Number.isInteger(v) && v >= 0 && v <= 200;
// A priority field from the panel: '' / null -> null, else a whole number 0-200 (throws).
export function parsePriority(v, what = 'PRIORITY') {
  if (v == null || v === '' || (typeof v === 'string' && /^(show|none|-)$/i.test(v.trim()))) return null;
  const n = Number(v);
  if (!PRI_OK(n)) throw new Error(`${what}: 0-200`);
  return n;
}
export function normKill(k) {
  if (!k || typeof k !== 'object' || !KILL_HOW.includes(k.how)) return null;
  return { how: k.how, at: typeof k.at === 'string' ? k.at.slice(0, 40) : null, by: typeof k.by === 'string' ? k.by.slice(0, 60) : null };
}
export function normOther(o) {
  if (!o || typeof o !== 'object' || !PRI_OK(Number(o.priority))) return null;
  return { name: cleanName(o.name) || 'OTHER', priority: Number(o.priority) };
}
const ROLES = new Set(['route', 'plant', 'control', 'optional']);
const cleanName = s => String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().toUpperCase().slice(0, NAME_MAX);
const slug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 24) || 'x';

// Every IPv4 adapter that is up, with its mask (Art-Net's directed broadcast), no loopback, in address order.
export function listAdapters(ifs = os.networkInterfaces()) {
  const out = [];
  for (const [name, addrs] of Object.entries(ifs || {})) for (const a of addrs || []) {
    if ((a.family === 'IPv4' || a.family === 4) && !a.internal && isIPv4(a.address)) out.push({ name, ip: a.address, netmask: isIPv4(a.netmask) ? a.netmask : null });
  }
  return out.sort((a, b) => ipCmp(a.ip, b.ip) || a.name.localeCompare(b.name));
}

const ipNum = ip => ip.split('.').reduce((n, x) => n * 256 + +x, 0);
const numIp = n => [24, 16, 8, 0].map(s => Math.floor(n / 2 ** s) % 256).join('.');
// "10.0.0.0/8" -> { base, bits } or null.
export function parseCidr(s) {
  const m = /^(\d+\.\d+\.\d+\.\d+)\/(\d{1,2})$/.exec(String(s ?? '').trim());
  if (!m || !isIPv4(m[1]) || +m[2] > 32) return null;
  return { base: m[1], bits: +m[2] };
}
export function inCidr(ip, cidr) {
  const c = typeof cidr === 'string' ? parseCidr(cidr) : cidr;
  if (!c || !isIPv4(ip)) return false;
  const host = 2 ** (32 - c.bits);
  return Math.floor(ipNum(ip) / host) === Math.floor(ipNum(c.base) / host);
}
export function directedBroadcast(ip, netmask) {
  if (!isIPv4(ip) || !isIPv4(netmask)) return '255.255.255.255';
  const i = ipNum(ip), m = ipNum(netmask);
  return numIp((i - (i % (2 ** 32 - m || 2 ** 32))) + (2 ** 32 - 1 - m));
}

// "ALL" / null -> null; "1-4,9" or "1-4+9" or [1,2] -> sorted unique list. Throws on a bad entry.
export function parseUniverses(v) {
  if (v == null || v === '' || (typeof v === 'string' && /^all$/i.test(v.trim()))) return null;
  const parts = Array.isArray(v) ? v.map(String) : String(v).split(/[,+\s]+/).filter(Boolean);
  const set = new Set();
  for (const p of parts) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(p.trim());
    const a = m ? +m[1] : NaN, b = m ? +(m[2] ?? m[1]) : NaN;
    if (!m || a < 1 || b > 63999 || b < a || b - a > 4096) throw new Error(`UNIVERSES: BAD "${p}" (ALL, OR E.G. 1-4,9)`);
    for (let u = a; u <= b; u++) set.add(u);
  }
  if (!set.size) return null;
  return [...set].sort((x, y) => x - y);
}
// [1,2,3,4,9] -> "1-4,9"; null -> "ALL".
export function universesText(list) {
  if (!list) return 'ALL';
  const out = [];
  for (let i = 0; i < list.length; i++) {
    let j = i;
    while (j + 1 < list.length && list[j + 1] === list[j] + 1) j++;
    out.push(j > i ? `${list[i]}-${list[j]}` : String(list[i]));
    i = j;
  }
  return out.join(',');
}

function normTarget(t, i) {
  if (!t || typeof t !== 'object') return null;
  const protocol = PROTOCOLS[t.protocol] ? t.protocol : 'sacn';
  const route = t.bind?.strategy === 'route';
  let universes = null;
  try { universes = parseUniverses(t.universes); } catch { universes = null; }
  const b = t.bind || {};
  return {
    id: /^[a-z0-9_]{1,40}$/i.test(t.id || '') ? t.id : `t_${i + 1}`,
    role: ROLES.has(t.role) ? t.role : null,
    name: cleanName(t.name) || (route ? 'OS ROUTE' : `TARGET ${i + 1}`),
    enabled: t.enabled !== false,
    rdm: PROTOCOLS[protocol].rdmCapable ? t.rdm === true : false,
    kind: 'net',
    protocol,
    universes,
    bind: route ? { strategy: 'route' } : {
      strategy: 'ipv4',
      ipv4: isIPv4(b.ipv4) ? b.ipv4 : null,
      subnet: parseCidr(b.subnet) ? String(b.subnet).trim() : null,
      ifname: typeof b.ifname === 'string' && b.ifname.trim() ? b.ifname.trim().slice(0, 64) : null,
    },
    dest: protocol === 'artnet' && isIPv4(t.dest) ? t.dest : null,
    priority: PROTOCOLS[protocol].priority && PRI_OK(t.priority) ? t.priority : null,
  };
}

export const routeTarget = (enabled = true) => ({ id: 't_route', role: 'route', name: 'OS ROUTE', enabled, rdm: false, kind: 'net', protocol: 'sacn', universes: null, bind: { strategy: 'route' }, dest: null, priority: null });
const nicTarget = ip => ({ id: `t_nic_${slug(ip)}`, role: null, name: `NIC ${ip}`, enabled: true, rdm: false, kind: 'net', protocol: 'sacn', universes: null, bind: { strategy: 'ipv4', ipv4: ip, subnet: null, ifname: null }, dest: null, priority: null });

export function normalizeOutputs(c) {
  const seen = new Set(), names = new Set();
  const targets = [];
  for (const [i, raw] of (Array.isArray(c?.targets) ? c.targets : []).entries()) {
    const t = normTarget(raw, i);
    if (!t) continue;
    while (seen.has(t.id)) t.id = `${t.id}_${i}`;
    if (t.bind.strategy === 'route' && targets.some(x => x.bind.strategy === 'route')) continue;
    if (names.has(t.name)) t.name = `${t.name.slice(0, NAME_MAX - 3)} ${i + 1}`;
    seen.add(t.id); names.add(t.name);
    targets.push(t);
  }
  return { version: OUTPUTS_VERSION, mode: OUT_MODES.includes(c?.mode) ? c.mode : 'on', other: normOther(c?.other), kill: normKill(c?.kill), targets };
}

// No outputs.json yet: today's behaviour (OS route, or the --iface address), or the station's sacn-out.json.
export function defaultOutputs({ iface = null } = {}) {
  if (isIPv4(iface)) return normalizeOutputs({ mode: 'on', targets: [routeTarget(false), nicTarget(iface)] });
  return normalizeOutputs({ mode: 'on', targets: [routeTarget(true)] });
}
export function migrateSacnOut(old) {
  const mode = OUT_MODES.includes(old?.mode) ? old.mode : 'on';
  const nics = Array.isArray(old?.nics) ? [...new Set(old.nics.filter(isIPv4))].sort(ipCmp) : null;
  if (!nics) return normalizeOutputs({ mode, targets: [routeTarget(true)] });
  return normalizeOutputs({ mode, targets: [routeTarget(false), ...nics.map(nicTarget)] });
}
// What sacn-out.json says for this config: the enabled sACN addresses, or null (OS route) when only the route sends.
export function sacnOutProjection(cfg) {
  const on = cfg.targets.filter(t => t.enabled && t.protocol === 'sacn');
  const ips = on.filter(t => t.bind.strategy === 'ipv4' && t.bind.ipv4).map(t => t.bind.ipv4);
  return { mode: cfg.mode, nics: !ips.length && on.some(t => t.bind.strategy === 'route') ? null : [...new Set(ips)].sort(ipCmp) };
}

// Where one target sends from now. state: ok | disabled | down (its address is not up) | ambiguous (two adapters in
// its subnet) | unbound (nothing chosen).
export function resolveTarget(t, adapters) {
  if (t.bind.strategy === 'route') return { state: t.enabled ? 'ok' : 'disabled', ip: null, ifname: null, netmask: null };
  const b = t.bind;
  let hit = null, state = null;
  if (b.ipv4) hit = adapters.find(n => n.ip === b.ipv4) || null;
  if (!hit && b.subnet) {
    const m = adapters.filter(n => inCidr(n.ip, b.subnet));
    if (m.length === 1) hit = m[0]; else if (m.length > 1) state = 'ambiguous';
  }
  if (!hit && !state && b.ifname) hit = adapters.find(n => n.name === b.ifname) || null;
  if (!hit && !state) state = b.ipv4 || b.subnet || b.ifname ? 'down' : 'unbound';
  const r = hit ? { ip: hit.ip, ifname: hit.name, netmask: hit.netmask ?? null } : { ip: null, ifname: null, netmask: null };
  return { state: !t.enabled ? 'disabled' : hit ? 'ok' : state, ...r };
}

// Two enabled targets on one adapter (or both on the OS route) with one protocol and a shared universe.
export function outputsConflict(cfg, adapters) {
  const on = cfg.targets.filter(t => t.enabled).map(t => ({ t, r: resolveTarget(t, adapters) }))
    .map(({ t, r }) => ({ t, key: t.bind.strategy === 'route' ? 'route' : r.ip || t.bind.ipv4 })).filter(x => x.key);
  for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) {
    const a = on[i], b = on[j];
    if (a.key !== b.key || a.t.protocol !== b.t.protocol) continue;
    const shared = !a.t.universes || !b.t.universes || a.t.universes.some(u => b.t.universes.includes(u));
    if (shared) return `CONFLICT: ${a.t.name} AND ${b.t.name} BOTH SEND ${PROTOCOLS[a.t.protocol].label} ${a.key === 'route' ? 'ON THE OS ROUTE' : `FROM ${a.key}`}`;
  }
  return null;
}

// The sender's list: enabled targets that resolve, while the mode is not OFF.
export function senderTargets(cfg, adapters) {
  if (cfg.mode === 'off') return [];
  const out = [];
  for (const t of cfg.targets) {
    const r = resolveTarget(t, adapters);
    if (r.state !== 'ok') continue;
    out.push({ id: t.id, ip: r.ip, protocol: t.protocol, universes: t.universes ? new Set(t.universes) : null, priority: t.priority ?? null,
      dest: t.protocol === 'artnet' ? (t.dest || directedBroadcast(r.ip, r.netmask)) : null });
  }
  return out;
}

const nextId = (cfg, base) => { let id = `t_${slug(base)}`, n = 2; while (cfg.targets.some(t => t.id === id)) id = `t_${slug(base)}_${n++}`; return id; };
const checkName = (cfg, name, self = null) => {
  const n = cleanName(name);
  if (!n) throw new Error('NAME NEEDED');
  if (cfg.targets.some(t => t.id !== self && t.name === n)) throw new Error(`NAME ${n} IN USE`);
  return n;
};
function setRdm(t, v) {
  if (v == null) return;
  if (!PROTOCOLS[t.protocol].rdmCapable) throw new Error(`RDM: NOT ON ${PROTOCOLS[t.protocol].label}`);
  t.rdm = v === true || /^on$/i.test(String(v));
}
function setBindIp(t, ip) {
  if (ip == null || ip === '') { t.bind = { strategy: 'ipv4', ipv4: null, subnet: null, ifname: null }; return; }
  if (!isIPv4(ip)) throw new Error(`BAD ADDRESS ${ip}`);
  // The address is the key. A stale OS name is cleared (names churn on Windows); the view shows the live one.
  t.bind = { strategy: 'ipv4', ipv4: ip, subnet: t.bind?.subnet || null, ifname: null };
}

// Profile rows for this show type that are not there yet (by role), unbound until REMAP. Existing rows untouched.
export function applyProfile(cfg, kind) {
  const p = profileFor(kind);
  const next = normalizeOutputs(cfg);
  const add = [];
  for (const [role, label] of [['plant', p.plant], ['control', p.control]]) {
    if (!label || next.targets.some(t => t.role === role)) continue;
    const name = next.targets.some(t => t.name === label) ? `${label} 2` : label;
    const t = normTarget({ id: nextId(next, role), role, name, enabled: true, protocol: 'sacn', bind: { strategy: 'ipv4' } }, next.targets.length);
    next.targets.push(t); add.push(t.name);
  }
  return { cfg: next, added: add };
}

// One change from the panel. ops: { mode } | { applyProfile: kind } | { add: {...} } | { id, set: {...} } |
// { id, remap: { ipv4 } } | { id, remove: true }. Returns { ok, cfg, message } or { ok: false, message }.
export function editOutputs(cfg0, op, adapters = []) {
  try {
    let cfg = normalizeOutputs(cfg0);
    let message = 'SAVED';
    if (!op || typeof op !== 'object') throw new Error('NOTHING TO CHANGE');
    if (op.other !== undefined) {
      if (op.other === null || op.other.priority == null || op.other.priority === '') { cfg.other = null; message = 'OTHER CONSOLE CLEARED'; }
      else { cfg.other = { name: cleanName(op.other.name) || 'OTHER', priority: parsePriority(op.other.priority, 'OTHER CONSOLE PRIORITY') }; message = `OTHER CONSOLE ${cfg.other.name} ${cfg.other.priority}`; }
    } else if (op.kill !== undefined) {
      const how = String(op.kill?.how ?? 'stop').toLowerCase();
      if (!KILL_HOW.includes(how)) throw new Error('KILL IS STOP OR TERMINATE');
      cfg.kill = { how, at: new Date().toISOString(), by: typeof op.kill?.by === 'string' ? op.kill.by.slice(0, 60) : null };
      message = `OUTPUT KILLED · ${how === 'stop' ? 'STOPPED' : 'STREAM TERMINATED'}`;
    } else if (op.release !== undefined) {
      cfg.kill = null; message = 'OUTPUT RELEASED';
    } else if (op.mode != null) {
      const m = String(op.mode).toLowerCase();
      if (!OUT_MODES.includes(m)) throw new Error('MODE IS ON, BACKUP OR OFF');
      cfg.mode = m; message = `OUTPUT ${m.toUpperCase()}`;
    } else if (op.applyProfile !== undefined) {
      const r = applyProfile(cfg, op.applyProfile);
      cfg = r.cfg; message = r.added.length ? `ADDED ${r.added.join(', ')}` : 'PROFILE ROWS PRESENT';
    } else if (op.add) {
      const a = op.add;
      const protocol = a.protocol == null ? 'sacn' : String(a.protocol).toLowerCase().replace(/[^a-z]/g, '');
      if (!PROTOCOLS[protocol]) throw new Error('PROTOCOL IS SACN OR ARTNET');
      const route = a.route === true;
      if (route && cfg.targets.some(t => t.bind.strategy === 'route')) throw new Error('OS ROUTE ALREADY LISTED');
      const name = route ? checkName(cfg, a.name || 'OS ROUTE') : checkName(cfg, a.name);
      const role = ROLES.has(a.role) && a.role !== 'route' ? a.role : route ? 'route' : null;
      if (role && role !== 'route' && cfg.targets.some(t => t.role === role)) throw new Error(`${role.toUpperCase()} ROW ALREADY LISTED`);
      const t = { id: nextId(cfg, route ? 'route' : role || name), role, name, enabled: a.enabled !== false, rdm: false, kind: 'net', protocol,
        universes: parseUniverses(a.universes), bind: route ? { strategy: 'route' } : { strategy: 'ipv4', ipv4: null, subnet: null, ifname: null }, dest: null };
      if (!route) setBindIp(t, a.ipv4);
      if (a.dest != null && a.dest !== '') { if (protocol !== 'artnet') throw new Error('DEST IS FOR ART-NET'); if (!isIPv4(a.dest)) throw new Error(`BAD ADDRESS ${a.dest}`); t.dest = a.dest; }
      setRdm(t, a.rdm);
      cfg.targets.push(t); message = `ADDED ${name}`;
    } else if (op.id != null) {
      const t = cfg.targets.find(x => x.id === op.id);
      if (!t) throw new Error(`NO TARGET ${op.id}`);
      if (op.remove) { cfg.targets = cfg.targets.filter(x => x !== t); message = `REMOVED ${t.name}`; }
      else if (op.remap !== undefined) {
        if (t.bind.strategy === 'route') throw new Error('OS ROUTE HAS NO ADAPTER');
        const ip = op.remap?.ipv4 ?? null;
        if (ip && !adapters.some(n => n.ip === ip)) throw new Error(`NO ADAPTER ${ip}`);
        setBindIp(t, ip);
        message = ip ? `${t.name} → ${ip}` : `${t.name} UNBOUND`;
      } else if (op.set && typeof op.set === 'object') {
        const s = op.set;
        if (s.name != null) t.name = checkName(cfg, s.name, t.id);
        if (s.enabled != null) t.enabled = !!s.enabled;
        if (s.protocol != null) {
          const p = String(s.protocol).toLowerCase().replace(/[^a-z]/g, '');
          if (!PROTOCOLS[p]) throw new Error('PROTOCOL IS SACN OR ARTNET');
          t.protocol = p;
          if (!PROTOCOLS[p].rdmCapable) t.rdm = false;
          if (p !== 'artnet') t.dest = null;
          if (!PROTOCOLS[p].priority) t.priority = null;
        }
        if ('universes' in s) t.universes = parseUniverses(s.universes);
        if ('priority' in s) {
          if (!PROTOCOLS[t.protocol].priority && s.priority != null && s.priority !== '') throw new Error(`PRIORITY: NOT ON ${PROTOCOLS[t.protocol].label}`);
          t.priority = parsePriority(s.priority);
        }
        if ('subnet' in s) {
          if (t.bind.strategy === 'route') throw new Error('OS ROUTE HAS NO ADAPTER');
          if (s.subnet && !parseCidr(s.subnet)) throw new Error(`BAD SUBNET ${s.subnet} (E.G. 10.0.0.0/8)`);
          t.bind.subnet = s.subnet ? String(s.subnet).trim() : null;
        }
        if ('dest' in s) {
          if (s.dest && t.protocol !== 'artnet') throw new Error('DEST IS FOR ART-NET');
          if (s.dest && !isIPv4(s.dest)) throw new Error(`BAD ADDRESS ${s.dest}`);
          t.dest = s.dest || null;
        }
        setRdm(t, s.rdm);
        message = 'priority' in s && Object.keys(s).length === 1 ? `${t.name} PRIORITY ${t.priority ?? 'SHOW'}`
          : s.rdm != null && Object.keys(s).length === 1 ? `${t.name} RDM ${t.rdm ? 'ON' : 'OFF'}`
          : s.enabled != null && Object.keys(s).length === 1 ? `${t.name} ${t.enabled ? 'ON' : 'OFF'}` : `${t.name} SAVED`;
      } else throw new Error('NOTHING TO CHANGE');
    } else throw new Error('NOTHING TO CHANGE');
    cfg = normalizeOutputs(cfg);
    const clash = outputsConflict(cfg, adapters);
    if (clash) throw new Error(clash);
    return { ok: true, cfg, message };
  } catch (e) {
    return { ok: false, message: e.message };
  }
}

const STATE_TEXT = { ok: 'SENDING', disabled: 'OFF', down: 'DOWN', unbound: 'UNBOUND', ambiguous: 'AMBIGUOUS', held: 'HELD', off: 'MODE OFF', killed: 'KILLED' };

// The panel's view of the config: every target with where it binds now, what it sends and its counters.
// stats: id -> { packets, errors, lastError }. held: the engine sends nothing (pair syncing, or --no-sacn).
export function outputsView(cfg, adapters, { stats = {}, showKind = '', held = false, artnetHeld = false } = {}) {
  const p = profileFor(showKind);
  const targets = cfg.targets.map(t => {
    const r = resolveTarget(t, adapters);
    let state = r.state;
    if (state === 'ok' && cfg.kill) state = 'killed';
    else if (state === 'ok' && cfg.mode === 'off') state = 'off';
    else if (state === 'ok' && (held || (artnetHeld && t.protocol === 'artnet'))) state = 'held';
    const st = stats[t.id] || { packets: 0, errors: 0, lastError: null };
    const P = PROTOCOLS[t.protocol];
    return {
      id: t.id, role: t.role, name: t.name, enabled: t.enabled, kind: t.kind, protocol: t.protocol, protocolLabel: P.label,
      universes: t.universes, universesText: universesText(t.universes),
      bind: t.bind, dest: t.dest, priority: t.priority ?? null, priorityCapable: P.priority,
      resolved: { ip: r.ip, ifname: r.ifname, ...(t.protocol === 'artnet' && r.ip ? { dest: t.dest || directedBroadcast(r.ip, r.netmask) } : {}) },
      bindText: t.bind.strategy === 'route' ? 'OS ROUTE' : r.ip ? `${r.ip}${r.ifname ? ` · ${r.ifname}` : ''}` : t.bind.ipv4 || (t.bind.subnet ? `SUBNET ${t.bind.subnet}` : '—'),
      state, stateText: STATE_TEXT[state] || state.toUpperCase(),
      rdmCapable: P.rdmCapable, rdm: P.rdmCapable ? t.rdm : null, rdmText: P.rdmCapable ? (t.rdm ? 'ARMED · NO RDM ENGINE' : 'OFF') : null,
      live: !!r.ip || t.bind.strategy === 'route',
      packets: st.packets || 0, errors: st.errors || 0, lastError: st.lastError || null,
    };
  });
  const used = new Map();
  for (const t of targets) if (t.resolved.ip) used.set(t.resolved.ip, [...(used.get(t.resolved.ip) || []), t.name]);
  const sending = targets.filter(t => t.state === 'ok');
  return {
    mode: cfg.mode, other: cfg.other, kill: cfg.kill,
    profile: { kind: p.kind, set: p.set, plant: p.plant, control: p.control, optionalNet: p.optionalNet },
    optionalSlot: p.optionalNet && !cfg.targets.some(t => t.role === 'optional'),
    missingRoles: [['plant', p.plant], ['control', p.control]].filter(([role, label]) => label && !cfg.targets.some(t => t.role === role)).map(([role, label]) => ({ role, label })),
    targets,
    adapters: adapters.map(n => ({ name: n.name, ip: n.ip, netmask: n.netmask, usedBy: used.get(n.ip) || [] })),
    summary: cfg.kill ? 'KILLED' : sending.length ? `SENDING ${sending.length} NET` : 'NONE',
  };
}

// ---- the host: file, adapters, and the sender ----
// The look server makes one. out: a SacnOutput (setTargets, targetStats, last) or null with --no-sacn.
export class OutputsHost {
  constructor({ dir, file = null, iface = null, out = null, adapters = () => listAdapters(), pollMs = 5000, log = () => {}, warn = () => {} }) {
    this.file = file || path.join(dir, 'outputs.json');
    this.legacyFile = path.join(path.dirname(this.file), 'sacn-out.json');
    this.out = out;
    this.adapters = adapters;
    this.pollMs = pollMs;
    this.log = log; this.warn = warn;
    this.keepLegacy = false;
    this.nics = [];
    this.cfg = this._load(iface);
    this.refresh(true);
  }
  _read(f) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') this.warn(`${path.basename(f)}: ${e.message}`); return undefined; } }
  _load(iface) {
    const cur = this._read(this.file);
    if (cur !== undefined) { this.keepLegacy = fs.existsSync(this.legacyFile); return normalizeOutputs(cur); }
    const old = this._read(this.legacyFile);
    if (old !== undefined) {
      this.keepLegacy = true;
      const cfg = migrateSacnOut(old);
      this.log(`Outputs: ${path.basename(this.file)} made from sacn-out.json (${cfg.targets.filter(t => t.enabled).map(t => t.name).join(', ') || 'none'})`);
      this._write(cfg);
      return cfg;
    }
    return defaultOutputs({ iface });
  }
  _write(cfg) {
    const tmp = `${this.file}.tmp`;
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(tmp, JSON.stringify(cfg, null, 1));
    fs.renameSync(tmp, this.file);
    if (this.keepLegacy) { try { fs.writeFileSync(this.legacyFile, JSON.stringify(sacnOutProjection(cfg), null, 1)); } catch (e) { this.warn(`sacn-out.json: ${e.message}`); } }
  }
  // Re-reads the adapters; rebinds the sender when an address came or went (and on force).
  refresh(force = false) {
    let nics = this.nics;
    try { nics = this.adapters(); } catch (e) { this.warn(`adapters: ${e.message}`); }
    const key = JSON.stringify(nics);
    if (!force && key === this._nicKey) return false;
    this._nicKey = key; this.nics = nics;
    this.apply();
    return true;
  }
  apply() {
    if (!this.out) return;
    this.out.setTargets(senderTargets(this.cfg, this.nics));
    this.out.backup = this.cfg.mode === 'backup';
    const was = !!this.out.killed;
    this.out.killed = !!this.cfg.kill;
    if (!was && this.cfg.kill?.how === 'terminate') this.out.terminateAll();
  }
  get kill() { return this.cfg.kill; }
  // The pair leader's kill, copied on the follower (src/look/pair.js). Saved, so a restart keeps it. true when changed.
  adoptKill(k) {
    const next = normKill(k);
    if (JSON.stringify(next) === JSON.stringify(this.cfg.kill)) return false;
    const cfg = { ...this.cfg, kill: next };
    try { this._write(cfg); } catch (e) { this.warn(`outputs.json: ${e.message}`); }
    this.cfg = cfg;
    this.apply();
    return true;
  }
  edit(op) {
    this.refresh();
    const r = editOutputs(this.cfg, op, this.nics);
    if (!r.ok) return r;
    try { this._write(r.cfg); } catch (e) { return { ok: false, message: `NOT SAVED: ${e.code || e.message}` }; }
    this.cfg = r.cfg;
    this.apply();
    return { ok: true, message: r.message };
  }
  view(opts = {}) {
    return { ...outputsView(this.cfg, this.nics, { stats: this.out?.targetStats?.() || {}, held: !this.out || !!this.out.hold,
      artnetHeld: !!this.out && (this.cfg.mode === 'backup' || this.out.priorityOffset > 0), ...opts }),
    file: this.file, engine: this.out ? 'on' : 'off', unicast: this.out?.unicast || null };
  }
  // LIVE: the last frame of each universe this target sends (what the engine put on its socket).
  live(id) {
    const t = this.cfg.targets.find(x => x.id === id);
    if (!t) return { ok: false, message: `NO TARGET ${id}` };
    const v = this.view().targets.find(x => x.id === id);
    const frames = {};
    for (const sp of Object.values(this.out?.last || {})) for (const [u, data] of Object.entries(sp)) {
      if (t.universes && !t.universes.includes(+u)) continue;
      const cur = frames[u];
      if (!cur) frames[u] = Uint8Array.from(data); else for (let i = 0; i < 512; i++) if (data[i] > cur[i]) cur[i] = data[i];
    }
    const sending = v.state === 'ok';
    return { ok: true, id, name: t.name, protocol: v.protocolLabel, bind: v.bindText, state: v.state, stateText: v.stateText, packets: v.packets, errors: v.errors,
      universes: Object.keys(frames).map(Number).sort((a, b) => a - b).map(u => ({ universe: u, data: sending ? Buffer.from(frames[u]).toString('base64') : null })) };
  }
  start() { if (!this.timer && this.pollMs > 0) { this.timer = setInterval(() => this.refresh(), this.pollMs); this.timer.unref?.(); } }
  stop() { clearInterval(this.timer); this.timer = null; }
}
