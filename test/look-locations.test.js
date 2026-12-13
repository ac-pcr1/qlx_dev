// QLX remote locations (src/look/locations.js): config, sync-folder detection, the probe, and each backend against an
// in-process stand-in for its API (Google Drive device flow + Drive v3, Microsoft device flow + Graph, Dropbox PKCE +
// API v2, S3). Then the look server's /api/locations routes, the Setup PIN on OPEN, and the S3 mirror skipping
// locations.json and .locations/. Real services are not called.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { Locations, locationsConfig, detectSyncFolders, showFileName, probe } from '../src/look/locations.js';
import { profileCredentials, DirStore } from '../src/look/store.js';
import { startLookServer } from '../src/look/server.js';

const quiet = { log: () => {}, warn: () => {} };
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `qlx-loc-${name}-`));
const SHOW = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
const until = async (fn, ms = 3000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await new Promise(r => setTimeout(r, 10)); } return false; };

async function listen(handler) {
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    req.body = Buffer.concat(chunks);
    const json = (status, o) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    try { await handler(req, res, json, new URL(req.url, 'http://x')); } catch (e) { json(500, { error: e.message }); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  return { server, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}

test('names: show name to file name', () => {
  assert.equal(showFileName('Morning News'), 'Morning News.qlx.json');
  assert.equal(showFileName('kgo/../x:y'), 'kgo-..-x-y.qlx.json');
  assert.equal(showFileName('a.qlx.json'), 'a.qlx.json');
  assert.equal(showFileName('  ...  '), null);
  assert.equal(showFileName(''), null);
});

test('config: file + QLX_LOCATIONS, env: secrets, bad entries reported; the Launch store is not a location', () => {
  const dir = tmp('cfg');
  fs.writeFileSync(path.join(dir, 'locations.json'), JSON.stringify({ detect: false, locations: [
    { id: 'Share', kind: 'folder', path: '/mnt/share' },
    { id: 'gd', kind: 'gdrive', clientId: 'cid', clientSecret: 'env:GD_SECRET' },
    { id: 'bad id!', kind: 'folder' }, { id: 'x', kind: 'ftp' }, { id: 'share', kind: 'folder', path: '/dup' }] }));
  const env = { GD_SECRET: 's3cret', QLX_LOCATIONS: JSON.stringify([{ id: 'dbx', kind: 'dropbox', appKey: 'k' }]),
    QLX_STORE: 'qlxproduction', STUDIOSHARE_STORE_QLXPRODUCTION_BUCKET_NAME: 'b1', STUDIOSHARE_STORE_QLXPRODUCTION_BUCKET_PREFIX: 'env/prod', QLX_STORE_LABEL: 'Studio share' };
  const c = locationsConfig({ env, dir });
  assert.deepEqual(c.locations.map(l => l.id), ['share', 'gd', 'dbx'], 'the shows folder already lives in the store');
  assert.deepEqual([...c.fromEnv], ['dbx']);
  assert.equal(c.locations[1].clientSecret, 's3cret');
  assert.equal(c.detect, false);
  assert.equal(c.problems.length, 3, c.problems.join('; '));
  assert.equal(locationsConfig({ env: {}, dir: tmp('none') }).locations.length, 0);
});

test('detect: sync folders on Windows and macOS', () => {
  const have = new Set(['G:\\My Drive', 'C:\\Users\\a\\OneDrive - Work', 'C:\\Users\\a\\OneDrive', 'D:\\Dropbox']);
  const win = detectSyncFolders({ platform: 'win32', home: 'C:\\Users\\a', exists: p => have.has(p),
    env: { OneDriveCommercial: 'C:\\Users\\a\\OneDrive - Work', OneDrive: 'C:\\Users\\a\\OneDrive', APPDATA: 'C:\\Users\\a\\AppData\\Roaming' },
    readFile: p => { if (p === 'C:\\Users\\a\\AppData\\Roaming\\Dropbox\\info.json') return JSON.stringify({ personal: { path: 'D:\\Dropbox' } }); throw new Error('no'); },
    readdir: () => [] });
  assert.deepEqual(win.map(l => [l.id, l.label, l.path]), [
    ['gdrive-sync', 'GOOGLE DRIVE', 'G:\\My Drive\\QLX'],
    ['onedrive-sync', 'ONEDRIVE · WORK', 'C:\\Users\\a\\OneDrive - Work\\QLX'],
    ['onedrive-sync-2', 'ONEDRIVE', 'C:\\Users\\a\\OneDrive\\QLX'],
    ['dropbox-sync', 'DROPBOX', 'D:\\Dropbox\\QLX']]);
  const cs = '/Users/a/Library/CloudStorage';
  const mac = detectSyncFolders({ platform: 'darwin', home: '/Users/a', env: {}, exists: p => p.startsWith(cs) || p === '/Users/a/Dropbox',
    readdir: p => (p === cs ? ['GoogleDrive-a@example.com', 'OneDrive-Personal', 'Other'] : []),
    readFile: p => { if (p === '/Users/a/.dropbox/info.json') return '{"personal":{"path":"/Users/a/Dropbox"}}'; throw new Error('no'); } });
  assert.deepEqual(mac.map(l => [l.id, l.label, l.path]), [
    ['gdrive-sync', 'GOOGLE DRIVE · A@EXAMPLE.COM', `${cs}/GoogleDrive-a@example.com/My Drive/QLX`],
    ['onedrive-sync', 'ONEDRIVE · PERSONAL', `${cs}/OneDrive-Personal/QLX`],
    ['dropbox-sync', 'DROPBOX', '/Users/a/Dropbox/QLX']]);
  assert.deepEqual(detectSyncFolders({ platform: 'linux', home: '/home/a', env: {}, exists: () => false, readdir: () => [], readFile: () => { throw new Error(); } }), []);
});

test('folder: sync folder made on first save; EXISTS without replace; a location whose probe fails is absent', async () => {
  const root = tmp('sync'), share = tmp('share');
  const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([{ id: 'share', kind: 'folder', path: share }, { id: 'gone', kind: 'folder', path: path.join(share, 'nope') },
    { id: 'net', kind: 'folder', path: share, probe: 'tcp://127.0.0.1:1' }]) }, dir: tmp('d'), ...quiet,
  detect: () => [{ id: 'gdrive-sync', kind: 'folder', sync: 'gdrive', label: 'GOOGLE DRIVE', root, path: path.join(root, 'QLX') }] });
  const items = await loc.list();
  assert.deepEqual(items.map(i => [i.id, i.available, i.reason]), [['share', true, null], ['gone', false, 'NOT FOUND'], ['gdrive-sync', true, null]], 'probe not answering: not listed at all');
  assert.ok(!JSON.stringify(items).includes('UNREACHABLE'));
  const cfg = await loc.configViewShown();
  assert.ok(!cfg.fromEnv.some(x => x.id === 'net') && !cfg.locations.some(x => x.id === 'net'), 'not in SETUP > LOCATIONS either');
  assert.deepEqual(await loc.files('gdrive-sync'), [], 'no QLX folder yet: empty, not an error');
  const r = await loc.save('gdrive-sync', 'Morning', SHOW);
  assert.equal(r.file, 'Morning.qlx.json');
  assert.ok(fs.existsSync(path.join(root, 'QLX', 'Morning.qlx.json')));
  await assert.rejects(loc.save('gdrive-sync', 'Morning', SHOW), { code: 'EXISTS' });
  await loc.save('gdrive-sync', 'Morning', { ...SHOW, name: 'B' }, { replace: true });
  assert.equal((await loc.open('gdrive-sync', 'Morning.qlx.json')).name, 'B');
  fs.writeFileSync(path.join(root, 'QLX', 'notes.txt'), 'x');
  assert.deepEqual((await loc.files('gdrive-sync')).map(f => f.name), ['Morning.qlx.json']);
  await assert.rejects(loc.open('gdrive-sync', '../x.qlx.json'), { code: 'NO SUCH FILE' });
  await assert.rejects(loc.files('net'), { code: 'NO SUCH LOCATION' }, 'same answer as a location that does not exist');
});

