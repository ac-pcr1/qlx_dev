// STORAGE (SETTINGS > SYSTEM > STORAGE): LOCAL FOLDER (where SAVE AS > THIS COMPUTER starts, machine config, never a
// company path in the repo) and AUTOSAVE ALSO TO (every change also written to one location as "<show> (autosave)").
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startLookServer } from '../src/look/server.js';
import { Locations, localFolderOk, locationsConfig } from '../src/look/locations.js';

const quiet = { log: () => {}, warn: () => {} };
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `qlx-store-${name}-`));
const wait = ms => new Promise(r => setTimeout(r, ms));
const until = async (fn, ms = 4000) => { const t0 = Date.now(); while (!await fn()) { if (Date.now() - t0 > ms) return false; await wait(25); } return true; };

test('LOCAL FOLDER: full paths only; from locations.json or QLX_LOCAL_FOLDER; none by default', () => {
  for (const ok of ['C:\\TWDC\\QLX', 'D:/Shows', '\\\\server\\share\\qlx', '/srv/qlx']) assert.equal(localFolderOk(ok), true, ok);
  for (const bad of ['', 'QLX', 'C:', 'C:\\a\\..\\b', 'C:\\a|b']) assert.equal(localFolderOk(bad), false, bad);
  assert.equal(locationsConfig({ env: {} }).localFolder, null);
  assert.equal(locationsConfig({ env: { QLX_LOCAL_FOLDER: '/srv/qlx' } }).localFolder, '/srv/qlx');
  assert.match(locationsConfig({ env: { QLX_LOCAL_FOLDER: 'relative' } }).problems.join(), /localFolder/);
  const src = fs.readFileSync('src/look/locations.js', 'utf8') + fs.readFileSync('public/look/app.js', 'utf8') + fs.readFileSync('public/look/locations.js', 'utf8');
  assert.doesNotMatch(src, /TWDC/, 'no company path in the repo defaults');
});

test('config ops: localFolder and autosave saved in locations.json; removing the location clears autosave', () => {
  const dir = tmp('cfg'), share = tmp('share');
  const loc = new Locations({ env: {}, dir, ...quiet, detect: null });
  loc.editConfig({ op: 'add', loc: { kind: 'folder', label: 'Share', path: share } });
  assert.throws(() => loc.editConfig({ op: 'localFolder', localFolder: 'nope' }), { code: 'BAD_FOLDER' });
  assert.equal(loc.editConfig({ op: 'localFolder', localFolder: 'C:\\Shows\\QLX' }).localFolder, 'C:\\Shows\\QLX');
  assert.throws(() => loc.editConfig({ op: 'autosave', autosave: 'nope' }), { message: 'NO SUCH LOCATION' });
  assert.equal(loc.editConfig({ op: 'autosave', autosave: 'share' }).autosave, 'share');
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'locations.json'), 'utf8'));
  assert.equal(j.localFolder, 'C:\\Shows\\QLX'); assert.equal(j.autosave, 'share');
  const v = loc.configView();
  assert.equal(v.localFolder, 'C:\\Shows\\QLX'); assert.equal(v.autosave, 'share');
  loc.editConfig({ op: 'remove', id: 'share' });
  assert.equal(loc.autosave, null);
  assert.equal(loc.editConfig({ op: 'localFolder', localFolder: '' }).localFolder, null);
  loc.stop();
});

test('server: AUTOSAVE ALSO TO writes each change to the location; status in the state; LOCAL FOLDER in the library', async () => {
  const dir = tmp('srv'), share = tmp('srvshare');
  const showFile = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('test/fixtures/sample-show.qlx.json', showFile);
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234',
    autosaveDelayMs: 50, data: dir, locations: { env: { QLX_LOCAL_FOLDER: '/srv/qlx-shows' }, detect: null } });
  const base = `http://127.0.0.1:${s.port}`;
  const call = async (method, p, body, headers = {}) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  try {
    assert.equal((await call('GET', '/api/show/library')).body.localFolder, '/srv/qlx-shows');
    assert.equal((await call('POST', '/api/locations/config', { op: 'autosave', autosave: 'x' })).status, 403);
    const key = { 'x-qlx-setup': (await call('POST', '/api/setup/unlock', { pin: '1234' })).body.key };
    assert.equal((await call('POST', '/api/locations/config', { op: 'add', loc: { kind: 'folder', label: 'NAS', path: share } }, key)).body.ok, true);
    const r = await call('POST', '/api/locations/config', { op: 'autosave', autosave: 'nas' }, key);
    assert.equal(r.body.ok, true, r.body.message); assert.equal(r.body.message, 'AUTOSAVE ALSO TO NAS');
    // An edit: written to the show file and, shortly after, to the location.
    assert.equal(s.engine.exec({ op: 'config', section: 'show', key: 'name', value: 'Auto test' }, { setup: true }).ok, true);
    const file = path.join(share, 'Auto test (autosave).qlx.json');
    assert.ok(await until(() => fs.existsSync(file) && JSON.parse(fs.readFileSync(file, 'utf8')).name === 'Auto test'), 'written to NAS');
    const st = (await call('GET', '/api/show/saved')).body.autosave.location;
    assert.equal(st.ok, true); assert.equal(st.label, 'NAS'); assert.equal(st.file, 'Auto test (autosave).qlx.json');
    // A failing location is reported, not thrown.
    fs.rmSync(share, { recursive: true, force: true });
    fs.writeFileSync(share, 'not a folder');
    s.engine.exec({ op: 'config', section: 'show', key: 'name', value: 'Auto test 2' }, { setup: true });
    assert.ok(await until(async () => (await call('GET', '/api/show/saved')).body.autosave.location?.ok === false), 'failure shown');
    // Off again.
    assert.equal((await call('POST', '/api/locations/config', { op: 'autosave', autosave: '' }, key)).body.message, 'AUTOSAVE · SHOW FILE ONLY');
  } finally { await s.close(); }
});
