// QLX store: the --data folder mirrored to an S3 bucket, so a redeploy keeps the show. Built for Launch "stores"
// (one bucket per environment), but any S3 endpoint works. Node built-ins only (no AWS SDK), so the Docker image
// and the single-file build need no npm packages.
//
// Off unless QLX_STORE names a store. Launch gives each store STUDIOSHARE_STORE_<NAME>_* variables (bucket, prefix,
// URL); QLX_STORE=qlxproduction reads STUDIOSHARE_STORE_QLXPRODUCTION_*. QLX_STORE_BUCKET, _PREFIX, _REGION and
// _ENDPOINT override them (an endpoint, such as MinIO, means path-style addressing).
//
//   start:   every object under <prefix>/<data folder name>/ is written into the data folder (newer copies only),
//            before the show loads. An empty bucket: the server starts as without a store and uploads what it makes.
//   running: the folder is checked every 2 s; a new or changed file is uploaded (one PUT per file), a removed one
//            (a pruned history copy) deleted. Uploads run beside the engine and never hold up output.
//   stop:    one last upload (SIGTERM), at most 5 s.
//   errors:  missing variables, or a bucket that can't be read at start: one log line, then local-only for the run
//            (nothing is uploaded, so the bucket's copy is never replaced by a fresh import). An upload that fails is
//            kept and tried again, backing off to once a minute.
// Credentials, in this order: AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY, the shared files (~/.aws/credentials and
// ~/.aws/config, profile AWS_PROFILE or default: static keys or credential_process), a web identity token
// (AWS_WEB_IDENTITY_TOKEN_FILE + AWS_ROLE_ARN, as Kubernetes service accounts give), container credentials
// (AWS_CONTAINER_CREDENTIALS_*), EC2 instance metadata. A named profile (credentialChain(env, { profile })) uses the
// shared files only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { exec } from 'node:child_process';

const sha256 = b => crypto.createHash('sha256').update(b).digest('hex');
const hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
const enc = s => encodeURIComponent(s).replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const encPath = p => p.split('/').map(enc).join('/');
const xmlText = s => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e.toLowerCase()]
  ?? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)));
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)); return m ? xmlText(m[1]) : null; };

// ---- configuration ----

// The store named by QLX_STORE, from the environment: { name, bucket, prefix, region, endpoint, pathStyle, vars,
// url, problem }. null when QLX_STORE is not set (no store: the server behaves exactly as before).
export function storeConfig(env = process.env) {
  const name = String(env.QLX_STORE || '').trim();
  if (!name) return null;
  const head = `STUDIOSHARE_STORE_${name.toUpperCase().replace(/[^A-Z0-9]+/g, '_')}_`;
  const vars = Object.keys(env).filter(k => k.toUpperCase().startsWith(head)).sort();
  const find = re => { const k = vars.find(v => re.test(v.slice(head.length).toUpperCase())); return k ? String(env[k]).trim() : ''; };
  let bucket = env.QLX_STORE_BUCKET || find(/^(BUCKET|BUCKET_NAME|NAME)$/) || find(/BUCKET/);
  let prefix = env.QLX_STORE_PREFIX ?? (find(/^(PREFIX|BUCKET_PREFIX|KEY_PREFIX|PATH)$/) || find(/PREFIX/));
  const url = find(/^(URL|URI|BUCKET_URL|ENDPOINT)$/) || find(/URL|URI|ENDPOINT/);
  let region = env.QLX_STORE_REGION || find(/REGION/) || env.AWS_REGION || env.AWS_DEFAULT_REGION || '';
  // Fill gaps from the URL: s3://bucket/prefix, or https://bucket.s3[.region].amazonaws.com/prefix.
  if (url) {
    const s3 = url.match(/^s3:\/\/([^/]+)\/?(.*)$/i);
    const vh = url.match(/^https?:\/\/([^/]+?)\.s3(?:[.-]([a-z0-9-]+))?\.amazonaws\.com(?:\/(.*))?$/i);
    const m = s3 ? [s3[1], s3[2], ''] : vh ? [vh[1], vh[3] || '', vh[2] && vh[2] !== 'dualstack' ? vh[2] : ''] : null;
    if (m) { bucket ||= m[0]; if (prefix == null || prefix === '') prefix = m[1]; region ||= m[2]; }
  }
  const endpoint = (env.QLX_STORE_ENDPOINT || '').replace(/\/+$/, '');
  const pathStyle = env.QLX_STORE_PATH_STYLE ? env.QLX_STORE_PATH_STYLE !== '0' : !!endpoint || bucket.includes('.');
  const problem = !bucket ? `no bucket: no STUDIOSHARE_STORE_${head.slice(18, -1)}_BUCKET (or QLX_STORE_BUCKET)` : null;
  // title: how the UI names this place (SAVE AS, OPEN SHOW, AUTOSAVE): QLX_STORE_LABEL, else the store name.
  const title = String(env.QLX_STORE_LABEL || '').trim().slice(0, 40) || name;
  return { name, title, bucket, prefix: String(prefix || '').replace(/^\/+|\/+$/g, ''), region: region || 'us-east-1', endpoint, pathStyle, vars, url, problem };
}

