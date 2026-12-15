// Google Drive with a service account (keyFile + folderId, no sign-in) and the folder QLX uses inside each desktop
// sync folder (syncFolder). Against an in-process stand-in for Google's token endpoint and Drive v3; real services are
// not called. The key is made here, never a real one.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Locations, detectSyncFolders, syncFolderParts, readServiceAccountKey, locationsConfig } from '../src/look/locations.js';
import { startLookServer } from '../src/look/server.js';

const quiet = { log: () => {}, warn: () => {} };
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `qlx-sa-${name}-`));
const SHOW = JSON.parse(fs.readFileSync('test/fixtures/sample-show.qlx.json', 'utf8'));

function makeKey(dir) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const file = path.join(dir, 'sa-key.json');
  fs.writeFileSync(file, JSON.stringify({ type: 'service_account', client_email: 'qlx@example-project.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }), private_key_id: 'k1', token_uri: 'https://oauth2.googleapis.com/token' }));
  return { file, publicKey };
}

// Token endpoint checks the JWT; Drive checks the bearer and that Shared Drive flags are sent.
async function fakeGoogle(publicKey) {
  const st = { tokens: 0, files: new Map(), calls: [] };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks), u = new URL(req.url, 'http://x');
    const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    st.calls.push(`${req.method} ${u.pathname}`);
    if (u.pathname === '/g/token') {
      const f = Object.fromEntries(new URLSearchParams(body.toString()));
      if (f.grant_type !== 'urn:ietf:params:oauth:grant-type:jwt-bearer') return json(400, { error: 'unsupported_grant_type' });
      const [h, p, sig] = f.assertion.split('.');
      if (!crypto.verify('RSA-SHA256', Buffer.from(`${h}.${p}`), publicKey, Buffer.from(sig, 'base64url'))) return json(400, { error: 'invalid_grant' });
      const claims = JSON.parse(Buffer.from(p, 'base64url'));
      assert.equal(claims.iss, 'qlx@example-project.iam.gserviceaccount.com');
      assert.equal(claims.scope, 'https://www.googleapis.com/auth/drive');
      assert.equal(claims.aud, `http://127.0.0.1:${server.address().port}/g/token`);
      assert.equal(claims.exp - claims.iat, 3600);
      st.tokens++;
      return json(200, { access_token: `SA${st.tokens}`, expires_in: 3600, token_type: 'Bearer' });
    }
    if (!/^Bearer SA\d+$/.test(req.headers.authorization || '')) return json(401, { error: { code: 401 } });
    assert.equal(u.searchParams.get('supportsAllDrives'), 'true', `${req.method} ${u.pathname}: supportsAllDrives`);
    if (u.pathname === '/gapi/drive/v3/files/SHARED1') return json(200, { id: 'SHARED1', trashed: false, mimeType: 'application/vnd.google-apps.folder' });
    if (u.pathname === '/gapi/drive/v3/files/AFILE') return json(200, { id: 'AFILE', trashed: false, mimeType: 'application/json' });
    if (u.pathname === '/gapi/drive/v3/files' && req.method === 'GET') {
      assert.equal(u.searchParams.get('includeItemsFromAllDrives'), 'true');
      assert.match(u.searchParams.get('q'), /'SHARED1' in parents/);
      return json(200, { files: [...st.files.values()].map(f => ({ id: f.id, name: f.name, size: String(f.body.length), modifiedTime: '2026-12-14T00:00:00Z' })) });
    }
    if (u.pathname === '/gapi/upload/drive/v3/files' && req.method === 'POST') {
      const b = req.headers['content-type'].match(/boundary=(.+)$/)[1], parts = body.toString().split(`--${b}`);
      const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
      assert.deepEqual(meta.parents, ['SHARED1']);
      const id = `F${st.files.size + 1}`; st.files.set(id, { id, name: meta.name, body: Buffer.from(parts[2].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '')) });
      return json(200, { id });
    }
    const m = u.pathname.match(/^\/gapi\/(upload\/)?drive\/v3\/files\/(F\d+)$/);
    if (m && req.method === 'PATCH') { st.files.get(m[2]).body = body; return json(200, { id: m[2] }); }
    if (m && u.searchParams.get('alt') === 'media') { res.writeHead(200); return res.end(st.files.get(m[2]).body); }
    json(404, { error: `no route ${req.method} ${u.pathname}` });
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { st, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}

test('google drive service account: no sign-in, JWT token, Shared Drive folder, save / list / open, nothing written to disk', async () => {
  const dir = tmp('gd'), keys = tmp('keys');
  const { file, publicKey } = makeKey(keys);
  const g = await fakeGoogle(publicKey);
  const entry = { id: 'team', kind: 'gdrive', label: 'Team drive', keyFile: file, folderId: 'SHARED1', authUrl: `${g.url}/g`, apiUrl: `${g.url}/gapi` };
  const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([entry]) }, dir, ...quiet, detect: null });
  try {
    const i = (await loc.list())[0];
    assert.deepEqual([i.available, i.reason, i.signin, i.auth.connected, i.auth.account, i.auth.serviceAccount],
      [true, null, null, true, 'qlx@example-project.iam.gserviceaccount.com', true], 'ready with no CONNECT');
    assert.match(i.where, /SHARED1 \(service account\)/);
    await assert.rejects(loc.connect('team'), { code: 'SERVICE ACCOUNT: NO SIGN-IN NEEDED' });
    await loc.save('team', 'Studio', SHOW);
    await assert.rejects(loc.save('team', 'Studio', SHOW), { code: 'EXISTS' });
    await loc.save('team', 'Studio', { ...SHOW, name: 'v2' }, { replace: true });
    assert.equal(g.st.files.size, 1, 'updated in place');
    assert.deepEqual((await loc.files('team')).map(f => f.name), ['Studio.qlx.json']);
    assert.equal((await loc.open('team', 'Studio.qlx.json')).name, 'v2');
    assert.equal(g.st.tokens, 1, 'one access token, reused');
    assert.equal(fs.existsSync(path.join(dir, '.locations')), false, 'no token file for a service account');
  } finally { loc.stop(); await g.close(); }
});

