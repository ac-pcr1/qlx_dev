// Google Drive with QLX's own sign-in client (AC, Dec 14: one CONNECT, no Cloud console). The client comes from the
// build or the environment, never the repo, and is never sent to a panel. Against a stand-in for Google's device flow.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Locations, builtinClients } from '../src/look/locations.js';

const quiet = { log: () => {}, warn: () => {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-builtin-'));
const read = f => fs.readFileSync(f, 'utf8');

test('builtinClients: environment first, then the clients file; incomplete or bad files are skipped', () => {
  const dir = tmp();
  assert.deepEqual(builtinClients({ env: {}, root: dir }), {});
  assert.deepEqual(builtinClients({ env: { QLX_GDRIVE_CLIENT_ID: ' id1 ', QLX_GDRIVE_CLIENT_SECRET: 's1' }, root: dir }).gdrive, { clientId: 'id1', clientSecret: 's1', from: 'env' });
  assert.deepEqual(builtinClients({ env: { QLX_GDRIVE_CLIENT_ID: 'only-id' }, root: dir }), {}, 'an id without its secret is not a client');
  fs.mkdirSync(path.join(dir, 'config'));
  fs.writeFileSync(path.join(dir, 'config', 'oauth-clients.json'), JSON.stringify({ gdrive: { clientId: 'id2', clientSecret: 's2' } }));
  assert.equal(builtinClients({ env: {}, root: dir }).gdrive.clientId, 'id2');
  assert.equal(builtinClients({ env: { QLX_GDRIVE_CLIENT_ID: 'id1', QLX_GDRIVE_CLIENT_SECRET: 's1' }, root: dir }).gdrive.clientId, 'id1', 'environment wins');
  const other = path.join(dir, 'other.json'); fs.writeFileSync(other, '{ not json');
  const warned = [];
  assert.deepEqual(builtinClients({ env: { QLX_OAUTH_CLIENTS: other }, root: dir, warn: m => warned.push(m) }), {});
  assert.equal(warned.length, 1);
  fs.writeFileSync(other, JSON.stringify({ gdrive: { clientId: 'x' } }));
  assert.deepEqual(builtinClients({ env: { QLX_OAUTH_CLIENTS: other }, root: dir, warn: m => warned.push(m) }), {});
  assert.match(warned[1], /needs clientId and clientSecret/);
});

async function fakeGoogle() {
  const seen = [];
  const s = http.createServer((req, res) => {
    const chunks = []; req.on('data', c => chunks.push(c)); req.on('end', () => {
      seen.push({ url: req.url, form: Object.fromEntries(new URLSearchParams(Buffer.concat(chunks).toString())) });
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url === '/g/device/code' ? { device_code: 'DC', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 }
        : { error: 'authorization_pending' }));
    });
  });
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${s.address().port}`, seen, close: () => s.close() };
}

test('a GOOGLE DRIVE location with no client signs in with the built-in one; its own client wins', async () => {
  const g = await fakeGoogle(), dir = tmp();
  const builtin = { gdrive: { clientId: 'APP.apps.googleusercontent.com', clientSecret: 'APPSECRET', from: 'env' } };
  const loc = new Locations({ env: {}, dir, ...quiet, detect: null, builtin, probeTtlMs: 0 });
  try {
    // ADD LOCATION with nothing but the type: accepted.
    const r = loc.editConfig({ op: 'add', loc: { kind: 'gdrive', label: 'Google Drive' } });
    assert.equal(r.id, 'google-drive');
    assert.throws(() => loc.editConfig({ op: 'add', loc: { kind: 'gdrive', clientId: 'MINE' } }), /CLIENT SECRET REQUIRED/, 'an own CLIENT ID still needs its SECRET');
    fs.writeFileSync(path.join(dir, 'locations.json'), JSON.stringify({ locations: [
      { id: 'gd', kind: 'gdrive', authUrl: `${g.url}/g`, pollMs: 60_000 },
      { id: 'own', kind: 'gdrive', clientId: 'MINE', clientSecret: 'MINESECRET', authUrl: `${g.url}/g`, pollMs: 60_000 }] }));
    loc.load();
    const items = await loc.list();
    const gd = items.find(i => i.id === 'gd'), own = items.find(i => i.id === 'own');
    assert.deepEqual([gd.reason, gd.signin, gd.auth.builtinClient], ['NOT CONNECTED', 'oauth', true]);
    assert.equal(own.auth.builtinClient, undefined);
    await loc.connect('gd');
    await loc.connect('own');
    const codes = g.seen.filter(x => x.url === '/g/device/code');
    assert.deepEqual(codes.map(x => x.form.client_id), ['APP.apps.googleusercontent.com', 'MINE']);
    assert.equal(codes[0].form.scope, 'https://www.googleapis.com/auth/drive.file');
    // The panel learns only that a built-in client exists.
    const view = loc.configView();
    assert.deepEqual(view.builtin, { gdrive: true });
    const sent = JSON.stringify({ view, items });
    assert.doesNotMatch(sent, /APPSECRET|APP\.apps/);
  } finally { loc.stop(); g.close(); }
});

test('without a built-in client GOOGLE DRIVE still asks for a client', () => {
  const loc = new Locations({ env: {}, dir: tmp(), ...quiet, detect: null });
  try {
    assert.deepEqual(loc.configView().builtin, {});
    assert.throws(() => loc.editConfig({ op: 'add', loc: { kind: 'gdrive' } }), /CLIENT ID REQUIRED/);
  } finally { loc.stop(); }
});

test('panel, build and git: CONNECT button, ADVANCED fields, client never committed', () => {
  const ui = read('public/look/locations.js');
  assert.match(ui, /quick\(\) \? 'CONNECT' : 'SAVE'/);
  assert.match(ui, /h\('summary', \{ class: 'k' \}, 'ADVANCED'\)/);
  assert.match(ui, /x\.auth\?\.builtinClient \|\| await Q\.confirm/);
  assert.match(read('.gitignore'), /^config\/oauth-clients\.json$/m);
  const build = read('tools/sea/build.mjs');
  assert.match(build, /files\['config\/oauth-clients\.json'\]/);
  assert.doesNotMatch(build, /console\.log\([^)]*clientSecret/);
});