test('probe: tcp, http (any status), dns', async () => {
  const srv = net.createServer(s => s.end()); await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const web = await listen((req, res, json) => json(403, {}));
  try {
    assert.equal(await probe(`tcp://127.0.0.1:${srv.address().port}`), true);
    assert.equal(await probe('tcp://127.0.0.1:1', { timeoutMs: 500 }), false);
    assert.equal(await probe(web.url), true, '403 still means reachable');
    assert.equal(await probe('dns:localhost'), true);
    assert.equal(await probe('dns:no-such-host.invalid'), false);
    assert.equal(await probe(''), true, 'no probe: always on');
  } finally { srv.close(); await web.close(); }
});

test('aws credentials: shared file profile and credential_process', async () => {
  const d = tmp('aws');
  fs.writeFileSync(path.join(d, 'credentials'), '[default]\naws_access_key_id = AK1\naws_secret_access_key = SK1\n[qlx]\naws_access_key_id=AK2\naws_secret_access_key=SK2\naws_session_token=T2\n');
  fs.writeFileSync(path.join(d, 'config'), '[profile sso]\nregion = us-west-2\ncredential_process = get-creds --role qlx\n');
  const env = { AWS_SHARED_CREDENTIALS_FILE: path.join(d, 'credentials'), AWS_CONFIG_FILE: path.join(d, 'config') };
  assert.equal((await profileCredentials(env)).accessKeyId, 'AK1');
  assert.deepEqual(await profileCredentials(env, 'qlx'), { accessKeyId: 'AK2', secretAccessKey: 'SK2', sessionToken: 'T2', expires: Infinity, region: null });
  let ran = null;
  const c = await profileCredentials(env, 'sso', { run: async cmd => { ran = cmd; return JSON.stringify({ Version: 1, AccessKeyId: 'AK3', SecretAccessKey: 'SK3', SessionToken: 'T3', Expiration: '2030-01-01T00:00:00Z' }); } });
  assert.equal(ran, 'get-creds --role qlx'); assert.equal(c.accessKeyId, 'AK3'); assert.equal(c.region, 'us-west-2');
  assert.equal(await profileCredentials(env, 'missing'), null);
});

