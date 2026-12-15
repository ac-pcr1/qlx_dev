// SETTINGS > SYSTEM > PATHS: every file QLX writes, with its full path; state, trigger log, show history and shows
// folder can move (Setup PIN); the running state is written to the new file before QLX switches to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { sameMachine, hasDesktop, checkNewPath } from '../src/look/paths.js';

const start = async (dir, extra = {}) => {
  const showFile = path.join(dir, 'show.qlx.json');
  if (!fs.existsSync(showFile)) fs.copyFileSync('test/fixtures/sample-show.qlx.json', showFile);
  const opened = [];
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, setupPin: '1234', openFolder: d => opened.push(d), ...extra });
  const base = `http://127.0.0.1:${s.port}`;
  const post = async (p, body, headers = {}) => (await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })).json();
  const get = async p => (await fetch(base + p)).json();
  return { s, post, get, showFile, opened };
};

test('PATHS lists every file QLX writes with its full path, and says which can move', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-paths-'));
  const { s, get } = await start(dir);
  try {
    const r = await get('/api/paths');
    assert.equal(r.ok, true);
    const by = Object.fromEntries(r.rows.map(x => [x.id, x]));
    for (const id of ['show', 'shows', 'history', 'state', 'statehist', 'log', 'rev', 'settings', 'access', 'pair', 'paths', 'outputs', 'locations', 'tokens']) assert.ok(by[id], id);
    assert.equal(by.show.path, path.join(dir, 'show.qlx.json'));
    assert.equal(by.state.path, path.join(dir, 'show.state.json'));
    assert.equal(by.log.path, path.join(dir, 'show.log.jsonl'));
    assert.equal(by.history.path, path.join(dir, 'show.history'));
    assert.equal(by.statehist.path, path.join(dir, 'show.state-history'));
    assert.equal(by.pair.path, path.join(dir, 'show.pair.json'));
    assert.deepEqual(r.rows.filter(x => x.movable).map(x => x.id).sort(), ['history', 'log', 'shows', 'state']);
    assert.ok(r.rows.filter(x => !x.movable).every(x => x.why), 'every fixed path says why');
    assert.ok(r.rows.every(x => path.isAbsolute(x.path)));
    assert.equal(by.history.exists, true, 'QLX start kept a copy');
  } finally { await s.close(); }
});

test('PATHS: moving the state file keeps the running state; moves need the PIN and survive a restart', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-paths-'));
  let { s, post, get } = await start(dir);
  const moveTo = path.join(dir, 'elsewhere', 'live.state.json');
  try {
    assert.equal((await post('/api/cmd', { client: 'p', mode: 'run', line: 'TAKE LOOK day' })).ok, true);
    assert.equal((await post('/api/paths', { id: 'state', path: moveTo })).setup, false, 'Setup PIN needed');
    const key = { 'x-qlx-setup': (await post('/api/setup/unlock', { pin: '1234' })).key };
    assert.equal((await post('/api/paths', { id: 'show', path: path.join(dir, 'x.qlx.json') }, key)).ok, false, 'the show file does not move here');
    assert.match((await post('/api/paths', { id: 'state', path: path.join(dir, 'x.txt') }, key)).message, /MUST END \.JSON/);
    const r = await post('/api/paths', { id: 'state', path: moveTo }, key);
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(JSON.parse(fs.readFileSync(moveTo, 'utf8')), JSON.parse(JSON.stringify(s.engine.state())), 'the running state was written to the new file');
    assert.ok(fs.existsSync(path.join(dir, 'show.paths.json')));
    assert.equal(r.rows.find(x => x.id === 'state').source, 'MOVED');
    // Same path as another QLX file: refused.
    assert.equal((await post('/api/paths', { id: 'log', path: moveTo }, key)).ok, false, 'a log must end .jsonl');
    assert.equal((await post('/api/paths', { id: 'history', path: path.join(dir, 'show.qlx.json') }, key)).ok, false);
    const h = await post('/api/paths', { id: 'history', path: path.join(dir, 'copies') }, key);
    assert.equal(h.ok, true, h.message);
    assert.equal((await get('/api/show/history')).dir, path.join(dir, 'copies'));
  } finally { await s.close(); }
  // Restart: the moves are read from <show>.paths.json, and the state comes back from the moved file.
  ({ s, get } = await start(dir));
  try {
    const rows = (await get('/api/paths')).rows;
    assert.equal(rows.find(x => x.id === 'state').path, moveTo);
    assert.equal(rows.find(x => x.id === 'history').path, path.join(dir, 'copies'));
    assert.equal(s.engine.status().interview.look, 'day', 'state resumed from the moved file');
  } finally { await s.close(); }
});

