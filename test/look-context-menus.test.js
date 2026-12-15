// Right-click / long-press menus (AC, Dec 13): one shared module, a shortcut only. Every item must also be a
// visible button or a command, and the kiosk page keeps the browser menu off.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const read = f => fs.readFileSync(f, 'utf8');

// Load public/look/context-menu.js against a small stand-in for the page.
function load({ off = false } = {}) {
  const opened = [];
  const listeners = {};
  const document = {
    body: { dataset: off ? { contextMenu: 'off' } : {} },
    addEventListener: (t, fn) => { (listeners[t] ||= []).push(fn); },
    querySelectorAll: () => [],
  };
  const Q = {
    menu: (anchor, items) => opened.push({ rect: anchor.getBoundingClientRect(), items }),
    more: (label, items) => ({ label, items, tag: 'button.more' }),
  };
  const ctx = { window: { QLX: Q }, document, setTimeout, clearTimeout };
  vm.runInNewContext(read('public/look/context-menu.js'), ctx);
  return { Q, opened, listeners };
}
const el = (closest = () => null) => ({ getBoundingClientRect: () => ({ left: 1, top: 2, right: 3, bottom: 4 }), closest });
const event = (target = el()) => {
  const e = { currentTarget: target, target, prevented: false, stopped: false };
  e.preventDefault = () => { e.prevented = true; };
  e.stopPropagation = () => { e.stopped = true; };
  return e;
};

test('context menu: right-click opens the list and replaces the browser menu', () => {
  const { Q, opened } = load();
  const run = () => {};
  const h = Q.contextMenu(() => [{ label: 'EDIT', run }, null, { label: 'DELETE…', run, danger: true }]);
  const e = event();
  h.oncontextmenu(e);
  assert.equal(opened.length, 1);
  assert.deepEqual(opened[0].items.map(i => i.label), ['EDIT', 'DELETE…']);
  assert.equal(opened[0].rect.top, 2, 'placed from the element read before the list was built');
  assert.ok(e.prevented && e.stopped);
});

test('context menu: an empty list, a text field or the off switch leave the browser menu alone', () => {
  const a = load();
  const e1 = event();
  a.Q.contextMenu(() => []).oncontextmenu(e1);
  assert.equal(a.opened.length, 0);
  assert.equal(e1.prevented, false);
  const e2 = event(el(sel => (sel.includes('input') ? {} : null)));
  a.Q.contextMenu(() => [{ label: 'X', run() {} }]).oncontextmenu(e2);
  assert.equal(a.opened.length, 0);
  assert.equal(e2.prevented, false);
  const b = load({ off: true });
  const e3 = event();
  b.Q.contextMenu(() => [{ label: 'X', run() {} }]).oncontextmenu(e3);
  assert.equal(b.opened.length, 0);
  assert.equal(e3.prevented, false);
});

test('context menu: a mouse press never starts a long press; ⋯ buttons keep their items for row menus', () => {
  const { Q, listeners } = load();
  const h = Q.contextMenu(() => [{ label: 'X', run() {} }]);
  const e = { ...event(), pointerType: 'mouse', isPrimary: true, clientX: 0, clientY: 0 };
  h.onpointerdown(e);
  assert.equal(e.qlxMenu, true, 'the element claims the press so its row does not also open');
  const items = [{ label: 'RENAME…', run() {} }];
  assert.equal(Q.more('X', items).qlxMenu, items);
  assert.ok(listeners.contextmenu?.length, 'rows with a ⋯ button get the same menu');
  assert.equal(typeof Q.contextMenu.LONG_PRESS_MS, 'number');
});

test('menus are wired on each page; every item is also a visible button or a command', () => {
  const run = read('public/look/run.js'), edit = read('public/look/edit.js');
  // PLAYBACK: looks, overlays, FX, bus recipes.
  assert.match(run, /Q\.contextMenu\(\(\) => lookMenu\(id\)\)/);
  assert.match(run, /libMenu\('overlay'/);
  assert.match(run, /libMenu\('fx'/);
  // EDIT: library rows (looks, presets, overlays, FX), groups, palettes, programmer channels.
  assert.match(edit, /Q\.contextMenu\(\(\) => menu\(id, o\)\)/);
  assert.match(edit, /Q\.contextMenu\(\(\) => groupMenu\(id, G\)\)/);
  assert.match(edit, /Q\.more\(G\.name, \(\) => groupMenu\(id, G\)\)/, 'group menu = its ⋯ button');
  assert.match(edit, /palMenu\(id, P\)/);
  assert.match(edit, /menu: chMenu/);
  assert.match(read('public/look/channel-grid.js'), /menu \? Q\.contextMenu/);
  // Other pages.
  assert.match(read('public/look/talent.js'), /Q\.contextMenu/);
  assert.match(read('public/look/recipes.js'), /Q\.contextMenu/);
  assert.match(read('public/look/setup.js'), /Q\.contextMenu/);
  assert.match(read('public/look/deck.js'), /onMenu/);
  assert.match(read('public/look/outputs.js'), /Q\.contextMenu\(menu\)/);
  // LOCATIONS: one list draws the buttons and the menu.
  assert.match(read('public/look/locations.js'), /acts\.map\(a => h\('button'/);
  // Kiosk stays without it.
  assert.doesNotMatch(read('public/look/kiosk.html'), /context-menu\.js/);
});

test('programmer channel menu words parse on the command line', async () => {
  const { parse } = await import('../src/look/cli/parse.js');
  const { loadShow } = await import('../src/look/show.js');
  const { show } = loadShow(JSON.parse(read('test/fixtures/sample-show.qlx.json')));
  const ctx = { space: 'interview', mode: 'edit', selection: [], open: null };
  for (const line of ['CH 1', 'CH 1 AT FULL', 'CH 1 AT 50', 'CH 1 AT OUT']) {
    const r = parse(line, ctx, show);
    assert.equal(r.ok, true, `${line}: ${r.message}`);
  }
});