test('s3: save, list, open under the prefix; static keys from config', async () => {
  const objects = new Map();
  const s3 = await listen((req, res, json, u) => {
    assert.match(req.headers.authorization || '', /^AWS4-HMAC-SHA256 Credential=AKX\//);
    const [, bucket, ...rest] = decodeURIComponent(u.pathname).split('/'), key = rest.join('/');
    assert.equal(bucket, 'shows-bucket');
    if (req.method === 'PUT') { objects.set(key, req.body); res.writeHead(200); return res.end(); }
    if (req.method === 'GET' && !key) {
      const p = u.searchParams.get('prefix');
      res.writeHead(200, { 'content-type': 'application/xml' });
      return res.end(`<ListBucketResult><IsTruncated>false</IsTruncated>${[...objects].filter(([k]) => k.startsWith(p)).map(([k, b]) => `<Contents><Key>${k}</Key><LastModified>2026-12-13T00:00:00.000Z</LastModified><Size>${b.length}</Size></Contents>`).join('')}</ListBucketResult>`);
    }
    if (req.method === 'GET') { if (!objects.has(key)) { res.writeHead(404); return res.end('<Error><Code>NoSuchKey</Code></Error>'); } res.writeHead(200); return res.end(objects.get(key)); }
    res.writeHead(400); res.end();
  });
  try {
    const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([{ id: 'net', kind: 's3', bucket: 'shows-bucket', prefix: '/qlx/shows/', endpoint: s3.url, accessKeyId: 'AKX', secretAccessKey: 'SKX' }]) }, dir: tmp('s3'), ...quiet, detect: null });
    assert.equal((await loc.list())[0].where, 's3://shows-bucket/qlx/shows/');
    await loc.save('net', 'Evening', SHOW);
    assert.ok(objects.has('qlx/shows/Evening.qlx.json'));
    objects.set('qlx/shows/sub/x.qlx.json', Buffer.from('{}'));
    assert.deepEqual((await loc.files('net')).map(f => f.name), ['Evening.qlx.json']);
    assert.equal((await loc.open('net', 'Evening.qlx.json')).name, SHOW.name);
  } finally { await s3.close(); }
});