test('PATHS: a start option wins and can\'t be moved from the panel; OPEN FOLDER only on the same machine', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-paths-'));
  const { s, post, get, opened } = await start(dir, { state: path.join(dir, 'cli.state.json') });
  try {
    const st = (await get('/api/paths')).rows.find(x => x.id === 'state');
    assert.equal(st.movable, false);
    assert.match(st.why, /--state/);
    const r = await get('/api/paths');
    if (r.openFolder) {
      assert.equal((await post('/api/paths/open', { id: 'history' })).ok, true);
      assert.deepEqual(opened, [path.join(dir, 'show.history')]);
    } else assert.equal((await post('/api/paths/open', { id: 'history' })).ok, false);
  } finally { await s.close(); }
  const req = (ip, headers = {}) => ({ socket: { remoteAddress: ip }, headers });
  assert.equal(sameMachine(req('127.0.0.1'), { docker: false, env: {} }), true);
  assert.equal(sameMachine(req('::1'), { docker: false, env: {} }), true);
  assert.equal(sameMachine(req('10.0.0.5'), { docker: false, env: {} }), false, 'another machine');
  assert.equal(sameMachine(req('127.0.0.1', { 'x-forwarded-for': '10.1.1.1' }), { docker: false, env: {} }), false, 'through a proxy');
  assert.equal(sameMachine(req('127.0.0.1'), { docker: true, env: {} }), false, 'Docker / hosted');
  assert.equal(hasDesktop({ platform: 'linux', env: {} }), false);
  assert.equal(hasDesktop({ platform: 'win32', env: {} }), true);
  assert.equal(checkNewPath('show', 'x', { base: '/tmp' }).ok, false);
});

test('SAVE AS > THIS COMPUTER > FOLDER: a copy in a typed folder, only for a browser on the QLX machine', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-saveto-'));
  let local = true;
  const { s, post, get, showFile } = await start(dir, { sameMachine: () => local });
  try {
    const lib = await get('/api/show/library');
    assert.equal(lib.local, true);
    assert.ok(lib.home && lib.sep);
    const out = path.join(dir, 'my copies');
    const r = await post('/api/show/saveto', { dir: out, name: 'Morning Show' });
    assert.equal(r.ok, true, r.message);
    assert.equal(r.file, path.join(out, 'morning-show.qlx.json'));
    assert.equal(JSON.parse(fs.readFileSync(r.file, 'utf8')).name, s.engine.doc.name);
    assert.equal((await post('/api/show/saveto', { dir: out, name: 'Morning Show' })).exists, true, 'asks before replacing');
    assert.equal((await post('/api/show/saveto', { dir: out, name: 'Morning Show', overwrite: true })).ok, true);
    assert.equal((await post('/api/show/saveto', { dir: 'relative', name: 'x' })).ok, false, 'a full path');
    assert.equal((await post('/api/show/saveto', { dir, name: 'show' })).message, 'THAT IS THE LIVE SHOW FILE');
    assert.equal(fs.readFileSync(showFile, 'utf8').length > 0, true);
    local = false;
    const lib2 = await get('/api/show/library');
    assert.equal(lib2.local, false);
    assert.equal(lib2.home, undefined, 'no home folder for another machine');
    assert.equal((await post('/api/show/saveto', { dir: out, name: 'y' })).ok, false, 'not from another machine');
  } finally { await s.close(); }
});