// ---- SigV4 ----

// Sign one S3 request. Returns the headers to send (Authorization, x-amz-date, x-amz-content-sha256, token).
export function signS3({ method, url, headers = {}, body = '', region, credentials, date = new Date(), service = 's3' }) {
  const u = new URL(url);
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, ''), day = amzDate.slice(0, 8);
  const payload = headers['x-amz-content-sha256'] || sha256(body);
  const h = { ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()])), host: u.host, 'x-amz-date': amzDate, 'x-amz-content-sha256': payload };
  if (credentials.sessionToken) h['x-amz-security-token'] = credentials.sessionToken;
  const names = Object.keys(h).sort();
  const query = [...u.searchParams].map(([k, v]) => [enc(k), enc(v)]).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : 1)).map(([k, v]) => `${k}=${v}`).join('&');
  const canonical = [method, encPath(decodeURIComponent(u.pathname)) || '/', query, names.map(n => `${n}:${h[n]}\n`).join(''), names.join(';'), payload].join('\n');
  const scope = `${day}/${region}/${service}/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), service), 'aws4_request');
  const signature = crypto.createHmac('sha256', key).update(toSign).digest('hex');
  const { host, ...send } = h;
  return { ...send, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(';')}, Signature=${signature}` };
}

// ---- credentials (the default AWS chain, in brief) ----

const timed = ms => AbortSignal.timeout(ms);