// One stand-in for Google, Microsoft and Dropbox: OAuth and file APIs, Bearer tokens checked.
async function fakeCloud() {
  const st = { approved: false, gfiles: new Map(), gfolder: null, od: new Map(), dbx: new Map(), challenge: null, issued: 0, refreshes: 0, expired: false };
  const token = () => { st.issued++; return { access_token: `AT${st.issued}`, refresh_token: 'RT', expires_in: 3600, token_type: 'Bearer' }; };
  const bearer = req => /^Bearer AT\d+$/.test(req.headers.authorization || '');
  const c = await listen((req, res, json, u) => {
    const form = Object.fromEntries(new URLSearchParams(req.body.toString()));
    const p = u.pathname;
    // ---- Google ----
    if (p === '/g/device/code') { assert.equal(form.scope, 'https://www.googleapis.com/auth/drive.file'); return json(200, { device_code: 'GDC', user_code: 'ABCD-EFGH', verification_url: 'https://www.google.com/device', expires_in: 1800, interval: 5 }); }
    if (p === '/g/token') {
      assert.equal(form.client_secret, 'gsecret');
      if (form.grant_type === 'refresh_token') { st.refreshes++; return st.expired ? json(400, { error: 'invalid_grant' }) : json(200, token()); }
      return st.approved ? json(200, token()) : json(428, { error: 'authorization_pending' });
    }
    if (p.startsWith('/gapi/')) {
      if (!bearer(req)) return json(401, { error: { code: 401 } });
      const files = st.gfiles;
      if (p === '/gapi/drive/v3/files' && req.method === 'GET') {
        const q = u.searchParams.get('q');
        if (/mimeType='application\/vnd.google-apps.folder'/.test(q)) return json(200, { files: st.gfolder ? [{ id: st.gfolder }] : [] });
        return json(200, { files: [...files.values()].map(f => ({ id: f.id, name: f.name, size: String(f.body.length), modifiedTime: '2026-12-13T00:00:00Z' })) });
      }
      if (p === '/gapi/drive/v3/files' && req.method === 'POST') { st.gfolder = 'FOLDER1'; return json(200, { id: 'FOLDER1' }); }
      if (p === '/gapi/drive/v3/files/FOLDER1') return json(200, { id: 'FOLDER1', trashed: false });
      if (p === '/gapi/upload/drive/v3/files' && req.method === 'POST') {
        const b = req.headers['content-type'].match(/boundary=(.+)$/)[1], parts = req.body.toString().split(`--${b}`);
        const meta = JSON.parse(parts[1].split('\r\n\r\n')[1]);
        assert.deepEqual(meta.parents, ['FOLDER1']);
        const id = `F${files.size + 1}`; files.set(id, { id, name: meta.name, body: Buffer.from(parts[2].split('\r\n\r\n').slice(1).join('\r\n\r\n').replace(/\r\n$/, '')) });
        return json(200, { id });
      }
      const m = p.match(/^\/gapi\/(upload\/)?drive\/v3\/files\/(F\d+)$/);
      if (m && req.method === 'PATCH') { files.get(m[2]).body = req.body; return json(200, { id: m[2] }); }
      if (m && u.searchParams.get('alt') === 'media') { res.writeHead(200); return res.end(files.get(m[2]).body); }
    }
    // ---- Microsoft ----
    if (p === '/ms/common/oauth2/v2.0/devicecode') { assert.match(form.scope, /Files\.ReadWrite\.AppFolder offline_access/); return json(200, { device_code: 'MDC', user_code: 'MSCODE', verification_uri: 'https://microsoft.com/devicelogin', expires_in: 900, interval: 5 }); }
    if (p === '/ms/common/oauth2/v2.0/token') {
      assert.equal(form.client_secret, undefined, 'public client');
      if (form.grant_type === 'refresh_token') return json(200, token());
      return st.approved ? json(200, token()) : json(400, { error: 'authorization_pending' });
    }
    if (p.startsWith('/graph/')) {
      if (!bearer(req)) return json(401, { error: { code: 'InvalidAuthenticationToken' } });
      if (p === '/graph/me/drive') return json(200, { owner: { user: { displayName: 'A C' } } });
      if (p === '/graph/me/drive/special/approot/children') return json(200, { value: [...st.od].map(([name, b]) => ({ name, size: b.length, lastModifiedDateTime: '2026-12-13T00:00:00Z', file: {} })).concat([{ name: 'sub', folder: {} }]) });
      const m = decodeURIComponent(p).match(/^\/graph\/me\/drive\/special\/approot:\/(.+):\/content$/);
      if (m && req.method === 'PUT') { st.od.set(m[1], req.body); return json(201, { name: m[1] }); }
      if (m && req.method === 'GET') { res.writeHead(200); return res.end(st.od.get(m[1])); }
    }
    // ---- Dropbox ----
    if (p === '/dbx/oauth2/token') {
      if (form.grant_type === 'authorization_code') {
        assert.equal(form.code, 'PASTED');
        assert.equal(crypto.createHash('sha256').update(form.code_verifier).digest('base64url'), st.challenge, 'PKCE');
        return json(200, token());
      }
      return json(200, token());
    }
    if (p.startsWith('/dbx/2/') || p.startsWith('/dbxc/2/')) {
      if (!bearer(req)) return json(401, { error_summary: 'expired_access_token/' });
      if (p === '/dbx/2/users/get_current_account') return json(200, { email: 'ac@example.com' });
      if (p === '/dbx/2/files/list_folder') {
        assert.equal(JSON.parse(req.body).path, '');
        return json(200, { entries: [...st.dbx].map(([k, b]) => ({ '.tag': 'file', name: k.slice(1), size: b.length, server_modified: '2026-12-13T00:00:00Z' })), has_more: false, cursor: 'c' });
      }
      const arg = JSON.parse(req.headers['dropbox-api-arg']);
      if (p === '/dbxc/2/files/upload') { assert.equal(arg.mode, 'overwrite'); st.dbx.set(arg.path, req.body); return json(200, { name: arg.path }); }
      if (p === '/dbxc/2/files/download') { res.writeHead(200); return res.end(st.dbx.get(arg.path)); }
    }
    json(404, { error: `no route ${req.method} ${p}` });
  });
  return { ...c, st };
}

