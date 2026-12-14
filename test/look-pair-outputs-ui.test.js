// SETUP > PAIR and SETUP > OUTPUTS panels (public/look/pair.js, outputs.js) drawn against a real look server with a
// small fake DOM: the plain PAIR status (PRIMARY, SECONDARY, FAILOVER, FORCE FAILOVER), key setup under ADVANCED,
// the PRIORITY table with the other console's warning, and KILL / RELEASE kept in their own fold.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';

// A tree of plain nodes: enough for the panels' h(), replaceChildren, contains and the toggle on <details>.
function el(tag) {
  const n = { tag, kids: [], attrs: {}, style: {}, listeners: {}, className: '', open: false, isConnected: true,
    replaceChildren(...k) { this.kids = k.flat().filter(x => x != null && x !== false); },
    append(...k) { this.kids.push(...k.flat().filter(x => x != null && x !== false)); },
    appendChild(k) { this.kids.push(k); return k; },
    addEventListener(t, f) { this.listeners[t] = f; },
    setAttribute(k, v) { this.attrs[k] = v; },
    contains(x) { return x === this || this.kids.some(k => typeof k === 'object' && k.contains?.(x)); },
    querySelector() { return null; }, querySelectorAll() { return []; } };
  return n;
}
const h = (tag, attrs = {}, ...kids) => {
  const n = el(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k.startsWith('on')) n.listeners[k.slice(2)] = v; else if (k === 'class') n.className = v; else if (k === 'style' && typeof v === 'object') Object.assign(n.style, v); else n.attrs[k] = v;
    if (k === 'open') n.open = !!v;
  }
  n.replaceChildren(...kids.map(k => (typeof k === 'string' || typeof k === 'number' ? String(k) : k)));
  return n;
};
const text = n => (n == null ? '' : typeof n === 'string' ? n : n.kids.map(text).join(' '));
const buttons = (n, out = []) => { if (n && typeof n === 'object') { if (n.tag === 'button') out.push(n); n.kids.forEach(k => buttons(k, out)); } return out; };

function loadPanel(file, Q) {
  const src = fs.readFileSync(file, 'utf8');
  new Function('window', 'document', 'setInterval', 'clearInterval', 'navigator', src)({ QLX: Q }, { createElement: el }, () => 0, () => {}, {});
}

async function server() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-ui-'));
  const show = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false });
  const base = `http://127.0.0.1:${s.port}`;
  const raw = async (method, p, body, headers = {}) => (await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined })).json();
  const key = (await raw('POST', '/api/setup/unlock', { pin: '2468' })).key;
  const Q = { h, pages: {}, addPage(id, d) { this.pages[id] = d; }, state: null, setupOk: true, toast: () => {}, feedback: () => {},
    contextMenu: () => ({}),  // context-menu.js (PR 75) is not loaded in this fake DOM
    call: (m, p, b) => raw(m, p, b, { 'x-qlx-setup': key }), confirm: async () => true, prompt: async () => null, render: () => {}, loadDoc: async () => raw('GET', '/api/show'),
    send: async c => raw('POST', '/api/command', { cmds: [c] }, { 'x-qlx-setup': key }) };
  return { s, Q, raw };
}

test('SETUP > PAIR unpaired: plain status on top, key setup open under ADVANCED', async () => {
  const { s, Q } = await server();
  try {
    loadPanel('public/look/pair.js', Q);
    const root = el('div');
    await Q.pages.pair.mount(root);
    const t = text(root);
    for (const w of ['PRIMARY', 'SECONDARY', 'FAILOVER', 'ADVANCED · PAIR SETUP', 'PAIR KEY']) assert.ok(t.includes(w), w);
    const adv = (function find(n) { if (n?.tag === 'details') return n; for (const k of n?.kids || []) { const f = typeof k === 'object' && find(k); if (f) return f; } return null; })(root);
    assert.equal(adv.open, true, 'open while not paired');
    assert.ok(!buttons(root).some(b => text(b).startsWith('FORCE FAILOVER')), 'no FORCE FAILOVER without a pair');
    // Paired (state tick): primary, secondary and FORCE FAILOVER to the other copy.
    Q.state = { pair: { paired: true, node: 'A', role: 'leader', leader: 'A', peer: { node: 'B', role: 'follower', ok: true, rtt: 3 } },
      output: { state: 'live', label: 'LIVE', paired: true, primary: { node: 'A', self: true, url: '10.0.0.5:8080', ok: true }, secondary: { node: 'B', self: false, url: '10.0.0.6:8080', ok: true } } };
    Q.pages.pair.render();
    const p = text(root);
    assert.match(p, /PRIMARY[\s\S]*A[\s\S]*SECONDARY[\s\S]*B/);
    assert.ok(buttons(root).some(b => text(b) === 'FORCE FAILOVER → B'), text(root));
  } finally { await s.close(); }
});