// An INI file as { section: { key: value } }. ~/.aws/config names sections "profile x" (except default).
export function parseIni(text) {
  const out = {}; let cur = null;
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.replace(/^\s*[#;].*$/, '').trim();
    if (!line) continue;
    const sec = line.match(/^\[\s*(.+?)\s*\]$/);
    if (sec) { cur = out[sec[1]] ||= {}; continue; }
    const kv = line.match(/^([^=]+?)\s*=\s*(.*)$/);
    if (kv && cur) cur[kv[1].toLowerCase()] = kv[2];
  }
  return out;
}

// The shared-file profile: static keys (credentials or config file), else credential_process (a command that prints
// { AccessKeyId, SecretAccessKey, SessionToken, Expiration }, as saml2aws, gimme-aws-creds and similar tools give).
export async function profileCredentials(env = process.env, profile = env.AWS_PROFILE || 'default', { run = cmd => new Promise((ok, no) => exec(cmd, { timeout: 30_000, maxBuffer: 1 << 20 }, (e, out) => (e ? no(e) : ok(out)))) } = {}) {
  const home = env.HOME || env.USERPROFILE || os.homedir();
  const read = f => { try { return parseIni(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
  const creds = read(env.AWS_SHARED_CREDENTIALS_FILE || path.join(home, '.aws', 'credentials'))[profile] || {};
  const cfgFile = read(env.AWS_CONFIG_FILE || path.join(home, '.aws', 'config'));
  const conf = cfgFile[profile === 'default' ? 'default' : `profile ${profile}`] || cfgFile[profile] || {};
  const p = { ...conf, ...creds };
  if (p.aws_access_key_id && p.aws_secret_access_key) return { accessKeyId: p.aws_access_key_id, secretAccessKey: p.aws_secret_access_key, sessionToken: p.aws_session_token || null, expires: Infinity, region: conf.region || null };
  if (p.credential_process) {
    const j = JSON.parse(await run(p.credential_process));
    if (!j.AccessKeyId || !j.SecretAccessKey) throw new Error(`credential_process for profile ${profile}: no keys`);
    return { accessKeyId: j.AccessKeyId, secretAccessKey: j.SecretAccessKey, sessionToken: j.SessionToken || null, expires: j.Expiration ? Date.parse(j.Expiration) : Infinity, region: conf.region || null };
  }
  return null;
}

export function credentialChain(env = process.env, { fetch: f = fetch, region = 'us-east-1', profile = null, run } = {}) {
  let cached = null, source = null;
  const shared = ['shared file', async () => profileCredentials(env, profile || env.AWS_PROFILE || 'default', run ? { run } : {})];
  const sources = profile ? [shared] : [
    ['environment', async () => env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY
      ? { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY, sessionToken: env.AWS_SESSION_TOKEN || null, expires: Infinity } : null],
    shared,
    ['web identity', async () => {
      if (!env.AWS_WEB_IDENTITY_TOKEN_FILE || !env.AWS_ROLE_ARN) return null;
      const token = fs.readFileSync(env.AWS_WEB_IDENTITY_TOKEN_FILE, 'utf8').trim();
      const q = new URLSearchParams({ Action: 'AssumeRoleWithWebIdentity', Version: '2011-06-15', RoleArn: env.AWS_ROLE_ARN, RoleSessionName: env.AWS_ROLE_SESSION_NAME || `qlx-${Date.now()}`, WebIdentityToken: token });
      const r = await f(`https://sts.${env.AWS_REGION || env.AWS_DEFAULT_REGION || region}.amazonaws.com/`, { method: 'POST', body: q.toString(), headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: timed(5000) });
      const x = await r.text();
      if (!r.ok) throw Object.assign(new Error(`STS ${r.status} ${tag(x, 'Code') || ''}`.trim()), { code: tag(x, 'Code') });
      return { accessKeyId: tag(x, 'AccessKeyId'), secretAccessKey: tag(x, 'SecretAccessKey'), sessionToken: tag(x, 'SessionToken'), expires: Date.parse(tag(x, 'Expiration')) };
    }],
    ['container', async () => {
      const rel = env.AWS_CONTAINER_CREDENTIALS_RELATIVE_URI, full = env.AWS_CONTAINER_CREDENTIALS_FULL_URI;
      if (!rel && !full) return null;
      const auth = env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE ? fs.readFileSync(env.AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE, 'utf8').trim() : env.AWS_CONTAINER_AUTHORIZATION_TOKEN;
      const r = await f(rel ? `http://169.254.170.2${rel}` : full, { headers: auth ? { authorization: auth } : {}, signal: timed(3000) });
      if (!r.ok) throw new Error(`container credentials ${r.status}`);
      const j = await r.json();
      return { accessKeyId: j.AccessKeyId, secretAccessKey: j.SecretAccessKey, sessionToken: j.Token || null, expires: j.Expiration ? Date.parse(j.Expiration) : Infinity };
    }],
    ['instance metadata', async () => {
      if (String(env.AWS_EC2_METADATA_DISABLED).toLowerCase() === 'true') return null;
      const base = 'http://169.254.169.254/latest';
      let tok;
      try { tok = await (await f(`${base}/api/token`, { method: 'PUT', headers: { 'x-aws-ec2-metadata-token-ttl-seconds': '21600' }, signal: timed(1000) })).text(); } catch { return null; }
      const h = { 'x-aws-ec2-metadata-token': tok };
      const role = (await (await f(`${base}/meta-data/iam/security-credentials/`, { headers: h, signal: timed(1000) })).text()).split('\n')[0].trim();
      if (!role) return null;
      const j = await (await f(`${base}/meta-data/iam/security-credentials/${role}`, { headers: h, signal: timed(1000) })).json();
      return { accessKeyId: j.AccessKeyId, secretAccessKey: j.SecretAccessKey, sessionToken: j.Token || null, expires: j.Expiration ? Date.parse(j.Expiration) : Infinity };
    }],
  ];
  return {
    get source() { return source; },
    async get() {
      if (cached && cached.expires - Date.now() > 5 * 60_000) return cached;
      for (const [name, load] of sources) {
        const c = await load();
        if (c?.accessKeyId && c.secretAccessKey) { cached = c; source = name; return c; }
      }
      throw Object.assign(new Error(profile ? `no AWS credentials for profile ${profile}` : 'no AWS credentials (environment, shared files, web identity, container or instance metadata)'), { code: 'NoCredentials' });
    },
  };
}

// ---- S3 client: list, get, put, delete ----

export class S3Store {
  constructor({ bucket, region = 'us-east-1', endpoint = '', pathStyle = false, credentials, fetch: f = fetch, timeoutMs = 30_000 }) {
    Object.assign(this, { bucket, region, endpoint, pathStyle, credentials, fetch: f, timeoutMs });
  }
  url(key = '', query = '') {
    const k = encPath(key), q = query ? `?${query}` : '';
    if (this.endpoint) return `${this.endpoint}/${this.bucket}/${k}${q}`;
    const host = `s3.${this.region}.amazonaws.com`;
    return this.pathStyle ? `https://${host}/${this.bucket}/${k}${q}` : `https://${this.bucket}.${host}/${k}${q}`;
  }
  async request(method, key, { query = '', body, headers = {} } = {}, retried = false) {
    const credentials = await this.credentials.get();
    const url = this.url(key, query), data = body ?? '';
    const signed = signS3({ method, url, headers, body: data, region: this.region, credentials });
    const r = await this.fetch(url, { method, headers: signed, body: method === 'PUT' ? data : undefined, redirect: 'manual', signal: timed(this.timeoutMs) });
    // A bucket in another region than AWS_REGION: S3 says which, once.
    const other = r.headers.get('x-amz-bucket-region');
    if (!retried && other && other !== this.region && [301, 307, 400].includes(r.status)) { this.region = other; await r.arrayBuffer().catch(() => {}); return this.request(method, key, { query, body, headers }, true); }
    if (r.ok || (method === 'DELETE' && r.status === 404)) return r;
    const x = await r.text().catch(() => '');
    const code = tag(x, 'Code') || (r.status === 403 ? 'AccessDenied' : r.status === 404 ? 'NoSuchKey' : `HTTP${r.status}`);
    throw Object.assign(new Error(`${method} ${key || '/'}: ${r.status} ${code}`), { code, status: r.status });
  }
  async list(prefix) {
    const out = [];
    let token = null;
    do {
      const q = new URLSearchParams({ 'list-type': '2', prefix });
      if (token) q.set('continuation-token', token);
      const x = await (await this.request('GET', '', { query: q.toString() })).text();
      for (const [, c] of x.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)) out.push({ key: tag(c, 'Key'), size: Number(tag(c, 'Size')), modified: Date.parse(tag(c, 'LastModified')) });
      token = tag(x, 'IsTruncated') === 'true' ? tag(x, 'NextContinuationToken') : null;
    } while (token);
    return out;
  }
  async get(key) { return Buffer.from(await (await this.request('GET', key)).arrayBuffer()); }
  async put(key, body) { await (await this.request('PUT', key, { body, headers: { 'content-type': key.endsWith('.json') ? 'application/json' : 'application/octet-stream' } })).arrayBuffer(); }
  async del(key) { await (await this.request('DELETE', key)).arrayBuffer(); }
}

// ---- the data folder, mirrored ----

// Never stored: temp files mid-write, the HTTPS certificates (Launch serves HTTPS itself; a key stays on the box), and
// the remote locations' config and sign-in tokens (locations.json, .locations/: src/look/locations.js).
const SKIP = rel => /\.tmp$/.test(rel) || /(^|\/)(tls|\.locations)(\/|$)/.test(rel) || /(^|\/)locations\.json$/.test(rel);

function walk(dir, rel = '', out = new Map()) {
  let entries = [];
  try { entries = fs.readdirSync(path.join(dir, rel), { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (SKIP(r)) continue;
    if (e.isDirectory()) walk(dir, r, out);
    else if (e.isFile()) { try { const s = fs.statSync(path.join(dir, r)); out.set(r, { size: s.size, mtimeMs: s.mtimeMs }); } catch {} }
  }
  return out;
}

export class DirStore {
  // client: an S3Store (or anything with list/get/put/del). dir: the --data folder. prefix: the key prefix for it.
  constructor({ client, dir, prefix = '', label = 'store', title = null, log = console.log, warn = console.warn, intervalMs = 2000, maxBackoffMs = 60_000 }) {
    Object.assign(this, { client, dir: path.resolve(dir), prefix: prefix ? `${prefix.replace(/\/+$/, '')}/` : '', label, title: title || label, log, warn, intervalMs, maxBackoffMs });
    this.mode = client ? 'starting' : 'local-only';
    this.index = new Map();        // rel -> { size, mtimeMs } as last stored
    this.lastSync = null; this.error = null; this.failures = 0; this.nextTry = 0; this.timer = null; this.busy = null;
    this.restored = 0;
  }
  offline(why) { this.mode = 'local-only'; this.error = why; this.warn(`${this.label}: ${why}. Running local-only: nothing is restored or saved to the bucket.`); }
  // Before the show loads: the bucket's copies into the folder. Never throws.
  async restore() {
    if (!this.client) return { ok: false };
    fs.mkdirSync(this.dir, { recursive: true });
    let objects;
    for (let attempt = 1; ; attempt++) {
      try { objects = await this.client.list(this.prefix); break; }
      catch (e) {
        const final = ['AccessDenied', 'NoSuchBucket', 'NoCredentials', 'InvalidAccessKeyId', 'SignatureDoesNotMatch', 'AllAccessDisabled'].includes(e.code) || attempt >= 3;
        if (final) { this.offline(`can't read ${this.where()} (${e.code || e.message})`); return { ok: false }; }
        await new Promise(r => setTimeout(r, 1000 * attempt));
      }
    }
    let n = 0;
    try {
      for (const o of objects) {
        const rel = o.key.slice(this.prefix.length);
        if (!rel || rel.endsWith('/') || SKIP(rel) || rel.split('/').some(p => p === '..' || p === '.' || p === '')) continue;
        const file = path.join(this.dir, ...rel.split('/'));
        const st = fs.statSync(file, { throwIfNoEntry: false });
        const same = st && st.size === o.size && Math.abs(st.mtimeMs - o.modified) <= 1000;
        const localNewer = st && st.mtimeMs > o.modified + 1000;
        if (!same && !localNewer) {
          const body = await this.client.get(o.key);
          fs.mkdirSync(path.dirname(file), { recursive: true });
          const tmp = `${file}.${process.pid}.tmp`;
          fs.writeFileSync(tmp, body); fs.renameSync(tmp, file);
          if (Number.isFinite(o.modified)) fs.utimesSync(file, new Date(), new Date(o.modified));
          n++;
        }
        // A local file newer than the bucket's copy stays, and is uploaded by the first check.
        if (!localNewer) { const now = fs.statSync(file); this.index.set(rel, { size: now.size, mtimeMs: now.mtimeMs }); }
      }
    } catch (e) { this.offline(`restore from ${this.where()} stopped (${e.code || e.message})`); return { ok: false }; }
    this.restored = n; this.mode = 'sync'; this.lastSync = new Date().toISOString();
    this.log(`${this.label}: ${objects.length ? `restored ${n} of ${objects.length} file${objects.length === 1 ? '' : 's'} from ${this.where()}` : `${this.where()} is empty, saving there from now on`}`);
    return { ok: true, objects: objects.length, restored: n };
  }
  where() { return `s3://${this.client?.bucket ?? '?'}/${this.prefix}`; }
  start() { if (this.mode === 'sync' && !this.timer) { this.timer = setInterval(() => { this.sync().catch(() => {}); }, this.intervalMs); this.timer.unref?.(); } return this; }
  stop() { clearInterval(this.timer); this.timer = null; }
  // One pass: upload what changed, delete what went. Runs one at a time; a failed file waits for the next pass.
  sync({ force = false } = {}) {
    if (this.mode !== 'sync') return Promise.resolve();
    if (this.busy) return this.busy;
    if (!force && Date.now() < this.nextTry) return Promise.resolve();
    this.busy = this.pass().finally(() => { this.busy = null; });
    return this.busy;
  }
  pending() {
    const now = walk(this.dir), changes = [];
    for (const [rel, s] of now) { const o = this.index.get(rel); if (!o || o.size !== s.size || o.mtimeMs !== s.mtimeMs) changes.push(['put', rel, s]); }
    for (const rel of this.index.keys()) if (!now.has(rel)) changes.push(['del', rel]);
    return changes;
  }
  async pass() {
    const changes = this.pending();
    if (!changes.length) return;
    try {
      for (const [op, rel, s] of changes) {
        if (op === 'put') {
          let body;
          try { body = fs.readFileSync(path.join(this.dir, ...rel.split('/'))); } catch { continue; }   // gone since the check
          await this.client.put(this.prefix + rel, body);
          this.index.set(rel, s);
        } else { await this.client.del(this.prefix + rel); this.index.delete(rel); }
      }
      if (this.failures) this.log(`${this.label}: saving to ${this.where()} again`);
      this.failures = 0; this.error = null; this.nextTry = 0; this.lastSync = new Date().toISOString();
    } catch (e) {
      const msg = e.code || e.message;
      if (msg !== this.error) this.warn(`${this.label}: not saved to ${this.where()} (${msg}); trying again`);
      this.error = msg; this.failures++;
      this.nextTry = Date.now() + Math.min(this.maxBackoffMs, this.intervalMs * 2 ** Math.min(this.failures, 10));
    }
  }
  // On stop: a last pass, at most ms.
  async flush(ms = 5000) {
    this.stop();
    if (this.mode !== 'sync') return;
    let t;
    await Promise.race([(async () => { await this.busy; await this.sync({ force: true }); })(), new Promise(r => { t = setTimeout(r, ms); })]);
    clearTimeout(t);
  }
  status() {
    return { store: this.label, title: this.title, mode: this.mode, bucket: this.client?.bucket ?? null, prefix: this.prefix, lastSync: this.lastSync, pending: this.mode === 'sync' ? this.pending().length : 0, error: this.error };
  }
}

// The store for a --data folder from the environment, or null without QLX_STORE. Missing variables give a store in
// local-only mode (logged once), never an error. Keys go under <prefix>/<data folder name>/ (/data/kgo -> kgo/).
export function storeFromEnv(env, dir, { log = console.log, warn = console.warn, fetch: f = fetch } = {}) {
  const c = storeConfig(env);
  if (!c) return null;
  const label = `store ${c.name}`;
  if (!dir) { warn(`${label}: QLX_STORE needs --data. Store off.`); return null; }
  log(`${label}: variables ${c.vars.length ? c.vars.join(', ') : 'none'}${c.url ? ` · URL ${c.url}` : ''}`);
  if (c.problem) { const s = new DirStore({ client: null, dir, label, title: c.title, log, warn }); s.offline(c.problem); return s; }
  const credentials = credentialChain(env, { fetch: f, region: c.region });
  const client = new S3Store({ bucket: c.bucket, region: c.region, endpoint: c.endpoint, pathStyle: c.pathStyle, credentials, fetch: f });
  const prefix = [c.prefix, path.basename(path.resolve(dir))].filter(Boolean).join('/');
  log(`${label}: s3://${c.bucket}/${prefix}/ (region ${c.region}${c.endpoint ? `, endpoint ${c.endpoint}` : ''})`);
  return new DirStore({ client, dir, prefix, label, title: c.title, log, warn });
}