test('google drive: device sign-in, folder made once, multipart create then PATCH update, token kept on disk', async () => {
  const cloud = await fakeCloud(), dir = tmp('gd');
  const make = () => new Locations({ env: { QLX_LOCATIONS: JSON.stringify([{ id: 'gd', kind: 'gdrive', clientId: 'gid', clientSecret: 'gsecret', authUrl: `${cloud.url}/g`, apiUrl: `${cloud.url}/gapi`, pollMs: 20 }]) }, dir, ...quiet, detect: null });
  const loc = make();
  try {
    let i = (await loc.list())[0];
    assert.deepEqual([i.available, i.reason, i.signin], [false, 'NOT CONNECTED', 'oauth']);
    const a = await loc.connect('gd');
    assert.deepEqual([a.signin.mode, a.signin.code, a.signin.url], ['device', 'ABCD-EFGH', 'https://www.google.com/device']);
    await new Promise(r => setTimeout(r, 60));
    assert.equal(loc.get('gd').backend.connected(), false, 'still pending');
    cloud.st.approved = true;
    assert.ok(await until(() => loc.get('gd').backend.connected()), 'connected after approval');
    await loc.save('gd', 'Studio', SHOW);
    assert.equal(cloud.st.gfolder, 'FOLDER1');
    await assert.rejects(loc.save('gd', 'Studio', SHOW), { code: 'EXISTS' });
    await loc.save('gd', 'Studio', { ...SHOW, name: 'v2' }, { replace: true });
    assert.equal(cloud.st.gfiles.size, 1, 'updated in place');
    assert.equal((await loc.open('gd', 'Studio.qlx.json')).name, 'v2');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, '.locations', 'gd.json'), 'utf8'));
    assert.deepEqual(saved, { refresh: 'RT', folderId: 'FOLDER1' }, 'refresh token + folder only, no access token');
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(dir, '.locations', 'gd.json')).mode & 0o777, 0o600);
    // A new process: refreshes from the saved token.
    const again = make();
    assert.deepEqual((await again.files('gd')).map(f => f.name), ['Studio.qlx.json']);
    assert.ok(cloud.st.refreshes >= 1);
    // Revoked: SIGN-IN EXPIRED, token dropped.
    cloud.st.expired = true;
    const third = make();
    await assert.rejects(third.files('gd'), { code: 'invalid_grant' });
    i = (await third.list())[0];
    assert.equal(i.reason, 'NOT CONNECTED');
    again.stop(); third.stop();
  } finally { loc.stop(); await cloud.close(); }
});

