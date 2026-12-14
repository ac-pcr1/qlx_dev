// QLX look engine: from resolved parameters to DMX frames, and a fixed-rate sACN output loop.
import dgram from 'node:dgram';
import crypto from 'node:crypto';
import { renderFixture } from './profile.js';
import { buildPacket, buildSyncPacket, multicastAddress, SACN_PORT } from '../sacn.js';

// Trim: intensity is a scale in % (90 = this fixture runs at 90 % of what the look asks); any other parameter
// is an offset in its own units (cct: -200 = 200 K warmer).
export function applyTrim(values, trim) {
  if (!trim || !Object.keys(trim).length) return values;
  const v = { ...values };
  for (const [p, t] of Object.entries(trim)) {
    if (v[p] == null) continue;
    v[p] = p === 'intensity' ? v[p] * t / 100 : v[p] + t;
  }
  return v;
}

// Dimmer curve on intensity (0..100 in and out), the last thing before the profile writes DMX: after the
// grand master, safe and trim. linear | s | square | log, or custom [in, out] points (see curveProblem in show.js).
export function applyCurve(curve, x) {
  if (curve == null || curve === 'linear') return x;
  const v = Math.max(0, Math.min(100, x)) / 100;
  switch (curve) {
    case 's': return 100 * v * v * (3 - 2 * v);
    case 'square': return 100 * v * v;
    case 'log': return 100 * Math.log10(1 + 9 * v);
  }
  if (!Array.isArray(curve) || curve.length < 2) return x;
  const c = curve, xv = v * 100;
  if (xv >= c[c.length - 1][0]) return c[c.length - 1][1];  // at or past the last point (a step at 100 lands here)
  if (xv < c[0][0]) return c[0][1];
  for (let k = 1; k < c.length; k++) {
    const [a0, b0] = c[k - 1], [a1, b1] = c[k];
    if (xv < a1) return a1 === a0 ? b1 : b0 + (b1 - b0) * (xv - a0) / (a1 - a0);
  }
  return c[c.length - 1][1];
}

export function shapeFixture(values, F) {
  const v = applyTrim(values, F.trim);
  if (v.intensity != null && F.curve && F.curve !== 'linear') return { ...v, intensity: applyCurve(F.curve, v.intensity) };
  return v;
}

// { universe: Uint8Array(512) } for every universe a space owns (unpatched slots stay 0).
export function spaceFrames(show, S, resolved) {
  const out = {};
  for (const u of Object.keys(S.universes)) out[u] = new Uint8Array(512);
  for (const id of S.fixtures) {
    const F = show.fixtures[id];
    const v = shapeFixture(resolved[id] || {}, F);
    renderFixture(F.mode, v, out[F.universe], F.address);
    for (const A of F.also || []) renderFixture(F.mode, v, out[A.universe], A.address);
  }
  return out;
}

export function allFrames(show, resolvedAll) {
  const out = {};
  for (const S of Object.values(show.spaces)) out[S.id] = spaceFrames(show, S, resolvedAll[S.id] || {});
  return out;
}

// Unicast targets: "10.0.0.5" (every universe), or a list, each IP optionally followed by @universes:
//   10.0.0.5,10.0.0.6@3,10.0.0.7@4-6+9
// gives [{ ip, universes: Set | null }]. null means every universe. Throws on a bad entry, so a typo stops the start
// instead of quietly sending a universe nowhere.
export function parseUnicast(spec) {
  if (spec == null || spec === '' || spec === true) return null;
  const list = Array.isArray(spec) ? spec : String(spec).split(',');
  const targets = [];
  for (const raw of list) {
    const e = String(raw).trim();
    if (!e) continue;
    const [ip, us, extra] = e.split('@');
    const parts = ip.split('.');
    if (extra != null || parts.length !== 4 || !parts.every(p => /^\d{1,3}$/.test(p) && +p <= 255)) throw new Error(`--unicast: "${e}" is not an IPv4 address (optionally @universes, e.g. 10.0.0.7@4-6+9)`);
    let universes = null;
    if (us != null) {
      universes = new Set();
      for (const r of us.split('+')) {
        const m = /^(\d+)(?:-(\d+))?$/.exec(r.trim());
        if (!m || +m[1] < 1 || +(m[2] ?? m[1]) > 63999 || +(m[2] ?? m[1]) < +m[1]) throw new Error(`--unicast: bad universe "${r}" in "${e}"`);
        for (let u = +m[1]; u <= +(m[2] ?? m[1]); u++) universes.add(u);
      }
    }
    targets.push({ ip, universes });
  }
  return targets.length ? targets : null;
}

