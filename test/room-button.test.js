// Room builder button (AC, Dec 13): ROOM EDITOR beside SACN / STATUS / PANEL in the viewer, ROOM in EDIT > STAGE.
// Shown only when the room builder is installed (viewer add-on; never -core). Each hot link opens one named window:
// first click opens it, later clicks bring it forward with no reload and no second copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const html = fs.readFileSync('public/viewer/index.html', 'utf8');
const viewer = fs.readFileSync('public/viewer/viewer.js', 'utf8');
const stage = fs.readFileSync('public/look/stage.js', 'utf8');

// openWin as written in the page, run against a fake window.open.
function loadOpenWin(src) {
  const body = src.match(/function openWin\(href, name\) \{[\s\S]*?\n\s*w\.focus\(\);\n\s*\}/)[0];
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

for (const [name, src] of [['viewer', viewer], ['STAGE', stage]]) {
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

test('STAGE: ROOM in EDIT only, only when /api/viewer says the room builder is installed', () => {
  assert.match(stage, /const ed = !!\(r\?\.ok && r\.room && !r\.glbOnly\);/);
  assert.match(stage, /Q\.mode === 'edit' && roomEd \? h\('a', \{ class: 'btn plantool', id: 'roomed', href: '\/viewer\/room\/editor\/', target: 'qlx-room'/);
  assert.match(stage, /openWin\('\/viewer\/room\/editor\/', 'qlx-room'\)/);
  assert.match(stage, /\$\{viewerPack\?\.name \?\? ''\}\|\$\{roomEd\}`/, 'bar rebuilds when the room builder appears');
});