test('onedrive: device sign-in (public client), app folder list/save/open, account name', async () => {
  const cloud = await fakeCloud(), dir = tmp('od');
  const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([{ id: 'od', kind: 'onedrive', clientId: 'mid', authUrl: `${cloud.url}/ms`, apiUrl: `${cloud.url}/graph`, pollMs: 20 }]) }, dir, ...quiet, detect: null });
  try {
    cloud.st.approved = true;
    const a = await loc.connect('od');
    assert.equal(a.signin.code, 'MSCODE');
    assert.ok(await until(() => loc.get('od').backend.connected() && loc.get('od').backend.tokens.account));
    assert.equal((await loc.list())[0].auth.account, 'A C');
    await loc.save('od', 'Late News', SHOW);
    assert.deepEqual((await loc.files('od')).map(f => f.name), ['Late News.qlx.json'], 'folders left out');
    assert.equal((await loc.open('od', 'Late News.qlx.json')).name, SHOW.name);
    assert.equal(loc.disconnect('od').connected, false);
    assert.equal(fs.existsSync(path.join(dir, '.locations', 'od.json')), false);
  } finally { loc.stop(); await cloud.close(); }
});

test('dropbox: PKCE link, pasted code, app folder upload/download/list', async () => {
  const cloud = await fakeCloud(), dir = tmp('dbx');
  const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([{ id: 'dbx', kind: 'dropbox', appKey: 'appk', authUrl: `${cloud.url}/dbxw`, apiUrl: `${cloud.url}/dbx`, contentUrl: `${cloud.url}/dbxc` }]) }, dir, ...quiet, detect: null });
  try {
    await assert.rejects(loc.finish('dbx', 'X'), { code: 'CONNECT FIRST' });
    const a = await loc.connect('dbx');
    assert.equal(a.signin.mode, 'paste');
    const u = new URL(a.signin.url);
    assert.equal(u.searchParams.get('token_access_type'), 'offline');
    assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
    cloud.st.challenge = u.searchParams.get('code_challenge');
    const f = await loc.finish('dbx', ' PASTED ');
    assert.deepEqual([f.connected, f.account], [true, 'ac@example.com']);
    await loc.save('dbx', 'Café', SHOW);
    assert.ok(cloud.st.dbx.has('/Café.qlx.json'), 'non-ASCII path through Dropbox-API-Arg');
    assert.deepEqual((await loc.files('dbx')).map(f => f.name), ['Café.qlx.json']);
    assert.equal((await loc.open('dbx', 'Café.qlx.json')).name, SHOW.name);
  } finally { loc.stop(); await cloud.close(); }
});

test('config without client id: location shown, sign-in refused with the missing setting', async () => {
  const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([{ id: 'gd', kind: 'gdrive' }, { id: 'od', kind: 'onedrive' }, { id: 'dbx', kind: 'dropbox' }]) }, dir: tmp('nocfg'), ...quiet, detect: null });
  assert.deepEqual((await loc.list()).map(i => [i.id, i.reason, i.signin]), [['gd', 'NO CLIENT ID', 'config'], ['od', 'NO CLIENT ID', 'config'], ['dbx', 'NO APP KEY', 'config']]);
  await assert.rejects(loc.connect('gd'), { code: 'NO CLIENT ID' });
});