test('google drive service account: missing folder id, bad key file, a folder id that is a file; config checks', async () => {
  const dir = tmp('gdbad'), keys = tmp('keysbad');
  const { file, publicKey } = makeKey(keys);
  const notSa = path.join(keys, 'other.json'); fs.writeFileSync(notSa, JSON.stringify({ type: 'authorized_user', client_id: 'x' }));
  const g = await fakeGoogle(publicKey);
  const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([
    { id: 'nofolder', kind: 'gdrive', keyFile: file },
    { id: 'nokey', kind: 'gdrive', keyFile: path.join(keys, 'missing.json'), folderId: 'SHARED1' },
    { id: 'notsa', kind: 'gdrive', keyFile: notSa, folderId: 'SHARED1' },
    { id: 'isfile', kind: 'gdrive', keyFile: file, folderId: 'AFILE', authUrl: `${g.url}/g`, apiUrl: `${g.url}/gapi` }]) }, dir, ...quiet, detect: null });
  try {
    assert.deepEqual((await loc.list()).map(i => [i.id, i.reason, i.signin]), [
      ['nofolder', 'NO FOLDER ID', 'config'], ['nokey', 'KEY FILE NOT FOUND', 'config'], ['notsa', 'NOT A SERVICE ACCOUNT KEY', 'config'], ['isfile', null, null]]);
    await assert.rejects(loc.files('isfile'), { code: 'NOT_FOUND' });
    assert.throws(() => readServiceAccountKey(notSa), e => !String(e.message).includes('client_id'), 'errors never repeat the file');
    // SETUP > LOCATIONS: either client id + secret, or key file + folder id.
    assert.throws(() => loc.clean({ kind: 'gdrive', keyFile: file }), { message: 'FOLDER ID REQUIRED' });
    assert.deepEqual(loc.clean({ kind: 'gdrive', keyFile: file, folderId: 'SHARED1' }), { kind: 'gdrive', keyFile: file, folderId: 'SHARED1' });
    assert.throws(() => loc.clean({ kind: 'gdrive', clientId: 'cid' }), { message: 'CLIENT SECRET REQUIRED' });
  } finally { loc.stop(); await g.close(); }
});

