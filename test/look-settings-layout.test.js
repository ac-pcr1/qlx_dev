// SETTINGS layout fixes (AC, Dec 13 screenshots): no "null" or "[object HTMLLabelElement]" text from the DOM's own
// replaceChildren / append, USER rows that wrap instead of overlapping, SYSTEM > MACHINE in columns, and right-click
// menus opened at the pointer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = f => fs.readFileSync(f, 'utf8');
const pages = fs.readdirSync('public/look').filter(f => f.endsWith('.js')).map(f => `public/look/${f}`);

// The arguments of every native .replaceChildren( / .append( / .prepend( call, split at top-level commas.
function nativeCalls(src) {
  const out = [];
  const re = /\.(replaceChildren|append|prepend)\(/g;
  let m;
  while ((m = re.exec(src))) {
    let i = m.index + m[0].length, depth = 0, start = i;
    const args = [];
    for (; i < src.length; i++) {
      const c = src[i];
      if (c === '"' || c === "'") { const q = c; i++; while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; } continue; }
      if (c === '`') { i++; let d = 0; while (i < src.length) { if (src[i] === '\\') { i += 2; continue; } if (src[i] === '`' && d === 0) break; if (src[i] === '$' && src[i + 1] === '{') { d++; i += 2; continue; } if (src[i] === '}' && d > 0) { d--; i++; continue; } i++; } continue; }
      if ('([{'.includes(c)) { depth++; continue; }
      if (')]}'.includes(c)) { if (depth === 0) { args.push(src.slice(start, i)); break; } depth--; continue; }
      if (c === ',' && depth === 0) { args.push(src.slice(start, i)); start = i + 1; }
    }
    out.push({ line: src.slice(0, m.index).split('\n').length, args: args.map(a => a.trim()).filter(Boolean) });
    re.lastIndex = i;
  }
  return out;
}
// An argument's own text with nested brackets emptied: what is left decides what reaches the DOM.
const topLevel = a => { let s = '', d = 0; for (const c of a) { if ('([{'.includes(c)) { if (!d) s += c; d++; } else if (')]}'.includes(c)) { d--; if (!d) s += c; } else if (!d) s += c; } return s; };

