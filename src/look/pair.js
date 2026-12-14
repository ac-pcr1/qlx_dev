// QLX look server: two copies as a primary/backup pair (SETUP > PAIR). Built on the older controller's PeerNode
// (src/peer.js): one copy leads and runs every command; the other copies the leader's show and live state every
// poll, sends the same levels at a lower sACN priority, and takes the lead when the leader stops answering.
//
// Settings live beside the show, per machine, never in the show file: <show>.pair.json
//   { enabled, node: 'A' | 'B', peer: 'http://host:8080', key, failoverMs, pollMs, priorityOffset }
// --node, --peer and --pair-key (or QLX_PAIR_KEY) on the command line override the file for that run.
//
// Link: plain HTTP between the copies, every call carries the shared pair key (x-qlx-pair):
//   POST /api/peer/hello      who answers (SETUP > PAIR > TEST)
//   POST /api/peer/sync       the poll: role and term; the leader answers with its state (and its show when it changed)
//   POST /api/peer/apply      a command sent to the follower, run by the leader
//   POST /api/peer/promote    the leader hands over on purpose
//   POST /api/peer/handover   ask the leader to hand over (HAND OVER pressed on the follower)
//   POST /api/peer/kill       KILL / RELEASE pressed on the follower: the leader sets it, the follower copies it back
//
// KILL (SETUP > OUTPUTS) is pair-wide: the leader's kill rides in every sync answer and in a handover, so a killed
// leader keeps answering and its follower stays silent too. Neither copy takes the rig until RELEASE.
import crypto from 'node:crypto';
import os from 'node:os';
import { PeerNode } from '../peer.js';

export const PAIR_DEFAULTS = Object.freeze({ enabled: false, node: 'A', peer: '', key: '', failoverMs: 1500, pollMs: 200, priorityOffset: 10 });
export const PAIR_LIMITS = Object.freeze({ failoverMs: [500, 10000], pollMs: [50, 1000], priorityOffset: [1, 100] });
export const PEER_PORT = 8080;
const KEY_RE = /^[A-Za-z0-9_-]{16,128}$/;

