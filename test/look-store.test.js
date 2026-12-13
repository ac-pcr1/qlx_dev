// QLX store (src/look/store.js): the --data folder kept in an S3 bucket (a Launch store). SigV4 against AWS's own
// example, the Launch variables, and a look server against an in-process S3 stand-in that checks every signature:
// restore before the show loads, save on change, an empty bucket, a removed file, access denied, missing variables.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { signS3, storeConfig, storeFromEnv, DirStore, S3Store } from '../src/look/store.js';
import { startLookServer } from '../src/look/server.js';

const KEY = { accessKeyId: 'QLXTESTKEY', secretAccessKey: 'qlx-test-secret' };
const quiet = { log: () => {}, warn: () => {} };
const tmp = name => fs.mkdtempSync(path.join(os.tmpdir(), `qlx-store-${name}-`));

test('SigV4: AWS example (GET object with Range)', () => {
  const h = signS3({ method: 'GET', url: 'https://examplebucket.s3.amazonaws.com/test.txt', headers: { range: 'bytes=0-9' }, region: 'us-east-1',
    credentials: { accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY' }, date: new Date('2013-05-24T00:00:00Z') });
  assert.equal(h.authorization, 'AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

test('config: Launch variables by suffix; overrides; URL fallback; missing bucket', () => {
  assert.equal(storeConfig({}), null, 'no QLX_STORE: no store');
  const c = storeConfig({ QLX_STORE: 'qlxproduction', AWS_REGION: 'us-west-2', STUDIOSHARE_STORE_QLXPRODUCTION_BUCKET_NAME: 'b1', STUDIOSHARE_STORE_QLXPRODUCTION_BUCKET_PREFIX: '/env/prod/', STUDIOSHARE_STORE_QLXPRODUCTION_URL: 's3://b1/env/prod', STUDIOSHARE_STORE_QLXSANDBOX_BUCKET_NAME: 'other' });
  assert.equal(c.bucket, 'b1'); assert.equal(c.prefix, 'env/prod'); assert.equal(c.region, 'us-west-2'); assert.equal(c.pathStyle, false);
  assert.deepEqual(c.vars, ['STUDIOSHARE_STORE_QLXPRODUCTION_BUCKET_NAME', 'STUDIOSHARE_STORE_QLXPRODUCTION_BUCKET_PREFIX', 'STUDIOSHARE_STORE_QLXPRODUCTION_URL']);
  const u = storeConfig({ QLX_STORE: 'qlxsandbox', STUDIOSHARE_STORE_QLXSANDBOX_URL: 'https://sb-bucket.s3.us-east-2.amazonaws.com/qlx' });
  assert.equal(u.bucket, 'sb-bucket'); assert.equal(u.prefix, 'qlx'); assert.equal(u.region, 'us-east-2');
  const o = storeConfig({ QLX_STORE: 'x', QLX_STORE_BUCKET: 'mine', QLX_STORE_ENDPOINT: 'http://127.0.0.1:9000/' });
  assert.equal(o.endpoint, 'http://127.0.0.1:9000'); assert.equal(o.pathStyle, true); assert.equal(o.prefix, '');
  assert.match(storeConfig({ QLX_STORE: 'qlxproduction' }).problem, /no bucket/);
});

// An S3 stand-in: path-style, ListObjectsV2 / GET / PUT / DELETE, every request's signature checked.
async function fakeS3({ bucket = 'qlx-bucket', deny = false } = {}) {
  const objects = new Map(), calls = [];
  let failPuts = 0;
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const body = Buffer.concat(chunks), u = new URL(req.url, `http://${req.headers.host}`);
    const auth = req.headers.authorization || '';
    const names = (auth.match(/SignedHeaders=([^,]+)/) || [])[1]?.split(';') || [];
    const amz = req.headers['x-amz-date'] || '';
    const date = new Date(amz.replace(/^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/, '$1-$2-$3T$4:$5:$6Z'));
    const extra = Object.fromEntries(names.filter(n => !['host', 'x-amz-date', 'x-amz-content-sha256', 'x-amz-security-token'].includes(n)).map(n => [n, req.headers[n]]));
    const want = signS3({ method: req.method, url: `http://${req.headers.host}${req.url}`, headers: extra, body, region: 'us-east-1', credentials: KEY, date }).authorization;
    const send = (status, xml = '') => { res.writeHead(status, { 'content-type': 'application/xml' }); res.end(xml); };
    if (auth !== want) return send(403, '<Error><Code>SignatureDoesNotMatch</Code></Error>');
    const [, b, ...rest] = decodeURIComponent(u.pathname).split('/'), key = rest.join('/');
    if (b !== bucket) return send(404, '<Error><Code>NoSuchBucket</Code></Error>');
    calls.push(`${req.method} ${key || u.searchParams.get('prefix')}`);
    if (deny) return send(403, '<Error><Code>AccessDenied</Code><Message>Access Denied</Message></Error>');
    if (req.method === 'GET' && !key) {
      const prefix = u.searchParams.get('prefix') || '';
      const rows = [...objects].filter(([k]) => k.startsWith(prefix)).sort();
      // Two pages, so continuation tokens are used.
      const from = Number(u.searchParams.get('continuation-token') || 0), page = rows.slice(from, from + 2), more = from + 2 < rows.length;
      const esc = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
      return send(200, `<ListBucketResult><IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ''}${page.map(([k, o]) => `<Contents><Key>${esc(k)}</Key><LastModified>${new Date(o.at).toISOString()}</LastModified><Size>${o.body.length}</Size></Contents>`).join('')}</ListBucketResult>`);
    }
    if (req.method === 'GET') { const o = objects.get(key); if (!o) return send(404, '<Error><Code>NoSuchKey</Code></Error>'); res.writeHead(200); return res.end(o.body); }
    if (req.method === 'PUT') { if (failPuts > 0) { failPuts--; return send(500, '<Error><Code>InternalError</Code></Error>'); } objects.set(key, { body, at: Date.now() }); return send(200); }
    if (req.method === 'DELETE') { objects.delete(key); res.writeHead(204); return res.end(); }
    send(400);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  return { objects, calls, endpoint, bucket, failNextPuts: n => { failPuts = n; }, close: () => new Promise(r => server.close(r)),
    env: (extra = {}) => ({ QLX_STORE: 'qlxsandbox', STUDIOSHARE_STORE_QLXSANDBOX_BUCKET: bucket, STUDIOSHARE_STORE_QLXSANDBOX_PREFIX: 'qlx', QLX_STORE_ENDPOINT: endpoint, QLX_STORE_REGION: 'us-east-1', AWS_ACCESS_KEY_ID: KEY.accessKeyId, AWS_SECRET_ACCESS_KEY: KEY.secretAccessKey, AWS_EC2_METADATA_DISABLED: 'true', ...extra }) };
}

const serve = (data, store) => startLookServer({ data, station: 'kgo', store, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, https: false, viewer: false, updateCheck: false, quiet: true });

test('empty bucket: first start imports the station, then the folder is saved; changes and removals follow', async () => {
  const s3 = await fakeS3(), dir = path.join(tmp('empty'), 'kgo');
  const store = storeFromEnv(s3.env(), dir, quiet);
  const s = await serve(dir, store);
  try {
    assert.equal(store.status().mode, 'sync');
    await store.sync({ force: true });
    assert.ok(s3.objects.has('qlx/kgo/show.qlx.json'), 'show uploaded under <prefix>/<data folder>/');
    assert.equal(JSON.parse(s3.objects.get('qlx/kgo/show.qlx.json').body).name, s.engine.show.name);
    assert.equal(store.status().pending, 0);
    // A save (settings, a history copy), then a pruned history copy.
    fs.writeFileSync(path.join(dir, 'show.settings.json'), '{"cmdChips":false}\n');
    fs.mkdirSync(path.join(dir, 'show.history'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'show.history', 'a__auto.qlx.json'), '{}\n');
    fs.writeFileSync(path.join(dir, 'x.json.1.tmp'), 'half');
    await store.sync({ force: true });
    assert.equal(s3.objects.get('qlx/kgo/show.settings.json').body.toString(), '{"cmdChips":false}\n');
    assert.ok(s3.objects.has('qlx/kgo/show.history/a__auto.qlx.json'));
    assert.ok(![...s3.objects.keys()].some(k => k.endsWith('.tmp')), 'temp files stay local');
    fs.unlinkSync(path.join(dir, 'show.history', 'a__auto.qlx.json'));
    await store.sync({ force: true });
    assert.ok(!s3.objects.has('qlx/kgo/show.history/a__auto.qlx.json'), 'a removed file is deleted from the bucket');
    const health = await (await fetch(`http://127.0.0.1:${s.port}/api/health`)).json();
    assert.equal(health.store.mode, 'sync'); assert.equal(health.store.bucket, s3.bucket);
  } finally { await s.close(); await s3.close(); }
});

test('restore: the bucket copy is the show that loads; a last save runs on close', async () => {
  const s3 = await fakeS3(), dir = path.join(tmp('restore'), 'kgo');
  const show = JSON.parse(fs.readFileSync('examples/sample-show.qlx.json', 'utf8'));
  show.name = 'FROM THE BUCKET';
  const old = Date.now() - 60_000;
  s3.objects.set('qlx/kgo/show.qlx.json', { body: Buffer.from(JSON.stringify(show)), at: old });
  s3.objects.set('qlx/kgo/show.access.json', { body: Buffer.from('{"salt":"x"}'), at: old });
  s3.objects.set('qlx/kgo/show.history/b__auto.qlx.json', { body: Buffer.from('{}'), at: old });
  s3.objects.set('qlx/other/show.qlx.json', { body: Buffer.from('{}'), at: old });
  const store = storeFromEnv(s3.env(), dir, quiet);
  const s = await serve(dir, store);
  try {
    assert.equal(s.engine.show.name, 'FROM THE BUCKET');
    assert.equal(fs.readFileSync(path.join(dir, 'show.access.json'), 'utf8'), '{"salt":"x"}');
    assert.ok(fs.existsSync(path.join(dir, 'show.history', 'b__auto.qlx.json')));
    assert.ok(!fs.existsSync(path.join(dir, '..', 'other')), 'only this folder\'s prefix');
    assert.ok(!s3.calls.includes('PUT show.qlx.json'));
    fs.writeFileSync(path.join(dir, 'show.settings.json'), '{"wheelFine":true}\n');
  } finally { await s.close(); }
  assert.equal(s3.objects.get('qlx/kgo/show.settings.json')?.body.toString(), '{"wheelFine":true}\n', 'close uploads what is pending');
  assert.equal(s3.calls.filter(c => c === 'PUT qlx/kgo/show.qlx.json').length, 0, 'a restored file is not uploaded back unchanged');
  await s3.close();
});

test('access denied: one line, local-only, the server runs and nothing is uploaded', async () => {
  const s3 = await fakeS3({ deny: true }), dir = path.join(tmp('deny'), 'kgo'), warns = [];
  const store = storeFromEnv(s3.env(), dir, { log: () => {}, warn: m => warns.push(m) });
  const s = await serve(dir, store);
  try {
    assert.equal(store.status().mode, 'local-only');
    assert.equal(warns.length, 1); assert.match(warns[0], /AccessDenied.*local-only/);
    assert.ok(fs.existsSync(path.join(dir, 'show.qlx.json')), 'started from the station as without a store');
    await store.sync({ force: true });
    assert.deepEqual(s3.calls, ['GET qlx/kgo/']);
  } finally { await s.close(); await s3.close(); }
});

test('missing variables: local-only, never a crash; no QLX_STORE: no store at all', async () => {
  const dir = path.join(tmp('novars'), 'kgo'), warns = [];
  const store = storeFromEnv({ QLX_STORE: 'qlxproduction' }, dir, { log: () => {}, warn: m => warns.push(m) });
  assert.equal(store.status().mode, 'local-only'); assert.match(warns.join(), /no bucket/);
  const s = await serve(dir, store);
  await s.close();
  assert.equal(storeFromEnv({}, dir, quiet), null);
  assert.equal(storeFromEnv({ QLX_STORE: 'x', QLX_STORE_BUCKET: 'b' }, null, quiet), null, 'no --data: off');
});

test('a failed upload is kept and tried again', async () => {
  const s3 = await fakeS3(), dir = tmp('retry');
  const store = new DirStore({ client: new S3Store({ bucket: s3.bucket, endpoint: s3.endpoint, pathStyle: true, credentials: { get: async () => KEY } }), dir, prefix: 'p', intervalMs: 10, ...quiet });
  await store.restore();
  fs.writeFileSync(path.join(dir, 'show.qlx.json'), '{"v":1}');
  s3.failNextPuts(1);
  await store.sync({ force: true });
  assert.match(store.status().error, /InternalError/); assert.equal(store.status().pending, 1);
  await store.sync({ force: true });
  assert.equal(store.status().error, null); assert.equal(s3.objects.get('p/show.qlx.json').body.toString(), '{"v":1}');
  await s3.close();
});