test('no native replaceChildren / append gets null, false or an array (they would show as text)', () => {
  const bad = [];
  for (const f of pages) for (const c of nativeCalls(read(f))) for (const a of c.args) {
    if (a.startsWith('...')) continue;
    const t = topLevel(a);
    if (/^null$|:\s*null\s*$|:\s*false\s*$|\.(map|flatMap|filter|slice)\(\)\s*$|^\[/.test(t)) bad.push(`${f}:${c.line} ${a.slice(0, 70)}`);
  }
  assert.deepEqual(bad, [], 'use Q.put(el, …) for a list that can hold null or an array');
});

test('Q.put: flattens arrays and skips null / false, like h()', () => {
  const src = read('public/look/app.js');
  const line = src.split('\n').find(l => l.includes('Q.put = '));
  assert.ok(line, 'Q.put defined in app.js');
  const got = [];
  const Q = {};
  vm.runInNewContext(line, { Q });
  Q.put({ replaceChildren: (...k) => got.push(...k) }, 'A', null, [1, [2, null]], false, undefined, 0, '');
  assert.deepEqual(got, ['A', 1, 2, 0, '']);
  // The places that showed it: status line, ADD LOCATION dialog body.
  assert.match(src, /Q\.put\(info,\n\s+o\.reason/);
  assert.match(read('public/look/locations.js'), /Q\.put\(body,/);
});

test('settings rows wrap (no fixed 190px / 72px tracks); MACHINE and LABS use columns', () => {
  const css = read('public/look/look.css');
  const row = css.match(/\n\.setrow\{[^}]*\}/)[0];
  assert.match(row, /display:flex/); assert.match(row, /flex-wrap:wrap/);
  assert.doesNotMatch(css, /grid-template-columns:minmax\(0,1fr\) 190px 72px/);
  assert.match(css, /\.setgrid\.setcols\{display:block;columns:2 420px/);
  assert.match(css, /\.setgrid\.setcols>\.panel\{break-inside:avoid/);
  assert.match(css, /\.density-seg \.dnote\{[^}]*margin-top:0/, 'the deck page\'s .dnote margin does not push the SIZE label down');
  const js = read('public/look/settings.js');
  assert.match(js, /const cols = which === 'machine' \|\| which === 'labs';/);
});

// public/look/context-menu.js against a small stand-in for the page.
function loadMenus() {
  const opened = [];
  const listeners = {};
  const document = { body: { dataset: {} }, addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); }, querySelectorAll: () => [] };
  const Q = { menu: (anchor, items) => opened.push({ at: anchor.at, rect: anchor.getBoundingClientRect(), items }), more: () => ({}) };
  vm.runInNewContext(read('public/look/context-menu.js'), { window: { QLX: Q }, document, setTimeout, clearTimeout });
  return { Q, opened, listeners };
}
const row = { getBoundingClientRect: () => ({ left: 0, top: 100, right: 1400, bottom: 130 }), closest: () => null };
const ev = o => ({ currentTarget: row, target: row, preventDefault() {}, stopPropagation() {}, ...o });

test('right-click opens the menu at the pointer, not at the row\'s right end', () => {
  const { Q, opened } = loadMenus();
  const hnd = Q.contextMenu(() => [{ label: 'RENAME…', run() {} }]);
  hnd.oncontextmenu(ev({ button: 2, clientX: 310, clientY: 118 }));
  assert.deepEqual({ ...opened[0].at }, { x: 310, y: 118 });
  hnd.oncontextmenu(ev({ button: 0, clientX: 0, clientY: 0 }));
  assert.equal(opened[1].at, null, 'menu key with no point: by the element as before');
  assert.equal(Q.contextMenu.pointAt({ clientX: 5, clientY: 6 }).x, 5);
});

test('long press opens at the press point', async () => {
  const { Q, opened } = loadMenus();
  const hnd = Q.contextMenu(() => [{ label: 'X', run() {} }]);
  hnd.onpointerdown(ev({ pointerType: 'touch', isPrimary: true, clientX: 222, clientY: 333 }));
  await new Promise(r => setTimeout(r, Q.contextMenu.LONG_PRESS_MS + 50));
  assert.deepEqual({ ...opened[0].at }, { x: 222, y: 333 });
});

test('Q.menu places a menu with a point at that point, kept on screen', () => {
  const src = read('public/look/app.js');
  assert.match(src, /const at = anchor\.at;/);
  assert.match(src, /at\.x \+ w > innerWidth - 8 \? at\.x - w : at\.x/);
});

test('top bar reads MODE › SCOPE › TAB; show name left and state badge right in the status bar (AC, Dec 14)', () => {
  const src = read('public/look/app.js'), css = read('public/look/look.css');
  const top = src.slice(src.indexOf("h('div', { class: 'tb-left' }"), src.indexOf("h('nav', { id: 'nav'"));
  assert.match(top, /Q\.mode === 'setup' \? \[h\('span', \{ class: 'lvl'[^\]]*scopeSwitch\(\)\]/, 'SETTINGS: chevron, then the scope switch');
  assert.match(top, /nav\.length \? h\('span', \{ class: 'lvl'/, 'chevron into the tabs');
  assert.doesNotMatch(top, /showchip/, 'the show is not in the top bar');
  const bar = src.slice(src.indexOf("h('div', { id: 'statebar'"), src.indexOf("h('div', { id: 'page' })"));
  assert.ok(bar.indexOf("id: 'showchip'") < bar.indexOf("id: 'sbinfo'") && bar.indexOf("id: 'sbinfo'") < bar.indexOf("id: 'sbstate'"), 'show, detail, badge');
  assert.match(css, /#statebar \.sb-info\{flex:1 1 auto/, 'detail takes the middle, pushing the badge right');
});

test('clock: no leading zero, 12H default, 24H switch in USER > PREFERENCES (AC, Dec 14)', () => {
  const src = read('public/look/app.js');
  const store = {}, Q = { store: { get: k => store[k] ?? null } };
  vm.runInNewContext(src.split('\n').filter(l => /Q\.clock24 = |Q\.clockText = /.test(l)).join('\n').replace(/store\.get/g, 'Q.store.get'), { Q });
  const d = new Date(2026, 11, 14, 8, 5);
  assert.match(Q.clockText(d), /^8:05\s?AM$/i);
  store['qlx.clock'] = '24';
  assert.equal(Q.clockText(d), '8:05');
  assert.equal(Q.clockText(new Date(2026, 11, 14, 20, 5)), '20:05');
  assert.match(read('public/look/settings.js'), /function clockRow\(\)/);
});