// '10.0.0.12', 'lx-b:8081', 'http://lx-b:8080/' -> 'http://10.0.0.12:8080' etc. null when it is not an address.
export function peerUrl(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return null;
  if (!/^https?:\/\//i.test(s)) s = `http://${s}`;
  let u;
  try { u = new URL(s); } catch { return null; }
  if (!u.hostname || (u.pathname && u.pathname !== '/') || u.search || u.hash || u.username || u.password) return null;
  return `${u.protocol}//${u.hostname.includes(':') && !u.hostname.startsWith('[') ? `[${u.hostname}]` : u.hostname}:${u.port || PEER_PORT}`;
}

// This machine's own names and addresses: loopback, every interface address, the host name.
export function ownHosts() {
  const set = new Set(['localhost', '0.0.0.0', '::', '::1', os.hostname().toLowerCase(), `${os.hostname().toLowerCase()}.local`]);
  for (const list of Object.values(os.networkInterfaces())) for (const a of list || []) set.add(String(a.address).toLowerCase());
  return set;
}
// A peer address that is this copy: one of this machine's names or addresses (any 127.x) and this copy's port.
// Another port on the same machine is a real second copy (two copies on one box, as the tests run them).
export function pointsAtSelf(url, port, hosts = ownHosts()) {
  let u;
  try { u = new URL(url); } catch { return false; }
  const host = u.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (Number(u.port || PEER_PORT) !== Number(port)) return false;
  return hosts.has(host) || /^127\./.test(host) || /^::ffff:(127\.|7f)/.test(host);
}

export const newPairKey = () => crypto.randomBytes(18).toString('base64url');

// A stored or edited config, cleaned. Unknown fields dropped; out-of-range numbers back to the default.
export function pairConfig(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const out = { ...PAIR_DEFAULTS };
  out.enabled = r.enabled === true;
  if (typeof r.node === 'string' && /^[AB]$/i.test(r.node.trim())) out.node = r.node.trim().toUpperCase();
  out.peer = peerUrl(r.peer) || '';
  if (typeof r.key === 'string' && KEY_RE.test(r.key)) out.key = r.key;
  for (const [k, [lo, hi]] of Object.entries(PAIR_LIMITS)) {
    const v = Number(r[k]);
    if (Number.isFinite(v) && v >= lo && v <= hi) out[k] = Math.round(v);
  }
  return out;
}

// SETUP > PAIR > SAVE: what is wrong with a config before it is used, as short upper-case lines.
export function pairProblems(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const p = [];
  if (r.node != null && !/^[AB]$/i.test(String(r.node).trim())) p.push('NODE: A OR B');
  if (r.peer != null && String(r.peer).trim() && !peerUrl(r.peer)) p.push('PEER: HOST OR HOST:PORT');
  if (r.key != null && r.key !== '' && !KEY_RE.test(String(r.key))) p.push('KEY: 16-128 CHARACTERS, A-Z 0-9 _ -');
  for (const [k, [lo, hi]] of Object.entries(PAIR_LIMITS)) {
    if (r[k] == null || r[k] === '') continue;
    const v = Number(r[k]);
    if (!Number.isFinite(v) || v < lo || v > hi) p.push(`${k.toUpperCase()}: ${lo}-${hi}`);
  }
  const c = { ...pairConfig(r) };
  if (r.enabled === true) {
    if (!c.peer) p.push('PEER ADDRESS NEEDED');
    if (!c.key) p.push('PAIR KEY NEEDED');
  }
  if (c.pollMs * 3 > c.failoverMs) p.push('POLL MUST BE UNDER A THIRD OF FAILOVER');
  return p;
}

// Merge an edit into the current config. { ok, cfg } or { ok: false, message, problems }.
export function pairEdit(cur, set) {
  if (!set || typeof set !== 'object' || Array.isArray(set)) return { ok: false, message: 'NOTHING TO SAVE' };
  const merged = { ...pairConfig(cur), ...set };
  const problems = pairProblems(merged);
  if (problems.length) return { ok: false, message: problems[0], problems };
  return { ok: true, cfg: pairConfig(merged) };
}

// Same key, compared in constant time.
export function keyMatches(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
  const x = crypto.createHash('sha256').update(a).digest(), y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

// PeerNode's sentences, as the panel shows them.
export function linkError(e) {
  const s = String(e ?? '');
  if (!s) return null;
  if (/answered 403/.test(s)) return 'PAIR KEY REFUSED';
  if (/answered 404/.test(s)) return 'NOT A QLX LOOK SERVER';
  if (/answered \d+/.test(s)) return s.toUpperCase();
  if (/Both copies are set as node/.test(s)) return 'BOTH COPIES ARE NODE ' + (s.match(/node (\w)/)?.[1] || '?');
  if (/peer address is this copy/i.test(s)) return 'PEER IS THIS COPY';
  if (/station/.test(s)) return 'PEER IS IN ANOTHER PAIR';
  if (/abort|timeout|timed out/i.test(s)) return 'NO ANSWER';
  if (/ECONNREFUSED|fetch failed|ENOTFOUND|EHOSTUNREACH|ENETUNREACH/i.test(s)) return 'NO ANSWER';
  return s.toUpperCase().slice(0, 80);
}

// Ask a peer who it is (TEST). Never throws.
// self: this copy's instance id; a peer that answers with it is this copy (its own address), not a peer.
export async function helloPeer(url, key, { from = null, self = null, fetchImpl = fetch, timeoutMs = 1500 } = {}) {
  const t0 = Date.now();
  try {
    const r = await fetchImpl(`${url}/api/peer/hello`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-qlx-pair': key || '' }, body: JSON.stringify({ from }), signal: AbortSignal.timeout(timeoutMs) });
    const rttMs = Date.now() - t0;
    let body = null;
    try { body = await r.json(); } catch {}
    if (r.status === 404 || !body) return { ok: false, rttMs, message: 'NOT A QLX LOOK SERVER' };
    if (self && body.instance === self) return { ok: false, reachable: true, self: true, rttMs, message: 'PEER IS THIS COPY' };
    if (r.status === 403) return { ok: false, reachable: true, rttMs, ...(body.version ? { version: body.version } : {}), message: body.paired === false ? 'PEER NOT PAIRED YET' : 'PAIR KEY MISMATCH' };
    if (!r.ok || body.ok === false) return { ok: false, rttMs, message: (body.message || `HTTP ${r.status}`).toUpperCase() };
    return { ok: true, rttMs, ...body };
  } catch (e) {
    return { ok: false, rttMs: null, message: linkError(e.message || e) };
  }
}

// One copy's side of the pair. deps:
//   engine        the LookEngine
//   rawExec       engine.exec as it was before the server wrapped it (runs here, no forwarding)
//   rawReplaceDoc engine.replaceDoc likewise
//   tag           { get(), adopt(t) }: the show's identity, so the leader sends its show only when it changed
//   beforeCopy(doc) keep this copy's show in history before the leader's replaces it
//   onRole(role, prev, reason)
//   startAs       'leader' when pairing a copy that is already running (keeps its output on)
//   kill          { get(), adopt(k) }: OUTPUTS kill, copied from the leader
export class LookPair {
  constructor(cfg, deps) {
    this.cfg = pairConfig({ ...cfg, enabled: true });
    this.deps = deps;
    this.copyError = null;
    const { engine } = deps;
    const fetchImpl = deps.fetchImpl || fetch;
    const post = async (p, body, timeoutMs) => {
      const r = await fetchImpl(`${this.cfg.peer}${p}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-qlx-pair': this.cfg.key }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok && r.status !== 409) throw new Error(`peer answered ${r.status}`);
      return r.json();
    };
    this.post = post;
    const adapter = {
      station: { id: 'qlx' },
      outputRole: null, passive: false,
      log: (type, data = {}) => engine._log({ at: engine.now(), input: 'PAIR', by: 'pair', cmd: null, ok: type !== 'error' && type !== 'dropped',
        message: `${String(type).toUpperCase()}${data.reason ? `: ${data.reason}` : data.input ? `: ${data.input}` : data.message ? `: ${data.message}` : ''}`.toUpperCase().slice(0, 160) }),
      get looksTag() { return deps.tag.get(); },
      exportState: ({ withLooks = false } = {}) => ({ runtime: engine.state(), tag: deps.tag.get(), ...(deps.kill ? { kill: deps.kill.get() ?? null } : {}), ...(withLooks ? { looks: engine.doc } : {}) }),
      importState: snap => {
        if (snap && 'kill' in snap && deps.kill) { try { deps.kill.adopt(snap.kill); } catch {} }
        if (snap?.looks && snap.tag !== deps.tag.get()) {
          try { deps.beforeCopy?.(engine.doc); } catch {}
          const r = deps.rawReplaceDoc(snap.looks, 'PAIR COPY');
          if (r.ok) { deps.tag.adopt(snap.tag); this.copyError = null; }
          else if (this.copyError !== r.message) { this.copyError = r.message; adapter.log('error', { message: `SHOW COPY ${r.message}` }); }
        }
        if (snap?.runtime) engine.loadState(snap.runtime, { force: true });
      },
      persist: () => {},   // replaceDoc already saved the show file
    };
    this.node = new PeerNode({
      node: this.cfg.node, engine: adapter, station: 'qlx', startAs: deps.startAs, instance: deps.instance, onSelf: deps.onSelf,
      exec: env => deps.rawExec(env.cmd, { input: env.input ?? null, by: env.by ?? null, setup: !!env.setup }),
      keyOf: env => env.key || `${env.cmd?.op}|${JSON.stringify(env.cmd)}`,
      settings: { pollMs: this.cfg.pollMs, failoverMs: this.cfg.failoverMs },
      onRole: (role, prev, reason) => deps.onRole?.(role, prev, reason),
      transport: {
        sync: body => post('/api/peer/sync', body, Math.max(300, this.cfg.failoverMs / 2)),
        apply: body => post('/api/peer/apply', body, 1500),
        promote: body => post('/api/peer/promote', body, 5000),
      },
    });
    this.timers = [setInterval(() => { this.node.poll(); }, this.cfg.pollMs), setInterval(() => this.node.evaluate(), 100)];
  }

  get role() { return this.node.role; }
  get leading() { return this.node.role === 'leader'; }
  get leaderLetter() { return this.leading ? this.cfg.node : this.node.peer.role === 'leader' ? this.node.peer.node : null; }

  // A command from this copy's panel, CLI, deck, kiosk or inputs. Leader: runs here. Otherwise: sent to the
  // leader (or, for a broadcast input both copies get, held until the leader is seen to run it). Synchronous.
  // With no leader answering (still syncing, or the peer is down too) a command from here is refused, never
  // reported as sent: it would wait for a leader that may never come (AC, Dec 13: CLEAR "SENT TO LEADER", not run).
  submit(cmd, o = {}, key = null) {
    const env = { cmd, input: o.input ?? null, by: o.by ?? null, setup: !!o.setup, ...(key ? { broadcast: true, key } : {}) };
    if (this.leading) return this.node.runLocal(env);
    if (!key && !this.leaderLetter) {
      const message = 'NO LEADER · NOT RUN';
      this.deps.engine._log({ at: this.deps.engine.now(), input: o.input ?? `${cmd?.op ?? '?'}`, by: o.by ?? cmd?.by ?? 'api', cmd, ok: false, message });
      return { ok: false, message };
    }
    this.node.submit(env).catch(() => {});
    const to = this.leaderLetter || 'LEADER';
    const message = key ? `HELD FOR ${to}` : `SENT TO ${to}`;
    this.deps.engine._log({ at: this.deps.engine.now(), input: o.input ?? `${cmd?.op ?? '?'}`, by: o.by ?? cmd?.by ?? 'api', cmd, ok: true, message });
    return { ok: true, forwarded: true, message };
  }

  // HAND OVER. On the leader: give the lead to the peer now. On the follower: ask the leader to.
  async handover(by = 'panel') {
    if (this.leading) {
      const r = await this.node.handover(by);
      return r.ok ? { ok: true, message: `${r.leader} LEADS` } : { ok: false, message: linkError(r.message) || 'HANDOVER REFUSED' };
    }
    if (!this.node.peer.ok || this.node.peer.role !== 'leader') return { ok: false, message: 'NO LEADER ANSWERING' };
    try {
      const r = await this.post('/api/peer/handover', { by }, 6000);
      return r?.ok ? { ok: true, message: `${r.leader || this.cfg.node} LEADS` } : { ok: false, message: linkError(r?.message) || 'HANDOVER REFUSED' };
    } catch (e) { return { ok: false, message: linkError(e.message) }; }
  }

  // KILL or RELEASE pressed here while following: the leader sets it (and this copy copies it back on the next poll).
  // { ok, forwarded } or { ok: false } when no leader answers (the caller then applies it here only).
  async sendKill(kill) {
    if (this.leading || !this.node.peer.ok || this.node.peer.role !== 'leader') return { ok: false, message: 'NO LEADER ANSWERING' };
    try {
      const r = await this.post('/api/peer/kill', { kill }, 2000);
      return r?.ok ? { ok: true, forwarded: true, message: r.message } : { ok: false, message: linkError(r?.message) || 'REFUSED' };
    } catch (e) { return { ok: false, message: linkError(e.message) }; }
  }

  status() {
    const s = this.node.status();
    return {
      paired: true, node: this.cfg.node, role: s.role, term: s.term, takeovers: s.takeovers, pending: s.pending,
      peerUrl: this.cfg.peer, failoverMs: this.cfg.failoverMs, pollMs: this.cfg.pollMs, priorityOffset: this.cfg.priorityOffset,
      leader: this.leaderLetter, copyError: this.copyError,
      peer: s.peer && { node: s.peer.node, role: s.peer.role, ok: s.peer.ok, lastOkMsAgo: s.peer.lastOkMsAgo, rttMs: s.peer.rttMs, error: linkError(s.peer.error) },
    };
  }

  close() { for (const t of this.timers) clearInterval(t); this.timers = []; }
}

// The pair as one line (top bar, Companion PAIR key, status page): 'A LEAD · B OK', 'B FOLLOW · A DOWN', 'NO PAIR'.
export function pairText(st) {
  if (!st?.paired) return 'NO PAIR';
  const role = { leader: 'LEAD', follower: 'FOLLOW', syncing: 'SYNC' }[st.role] || '—';
  const other = st.peer?.node || (st.node === 'A' ? 'B' : 'A');
  return `${st.node} ${role} · ${other} ${st.peer?.ok ? 'OK' : 'DOWN'}`;
}

// The pair's entries in /api/companion. pair_lead says this copy runs commands itself (leading, or not paired);
// pair_n counts this copy's answers, so Companion can tell a fresh answer from a stale one.
export function companionPairVars(st, n = 0, armed = false) {
  const paired = !!st?.paired;
  return {
    pair_n: n,
    pair_on: paired ? 1 : 0,
    pair_node: st?.node || '',
    pair_role: paired ? st.role || '' : 'single',
    pair_lead: !paired || st.role === 'leader' ? 1 : 0,
    pair_leader: paired ? st.leader || '' : st?.node || '',
    pair_peer_ok: paired && st.peer?.ok ? 1 : 0,
    pair_term: paired ? st.term ?? 0 : 0,
    pair_armed: armed ? 1 : 0,
    pair_text: pairText(st),
  };
}

// HAND OVER from a deck key: the first press arms it, a second within armMs hands over.
export const HANDOVER_ARM_MS = 3000;