test('server: /api/locations, SAVE with no PIN, OPEN behind the Setup PIN, show replaced and kept in HISTORY', async () => {
  const dir = tmp('srv'), share = tmp('srvshare');
  const showFile = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234',
    locations: { env: { QLX_LOCATIONS: JSON.stringify([{ id: 'share', kind: 'folder', label: 'Show share', path: share }]) }, detect: null } });
  const base = `http://127.0.0.1:${s.port}`;
  const call = async (method, p, body, headers = {}) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  try {
    const l = await call('GET', '/api/locations');
    assert.deepEqual(l.body.items.map(i => [i.id, i.label, i.available]), [['share', 'SHOW SHARE', true]]);
    const sv = await call('POST', '/api/locations/save', { loc: 'share', name: 'Copy one' });
    assert.equal(sv.body.ok, true, sv.body.message); assert.equal(sv.body.message, 'SAVED TO SHOW SHARE');
    assert.equal((await call('POST', '/api/locations/save', { loc: 'share', name: 'Copy one' })).body.code, 'EXISTS');
    assert.equal((await call('POST', '/api/locations/save', { loc: 'nope', name: 'x' })).body.message, 'NO SUCH LOCATION');
    assert.deepEqual((await call('GET', '/api/locations/files?loc=share')).body.items.map(f => f.name), ['Copy one.qlx.json']);
    const other = { ...SHOW, name: 'Opened from share' };
    fs.writeFileSync(path.join(share, 'Other.qlx.json'), JSON.stringify(other));
    const locked = await call('POST', '/api/locations/open', { loc: 'share', file: 'Other.qlx.json' });
    assert.equal(locked.status, 403); assert.equal(locked.body.message, 'SETUP LOCKED');
    const key = { 'x-qlx-setup': (await call('POST', '/api/setup/unlock', { pin: '1234' })).body.key };
    const o = await call('POST', '/api/locations/open', { loc: 'share', file: 'Other.qlx.json' }, key);
    assert.equal(o.body.ok, true, o.body.message);
    assert.equal(s.engine.doc.name, 'Opened from share');
    assert.ok(o.body.kept && fs.existsSync(path.join(dir, 'show.history', o.body.kept)), 'the show it replaced is in HISTORY');
    assert.equal((await call('POST', '/api/locations/connect', { loc: 'share' }, key)).body.message, 'NO SIGN-IN FOR THIS LOCATION');
    const js = await fetch(`${base}/look/locations.js`);
    assert.equal(js.status, 200); assert.match(await js.text(), /Q\.locations = /);
  } finally { await s.close(); }
});