// Art-Net 4 ArtDmx (OpCode 0x5000). Port-Address = universe - 1 (sACN universe 1 is Art-Net 0:0:0), as the Rust
// engine's --artnet does. Art-Net has no priority: a backup copy holds its Art-Net targets.
export const ARTNET_PORT = 6454;
export function buildArtDmx({ universe, data, sequence = 0 }) {
  const pa = (universe - 1) & 0x7fff;
  const len = 512;
  const buf = Buffer.alloc(18 + len);
  buf.write('Art-Net\0', 0, 'latin1');
  buf.writeUInt16LE(0x5000, 8);
  buf.writeUInt16BE(14, 10);
  buf.writeUInt8(sequence & 0xff, 12);
  buf.writeUInt8(0, 13);
  buf.writeUInt8(pa & 0xff, 14);
  buf.writeUInt8((pa >> 8) & 0x7f, 15);
  buf.writeUInt16BE(len, 16);
  Buffer.from(data.buffer, data.byteOffset, Math.min(len, data.length)).copy(buf, 18);
  return buf;
}

// Sends every owned universe at a fixed rate (sACN receivers expect a steady stream; a backup takes over on
// silence, not on a stale value). A space with "sync" tags its universes with that sync address and sends one
// sync packet after them, so the main studio's four universes change on the same frame.
//
// Multi-homed (SETUP > OUTPUTS, src/look/outputs.js): one socket per output target, bound to that target's adapter
// address (null = the OS route), each sending only its universes (null = all). setTargets([{ id, ip, protocol,
// universes: Set | null, dest }]) rebinds; a target taken off hears stream terminated first. With no targets given
// it sends on the OS route (with --iface as the multicast interface), as before.
export class SacnOutput {
  constructor({ show, frame, sourceName, unicast = null, iface, socket = null, targets = null, onError = () => {}, onPacket = null, now = () => Date.now() }) {
    this.show = show;
    this.frame = frame;            // () => allFrames(...) for "now"
    this.sourceName = sourceName || show.output.sourceName;
    this.targets = parseUnicast(unicast);   // null = multicast
    this.unicast = this.targets ? this.targets.map(t => t.universes ? `${t.ip}@${[...t.universes].join('+')}` : t.ip).join(',') : null;
    this.iface = iface || null;
    this.cid = crypto.randomBytes(16);
    this.seq = {};
    this.syncSeq = {};
    this.artSeq = {};
    this.stats = { frames: 0, packets: 0, errors: 0, lastError: null };
    this.onError = onError;
    this.onPacket = onPacket;   // (buf) => {}: every packet as sent (the sACN monitor's view of this box's own output)
    this.last = null;
    // Redundant pair (src/look/pair.js): a follower sends at priorityOffset below the show's priority; a copy that is
    // still syncing holds (sends nothing) so it never puts its own stale levels on the wire.
    this.priorityOffset = 0;
    this.hold = false;
    // OUTPUTS mode BACKUP: sACN at backupOffset below the show's priority, Art-Net held.
    this.backup = false;
    this.backupOffset = 10;
    // KILL (SETUP > OUTPUTS): nothing sent while set. Stream terminated is sent once by terminateAll(), when chosen.
    this.killed = false;
    this.now = now;
    // What the last frame put on the sockets: { at, universes: { u: [priority, ...] }, artnet }. Not updated while
    // nothing is sent (hold, kill, no target), so its age says whether this copy is on the wire.
    this.lastSend = null;
    this.outs = new Map();   // target id -> { id, ip, protocol, universes, dest, sock, ready, packets, errors, lastError }
    if (socket) this.outs.set('', { id: '', ip: null, protocol: 'sacn', universes: null, dest: null, sock: socket, ready: true, injected: true, packets: 0, errors: 0, lastError: null });
    else this.setTargets(targets || [{ id: '', ip: null, protocol: 'sacn', universes: null }]);
  }
  _err(e, o) { this.stats.errors++; this.stats.lastError = e.message; if (o) { o.errors++; o.lastError = e.message; } this.onError(e); }
  _open(t) {
    const o = { id: t.id, ip: t.ip || null, protocol: t.protocol || 'sacn', universes: t.universes || null, dest: t.dest || null, priority: t.priority ?? null, ready: false, packets: 0, errors: 0, lastError: null };
    o.sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    o.sock.on('error', e => this._err(e, o));
    o.sock.bind({ port: 0, ...(o.ip ? { address: o.ip } : {}) }, () => {
      try {
        if (o.protocol === 'artnet') o.sock.setBroadcast(true);
        else { o.sock.setMulticastTTL(8); const mif = o.ip || this.iface; if (mif) o.sock.setMulticastInterface(mif); }
        o.ready = true;
      } catch (e) { this._err(e, o); }
    });
    return o;
  }
  // force: send even while held or killed (KILL with stream terminated).
  _terminate(o, force = false) {
    if (!o.ready || o.protocol !== 'sacn' || (!force && (this.hold || this.killed))) return;
    for (const S of Object.values(this.show.spaces)) for (const u of Object.keys(S.universes)) {
      if (o.universes && !o.universes.has(+u)) continue;
      const pkt = buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: o.priority ?? S.universes[u].priority, sequence: ((this.seq[u] ?? 0) + 1) & 0xff, universe: +u, data: new Uint8Array(512), terminated: true });
      for (let i = 0; i < 3; i++) this._sendOn(o, pkt, +u);
    }
  }
  // Stream terminated (E1.31 option bit 6), three packets per universe, on every sACN target. Sockets stay open.
  terminateAll() { this._refreshMulticast(); for (const o of this.outs.values()) this._terminate(o, true); }
  _closeOut(o) { if (o.injected) return; this._terminate(o); setTimeout(() => { try { o.sock.close(); } catch {} }, 100); }
  // Rebinds to this list; a target whose address, protocol and destination are unchanged keeps its socket and counters.
  setTargets(list) {
    const want = new Map((list || []).map(t => [t.id, t]));
    for (const [id, o] of this.outs) {
      const t = want.get(id);
      if (t && (t.ip || null) === o.ip && (t.protocol || 'sacn') === o.protocol && (t.dest || null) === o.dest) { o.universes = t.universes || null; o.priority = t.priority ?? null; continue; }
      if (o.injected && !t) continue;
      this._closeOut(o);
      this.outs.delete(id);
    }
    for (const [id, t] of want) if (!this.outs.has(id)) this.outs.set(id, this._open(t));
  }
  targetStats() { return Object.fromEntries([...this.outs].map(([k, o]) => [k, { packets: o.packets, errors: o.errors, lastError: o.lastError, ready: o.ready }])); }
  _sendOn(o, buf, u) {
    if (!o.ready) return;
    // A universe no unicast target takes stays on multicast, so receivers can move to unicast one at a time.
    const universes = this._about || [u];
    const to = this.targets ? this.targets.filter(t => !t.universes || universes.some(x => t.universes.has(x))).map(t => t.ip) : [];
    if (!this.targets || universes.some(x => this._mc?.has(x))) to.push(multicastAddress(u));
    for (const ip of to) o.sock.send(buf, SACN_PORT, ip, e => { if (e) this._err(e, o); else { o.packets++; this.stats.packets++; } });
  }
  // u: the universe (or sync address) for multicast; universes: which universes the packet is about, to pick targets
  // (a sync packet goes to every target that gets one of its space's universes).
  // outs: only these targets (one priority group); tap: hand the packet to onPacket.
  _send(buf, u, universes = [u], outs = null, tap = true) {
    if (tap && this.onPacket) { try { this.onPacket(buf); } catch {} }
    this._about = universes;
    for (const o of outs || this.outs.values()) {
      if (o.protocol !== 'sacn') continue;
      if (o.universes && !universes.some(x => o.universes.has(x))) continue;
      this._sendOn(o, buf, u);
    }
    this._about = null;
  }
  _sendArt(o, u, data) {
    if (!o.ready || (o.universes && !o.universes.has(u))) return;
    this.artSeq[u] = ((this.artSeq[u] ?? 0) % 255) + 1;   // 1..255 (0 = no sequencing)
    o.sock.send(buildArtDmx({ universe: u, data, sequence: this.artSeq[u] }), ARTNET_PORT, o.dest || '255.255.255.255', e => { if (e) this._err(e, o); else { o.packets++; this.stats.packets++; } });
  }
  // Show universes no unicast target receives: they go out multicast (empty with no --unicast).
  _refreshMulticast() { this._mc = new Set(this.unsent()); }   // once a frame: the patch can change while running
  unsent() {
    if (!this.targets) return [];
    const all = [...new Set(Object.values(this.show.spaces).flatMap(S => Object.keys(S.universes).map(Number)))];
    return all.filter(u => !this.targets.some(t => !t.universes || t.universes.has(u))).sort((a, b) => a - b);
  }
  // The priority one target sends for a universe: its own (SETUP > OUTPUTS) or the show's, less the standby offset
  // (pair follower, or OUTPUTS mode BACKUP; the larger of the two, never both).
  offset() { return Math.max(this.priorityOffset || 0, this.backup ? this.backupOffset : 0); }
  sendPriority(o, showPri) {
    const p = o.priority ?? showPri, off = this.offset();
    return off && p != null ? Math.max(0, p - off) : p;
  }
  // One output frame: every universe of every space, then sync packets. Targets with different priorities get their
  // own packet; the sACN monitor's tap sees the highest.
  tick() {
    const frames = this.frame();
    this.last = frames;
    if (this.hold || this.killed) return frames;
    this._refreshMulticast();
    this.stats.frames++;
    const off = this.offset();
    const art = off ? [] : [...this.outs.values()].filter(o => o.protocol === 'artnet' && o.ready);
    const sacn = [...this.outs.values()].filter(o => o.protocol === 'sacn');
    const sent = {};
    for (const S of Object.values(this.show.spaces)) {
      const sync = S.sync || 0;
      for (const [u, data] of Object.entries(frames[S.id] || {})) {
        this.seq[u] = ((this.seq[u] ?? -1) + 1) & 0xff;
        const groups = new Map();
        for (const o of sacn) {
          if (o.universes && !o.universes.has(+u)) continue;
          const p = this.sendPriority(o, S.universes[u].priority);
          if (!groups.has(p)) groups.set(p, []);
          groups.get(p).push(o);
        }
        let first = true;
        for (const [p, outs] of [...groups].sort((a, b) => b[0] - a[0])) {
          this._send(buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: p, sequence: this.seq[u], universe: +u, data, syncAddress: sync }), +u, [+u], outs, first);
          first = false;
          if (outs.some(o => o.ready)) (sent[u] ||= []).push(p);
        }
        const arts = art.filter(o => !o.universes || o.universes.has(+u));
        for (const o of arts) this._sendArt(o, +u, data);
        if (arts.length) (sent[u] ||= []).push('artnet');
      }
      if (sync) {
        this.syncSeq[sync] = ((this.syncSeq[sync] ?? -1) + 1) & 0xff;
        this._send(buildSyncPacket({ cid: this.cid, sequence: this.syncSeq[sync], syncAddress: sync }), sync, Object.keys(frames[S.id] || {}).map(Number));
      }
    }
    if (Object.keys(sent).length) this.lastSend = { at: this.now(), universes: sent, offset: off };
    return frames;
  }
  start() {
    if (this.timer) return;
    this.timer = setInterval(() => { try { this.tick(); } catch (e) { this._err(e); } }, Math.round(1000 / this.show.output.rateHz));
  }
  // Stream terminated, three times (E1.31 6.2.6), so a backup takes over at once.
  stop() {
    clearInterval(this.timer); this.timer = null;
    if (this.killed) return;   // KILL: receivers already hold (stop) or have been told (terminate)
    this._refreshMulticast();
    for (const S of Object.values(this.show.spaces)) for (const u of Object.keys(S.universes)) {
      const pkt = buildPacket({ cid: this.cid, sourceName: this.sourceName, priority: S.universes[u].priority, sequence: ((this.seq[u] ?? 0) + 1) & 0xff, universe: +u, data: new Uint8Array(512), terminated: true });
      for (let i = 0; i < 3; i++) this._send(pkt, +u);
    }
  }
  close() { this.stop(); setTimeout(() => { for (const o of this.outs.values()) try { o.sock.close(); } catch {} }, 100); }
}