test('sync folder: QLX by default, a nested folder from locations.json or QLX_SYNC_FOLDER, bad values refused', () => {
  assert.deepEqual(syncFolderParts('QLX'), ['QLX']);
  assert.deepEqual(syncFolderParts('Apps\\QLX'), ['Apps', 'QLX']);
  assert.deepEqual(syncFolderParts(' Apps / QLX '), ['Apps', 'QLX']);
  for (const bad of ['', 'C:\\QLX', '\\QLX', '/QLX', '..\\QLX', 'a/b/c/d/e', 'QL<X', 'QLX.']) assert.equal(syncFolderParts(bad), null, bad);
  const have = new Set(['C:\\Users\\a\\OneDrive - Work']);
  const win = sub => detectSyncFolders({ platform: 'win32', home: 'C:\\Users\\a', exists: p => have.has(p), env: { OneDriveCommercial: 'C:\\Users\\a\\OneDrive - Work' }, readFile: () => { throw new Error('no'); }, readdir: () => [], sub });
  assert.equal(win(undefined)[0].path, 'C:\\Users\\a\\OneDrive - Work\\QLX');
  assert.equal(win('Apps/QLX')[0].path, 'C:\\Users\\a\\OneDrive - Work\\Apps\\QLX', 'always inside the sync client\'s folder');
  assert.equal(win('C:\\QLX')[0].path, 'C:\\Users\\a\\OneDrive - Work\\QLX', 'a path outside it falls back to the default');
  const dir = tmp('subcfg');
  fs.writeFileSync(path.join(dir, 'locations.json'), JSON.stringify({ syncFolder: 'Apps\\QLX', locations: [] }));
  assert.equal(locationsConfig({ env: {}, dir }).syncFolder, 'Apps\\QLX');
  assert.equal(locationsConfig({ env: { QLX_SYNC_FOLDER: 'Shows' }, dir: tmp('subenv') }).syncFolder, 'Shows');
  const bad = locationsConfig({ env: { QLX_SYNC_FOLDER: '..' }, dir: tmp('subbad') });
  assert.equal(bad.syncFolder, 'QLX'); assert.match(bad.problems[0], /syncFolder/);
  // The registry passes it to detection.
  let seen = null;
  const loc = new Locations({ env: {}, dir, ...quiet, detect: ({ sub }) => { seen = sub; return []; } });
  assert.equal(seen, 'Apps\\QLX');
  assert.equal(loc.configView().syncFolder, 'Apps\\QLX');
});

test('server: SETUP > LOCATIONS sets and resets the folder inside each sync folder (Setup PIN)', async () => {
  const dir = tmp('subsrv');
  const showFile = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('test/fixtures/sample-show.qlx.json', showFile);
  const seen = [];
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234',
    locations: { env: {}, detect: ({ sub }) => { seen.push(sub); return []; } } });
  const base = `http://127.0.0.1:${s.port}`;
  const call = async (method, p, body, headers = {}) => (await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined })).json();
  try {
    assert.equal((await call('POST', '/api/locations/config', { op: 'syncFolder', syncFolder: 'Apps/QLX' })).message, 'SETUP LOCKED');
    const key = { 'x-qlx-setup': (await call('POST', '/api/setup/unlock', { pin: '1234' })).key };
    const r = await call('POST', '/api/locations/config', { op: 'syncFolder', syncFolder: 'Apps/QLX' }, key);
    assert.equal(r.ok, true, r.message); assert.equal(r.message, 'SYNC SUBFOLDER APPS/QLX');
    const file = path.join(dir, 'locations.json');
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).syncFolder, 'Apps/QLX');
    assert.equal((await call('GET', '/api/locations/config', null, key)).syncFolder, 'Apps/QLX');
    assert.equal(seen.at(-1), 'Apps/QLX');
    assert.equal((await call('POST', '/api/locations/config', { op: 'syncFolder', syncFolder: 'C:\\QLX' }, key)).ok, false);
    assert.equal((await call('POST', '/api/locations/config', { op: 'syncFolder', syncFolder: '' }, key)).ok, true);
    assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).syncFolder, undefined, 'blank: back to the default');
  } finally { await s.close(); }
});
