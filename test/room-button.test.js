// Room builder button (AC, Dec 13-14): ROOM EDITOR beside SACN / STATUS / PANEL in the viewer, ROOM in EDIT > STAGE,
// ROOM EDITOR in SETUP > SHOW (actions row, and the IMPORT dialog next to NEW SHOW FROM EOS).
// Shown only when the room builder is installed (viewer add-on; never -core). Each hot link opens one named window:
// first click opens it, later clicks bring it forward with no reload and no second copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync('public/viewer/index.html', 'utf8');
const viewer = fs.readFileSync('public/viewer/viewer.js', 'utf8');
const stage = fs.readFileSync('public/look/stage.js', 'utf8');
const app = fs.readFileSync('public/look/app.js', 'utf8');
const setup = fs.readFileSync('public/look/setup.js', 'utf8');
const css = fs.readFileSync('public/look/look.css', 'utf8');

// openWin as written in the page, run against a fake window.open.
function loadOpenWin(src) {
  const m = src.match(/function openWin\(href, name\) \{[\s\S]*?\n\s*w\.focus\(\);\n\s*\}/)
    || src.match(/Q\.openWin = \(href, name\) => \{[\s\S]*?\n\s*w\.focus\(\);\n\s*\};/);
  const body = m[0].replace(/^Q\.openWin = \(href, name\) => \{/, 'function openWin(href, name) {').replace(/\};$/, '}');
  return (wins, loc) => new Function('window', 'location', `${body}; return openWin;`)({
    open: (url, name) => {
      assert.equal(url, '');
      if (!wins[name]) wins[name] = { location: { href: 'about:blank' }, focused: 0, focus() { this.focused++; } };
      return wins[name];
    },
  }, loc);
}

test('viewer: ROOM EDITOR sits with the hot links, all four in named windows', () => {
  const links = html.match(/<div class="row links">([\s\S]*?)<\/div>/)[1];
  assert.match(links, /<a href="\/viewer\/room\/editor\/" id="editroom" data-win="qlx-room"[^>]* hidden>ROOM EDITOR<\/a>/);
  for (const [href, win] of [['/sacn', 'qlx-sacn'], ['/status', 'qlx-status'], ['/', 'qlx-panel']])
    assert.ok(links.includes(`href="${href}" data-win="${win}"`), href);
  assert.equal((html.match(/id="editroom"/g) || []).length, 1, 'one room button in the viewer');
  assert.match(viewer, /getElementById\('editroom'\)\.hidden = !\(vw\.room && !vw\.glbOnly\)/);
  assert.match(viewer, /closest\?\.\('a\[data-win\]'\)/);
});

for (const [name, src] of [['viewer', viewer], ['panel (Q.openWin)', app]]) {
  test(`${name}: openWin opens once, then only brings the window forward`, () => {
    const wins = {}, loc = { href: '/viewer/' };
    const openWin = loadOpenWin(src)(wins, loc);
    openWin('/viewer/room/editor/', 'qlx-room');
    assert.equal(wins['qlx-room'].location.href, '/viewer/room/editor/');
    wins['qlx-room'].location.href = '/viewer/room/editor/#edited';   // the user is part way through a plan
    openWin('/viewer/room/editor/', 'qlx-room');
    assert.equal(wins['qlx-room'].location.href, '/viewer/room/editor/#edited', 'no reload');
    assert.equal(wins['qlx-room'].focused, 2);
    assert.equal(Object.keys(wins).length, 1, 'no second window');
  });
}

test('panel: Q.roomLink opens the qlx-room window, shown only when /api/viewer has the room builder', () => {
  assert.match(app, /Q\.roomLink = \(label, attrs = \{\}\) => h\('a', \{ href: '\/viewer\/room\/editor\/', target: 'qlx-room'/);
  assert.match(app, /Q\.openWin\('\/viewer\/room\/editor\/', 'qlx-room'\)/);
  assert.match(app, /Q\.roomEditorOn = r => !!\(r\?\.ok && r\.room && !r\.glbOnly\);/);
  const on = new Function('Q', `${app.match(/Q\.roomEditorOn = [^\n]+/)[0]}; return Q.roomEditorOn;`)({});
  assert.equal(on({ ok: true, room: true, glbOnly: false }), true);
  assert.equal(on({ ok: false, message: 'VIEWER OFF' }), false, '-core: no button');
  assert.equal(on({ ok: true, room: false }), false, 'viewer without the room builder');
  assert.equal(on({ ok: true, room: true, glbOnly: true }), false, 'model-only pack');
  assert.equal(on(null), false);
});

test('STAGE: ROOM in EDIT only, only when /api/viewer says the room builder is installed', () => {
  assert.doesNotMatch(stage, /function openWin/, 'one copy, in app.js');
  assert.match(stage, /const ed = Q\.roomEditorOn\(r\);/);
  assert.match(stage, /Q\.mode === 'edit' && roomEd \? Q\.roomLink\('ROOM', \{ class: 'btn plantool', id: 'roomed' \}\)/);
  assert.match(stage, /\$\{viewerPack\?\.name \?\? ''\}\|\$\{roomEd\}`/, 'bar rebuilds when the room builder appears');
});

test('SETUP > SHOW: ROOM EDITOR in the actions row and next to NEW SHOW FROM EOS, only with the room builder', () => {
  assert.match(setup, /const roomOn = Q\.roomEditorOn\(await Q\.call\('GET', '\/api\/viewer'\)\.catch\(\(\) => null\)\);/);
  assert.match(setup, /'SHOW WIZARD…'\),\n\s*roomOn \? Q\.roomLink\('ROOM EDITOR', \{ class: 'btn act', id: 'roomed-show' \}\) : null,/);
  assert.match(setup, /'NEW SHOW FROM EOS…'\),\n\s*roomOn \? Q\.roomLink\('ROOM EDITOR', \{ class: 'btn act', id: 'roomed-imp' \}\) : null,/);
  assert.match(css, /dialog\.show-io a\.btn\{/, 'styled like the buttons beside it in the IMPORT dialog');
});