test('SETUP > PAIR: SAVE says what is missing and updates as fields are typed; TEST FAILOVER says when', async () => {
  const { s, Q } = await server();
  try {
    loadPanel('public/look/pair.js', Q);
    const root = el('div');
    await Q.pages.pair.mount(root);
    const find = (n, f) => { if (n && typeof n === 'object') { if (f(n)) return n; for (const k of n.kids) { const r = find(k, f); if (r) return r; } } return null; };
    const btn = label => buttons(root).find(b => text(b) === label);
    assert.match(text(root), /NEEDS PEER ADDRESS .* · PAIR KEY/);
    assert.match(text(root), /ADVANCED · PAIR SETUP · KEY NOT SET/);
    assert.equal(btn('SAVE · START PAIR').disabled, true);
    const tf = btn('TEST FAILOVER');
    assert.ok(tf && tf.attrs.disabled, 'TEST FAILOVER shown, greyed, while unpaired');
    assert.match(text(root), /NOT AVAILABLE · NOT PAIRED/);
    // Paste a key (no redraw): the summary and the note follow at once.
    const key = find(root, n => n.tag === 'input' && n.attrs.placeholder === 'PASTE FROM THE OTHER COPY');
    key.value = 'k'.repeat(24); key.oninput();
    assert.match(text(root), /KEY NOT SAVED/);
    assert.match(text(root), /NEEDS PEER ADDRESS/);
    assert.doesNotMatch(text(root), /· PAIR KEY/);
    assert.equal(btn('SAVE · START PAIR').disabled, true);
    const peer = find(root, n => n.tag === 'input' && n.attrs.placeholder === 'HOST[:PORT]');
    peer.value = '192.0.2.10'; peer.oninput();
    assert.doesNotMatch(text(root), /NEEDS/);
    assert.equal(btn('SAVE · START PAIR').disabled, false);
    assert.equal(btn('TEST LINK').disabled, false);
    key.value = 'short'; key.oninput();
    assert.match(text(root), /NEEDS PAIR KEY: 16-128 CHARACTERS/);
    assert.equal(btn('SAVE · START PAIR').disabled, true);
  } finally { await s.close(); }
});

test('SETUP > OUTPUTS: priority table, other console warning, KILL fold, kill and release', async () => {
  const { s, Q, raw } = await server();
  try {
    loadPanel('public/look/outputs.js', Q);
    const root = el('div');
    await Q.pages.outputs.mount(root);
    let t = text(root);
    for (const w of ['sACN PRIORITY', 'OTHER CONSOLE', 'NONE', 'KILL OUTPUT', 'STOP SENDING · RECEIVERS HOLD', 'STREAM TERMINATED · DROP NOW', 'PRIORITY']) assert.ok(t.includes(w), w);
    const pri = (await raw('GET', '/api/outputs')).plan.rows[0].show;
    // The other console at the show's priority: HTP merge warning in the table.
    await Q.call('POST', '/api/outputs', { set: { other: { name: 'EOS', priority: pri } } });
    Q.pages.outputs.leave(); await Q.pages.outputs.mount(root);
    t = text(root);
    assert.ok(t.includes(`EOS ${pri}`)); assert.match(t, /HTP MERGE WITH EOS/);
    // KILL through its button (confirm answered yes), then RELEASE.
    await buttons(root).find(b => text(b) === 'KILL OUTPUT').listeners.click();
    assert.equal((await raw('GET', '/api/outputs')).kill.how, 'stop');
    t = text(root);
    assert.match(t, /KILLED · STOPPED/);
    await buttons(root).find(b => text(b) === 'RELEASE').listeners.click();
    assert.equal((await raw('GET', '/api/outputs')).kill, null);
    Q.pages.outputs.leave();
  } finally { await s.close(); }
});