test('server: SETUP > LOCATIONS config (PIN, secrets never sent back, blank keeps), TEST, OPEN SHOW preview from a location', async () => {
  const dir = tmp('cfgsrv'), share = tmp('cfgshare'), nas = tmp('cfgnas');
  const showFile = path.join(dir, 'show.qlx.json');
  fs.copyFileSync('examples/sample-show.qlx.json', showFile);
  const s = await startLookServer({ show: showFile, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, setupPin: '1234',
    locations: { env: { QLX_LOCATIONS: JSON.stringify([{ id: 'share', kind: 'folder', label: 'Show share', path: share }]) }, detect: () => [{ id: 'dropbox-sync', kind: 'folder', sync: 'dropbox', label: 'Dropbox (sync)', path: share }] } });
  const base = `http://127.0.0.1:${s.port}`;
  const call = async (method, p, body, headers = {}) => { const r = await fetch(base + p, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json() }; };
  try {
    assert.equal((await call('GET', '/api/locations/config')).status, 403);
    assert.equal((await call('POST', '/api/locations/config', { op: 'add', loc: { kind: 'folder', path: nas } })).status, 403);
    assert.equal((await call('POST', '/api/locations/test', { loc: { kind: 'folder', path: nas } })).status, 403);
    const key = { 'x-qlx-setup': (await call('POST', '/api/setup/unlock', { pin: '1234' })).body.key };
    let c = (await call('GET', '/api/locations/config', null, key)).body;
    assert.equal(c.ok, true); assert.deepEqual(c.locations, []);
    assert.deepEqual(c.fromEnv.map(x => x.id), ['share'], 'QLX_LOCATIONS rows are read only');
    assert.deepEqual(c.detected.map(x => x.id), ['dropbox-sync']);
    assert.ok(c.kinds.gdrive.some(f => f.key === 'clientSecret' && f.secret));
    // TEST before saving
    const t = (await call('POST', '/api/locations/test', { loc: { kind: 'folder', path: nas } }, key)).body;
    assert.equal(t.ok, true, t.message); assert.match(t.message, /^OK · 0 SHOWS/);
    assert.equal((await call('POST', '/api/locations/test', { loc: { kind: 'gdrive', clientId: 'cid', clientSecret: 'sec' } }, key)).body.message, 'CONFIG OK · CONNECT AFTER SAVE');
    assert.equal((await call('POST', '/api/locations/test', { loc: { kind: 'gdrive', clientId: 'cid' } }, key)).body.message, 'CLIENT SECRET REQUIRED');
    // ADD: id from the label, written to locations.json beside the show (mode 600), listed at once
    const a = (await call('POST', '/api/locations/config', { op: 'add', loc: { kind: 'folder', label: 'Studio NAS', path: nas, bogus: 'x' } }, key)).body;
    assert.equal(a.ok, true, a.message); assert.equal(a.id, 'studio-nas');
    const g = (await call('POST', '/api/locations/config', { op: 'add', loc: { kind: 'gdrive', label: 'Drive', clientId: 'cid', clientSecret: 'TOPSECRET' } }, key)).body;
    assert.equal(g.id, 'drive');
    const file = path.join(dir, 'locations.json');
    const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.deepEqual(onDisk.locations[0], { id: 'studio-nas', kind: 'folder', label: 'Studio NAS', path: nas });
    assert.equal(onDisk.locations[1].clientSecret, 'TOPSECRET');
    if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    const l = (await call('GET', '/api/locations')).body.items;
    assert.deepEqual(l.map(i => [i.id, i.available, i.reason]), [['studio-nas', true, null], ['drive', false, 'NOT CONNECTED'], ['share', true, null], ['dropbox-sync', true, null]]);
    // The secret never comes back; EDIT with it blank keeps it; another id is refused
    c = (await call('GET', '/api/locations/config', null, key)).body;
    const d = c.locations.find(x => x.id === 'drive');
    assert.equal(d.clientSecret, ''); assert.deepEqual(d.secretSet, { clientSecret: true });
    assert.doesNotMatch(JSON.stringify(c), /TOPSECRET/);
    const e = (await call('POST', '/api/locations/config', { op: 'edit', id: 'drive', loc: { ...d, label: 'Team drive', clientSecret: '' } }, key)).body;
    assert.equal(e.ok, true, e.message);
    const after = JSON.parse(fs.readFileSync(file, 'utf8')).locations[1];
    assert.equal(after.clientSecret, 'TOPSECRET'); assert.equal(after.label, 'Team drive'); assert.equal(after.id, 'drive');
    assert.equal((await call('POST', '/api/locations/config', { op: 'edit', id: 'nope', loc: { kind: 'folder', path: nas } }, key)).body.message, 'NO SUCH LOCATION');
    assert.equal((await call('POST', '/api/locations/config', { op: 'add', loc: { kind: 'ftp' } }, key)).body.message, 'PICK A TYPE');
    // detect off hides the sync folders
    await call('POST', '/api/locations/config', { op: 'detect', detect: false }, key);
    assert.deepEqual((await call('GET', '/api/locations')).body.items.map(i => i.id), ['studio-nas', 'drive', 'share']);
    // OPEN SHOW from a location: preview (nothing changes), then take; a non-show name refused
    fs.writeFileSync(path.join(nas, 'Night.qlx.json'), JSON.stringify({ ...SHOW, name: 'Night show' }));
    assert.equal((await call('POST', '/api/show/open/read', { loc: 'studio-nas', file: '../show.qlx.json' }, key)).body.message, 'NO SUCH FILE');
    const r = (await call('POST', '/api/show/open/read', { loc: 'studio-nas', file: 'Night.qlx.json' }, key)).body;
    assert.equal(r.ok, true, r.message); assert.equal(r.show.name, 'Night show');
    assert.notEqual(s.engine.doc.name, 'Night show');
    const o = (await call('POST', '/api/show/open', { id: r.id }, key)).body;
    assert.equal(o.ok, true, o.message); assert.equal(s.engine.doc.name, 'Night show');
    // REMOVE
    assert.equal((await call('POST', '/api/locations/config', { op: 'remove', id: 'studio-nas' }, key)).body.ok, true);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).locations.map(x => x.id), ['drive']);
    assert.ok(fs.existsSync(path.join(nas, 'Night.qlx.json')), 'files there stay');
  } finally { await s.close(); }
});

test('S3 mirror skips locations.json and .locations/ (config and sign-in tokens stay on the machine)', () => {
  const dir = tmp('mirror');
  fs.writeFileSync(path.join(dir, 'show.qlx.json'), '{}');
  fs.writeFileSync(path.join(dir, 'locations.json'), '{}');
  fs.mkdirSync(path.join(dir, '.locations')); fs.writeFileSync(path.join(dir, '.locations', 'gd.json'), '{}');
  const d = new DirStore({ client: { bucket: 'b' }, dir, ...quiet });
  d.mode = 'sync';
  assert.deepEqual(d.pending().map(c => c[1]), ['show.qlx.json']);
});