test('full-time banner: state, primary / secondary or Eos as backup, priority, universes, warnings', () => {
  const src = fs.readFileSync('public/look/app.js', 'utf8');
  const body = src.slice(src.indexOf('  function renderStateBar() {'), src.indexOf('  Q.renderStateBar = renderStateBar;'));
  // The bar (AC, Dec 14): show chip left (built once), output detail (#sbinfo), the state badge right (#sbstate).
  const bar = el('div'); bar.dataset = {};
  const info = el('div'), badge = el('button');
  // As the browser's replaceChildren: null shows as "null", an array as "[object …]" (AC, Dec 13: "null PRIMARY …").
  const fill = info.replaceChildren;
  info.replaceChildren = function (...k) { assert.ok(k.every(x => x != null && x !== false && !Array.isArray(x)), 'no null or array reaches the DOM'); return fill.apply(this, k); };
  const Q = {};
  new Function('Q', src.split('\n').find(l => l.includes('Q.put = ')))(Q);
  const els = { '#statebar': bar, '#sbinfo': info, '#sbstate': badge };
  const draw = new Function('Q', 'h', '$', `${body}\nreturn renderStateBar;`)(Q, h, sel => els[sel]);
  // Reads left to right: detail, then the badge at the right-hand end.
  const row = () => [text(info), badge.textContent].filter(Boolean).join(' ');
  draw();
  assert.equal(row(), 'OUTPUT —');
  Q.state = { output: { state: 'live', label: 'LIVE', reason: '', paired: false, backup: { name: 'EOS', priority: 90 }, priority: '100', universes: '1-4', control: { text: 'QLX', kind: 'self' }, warnings: [] } };
  draw();
  assert.equal(bar.dataset.state, 'live');
  assert.equal(row(), 'PRIMARY QLX (THIS) · UNPAIRED BACKUP EOS 90 sACN 100 U 1-4 RIG QLX LIVE');
  Q.state = { output: { state: 'standby', label: 'STANDBY', reason: '−10 BELOW SHOW', paired: true, role: 'follower', primary: { node: 'A', url: '10.0.0.5:8080', ok: true },
    secondary: { node: 'B', self: true, url: '10.0.0.6:8080', ok: true }, priority: '90', universes: '1-4', control: { text: 'QLX A', kind: 'peer' }, warnings: ['U 1-4: STANDBY 90 = EOS 90 · EOS TAKES THE RIG BEFORE THE BACKUP DOES'] } };
  draw();
  assert.equal(row(), '−10 BELOW SHOW PRIMARY A 10.0.0.5:8080 SECONDARY B (THIS) 10.0.0.6:8080 sACN 90 U 1-4 RIG QLX A ⚠ U 1-4: STANDBY 90 = EOS 90 · EOS TAKES THE RIG BEFORE THE BACKUP DOES STANDBY');
  Q.state = { output: { state: 'off', label: 'OUTPUT OFF', reason: 'KILLED · STOPPED', paired: false, priority: null, universes: '1-4', warnings: [] } };
  draw();
  assert.equal(bar.dataset.state, 'off'); assert.match(row(), /^KILLED · STOPPED .* OUTPUT OFF$/);
  // Static: no animation or transition on the banner.
  const css = fs.readFileSync('public/look/look.css', 'utf8');
  const sb = css.slice(css.indexOf('#statebar'));
  assert.doesNotMatch(sb.slice(0, sb.indexOf('/* SETUP > PAIR and OUTPUTS')), /animation|transition/);
});
