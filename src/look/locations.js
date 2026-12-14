// QLX locations: remote places SAVE AS and OPEN can use for show files, beside the station's own folder. Node
// built-ins only (no SDKs), as src/look/store.js.
//
// Kinds:
//   folder    a folder on this computer: a mapped network share (SMB/NFS path), or a desktop sync client's folder
//             (Google Drive for desktop, OneDrive, Dropbox). The sync client does the upload, sign-in and offline
//             copy; QLX only reads and writes files. Sync folders on this computer are found by detectSyncFolders().
//   s3        an S3 or S3-compatible bucket and prefix (SigV4 from store.js). The remote store (QLX_STORE) is not
//             listed here: the station's shows folder already lives in it (TOOLS > SHOW FILE).
//   gdrive    Google Drive API v3. Two ways in:
//             - a person's account: OAuth device flow (code shown in SETUP, entered on any phone or computer), scope
//               drive.file (QLX sees only files it made), folder "QLX" in My Drive. Needs clientId + clientSecret.
//             - a service account: keyFile (the JSON key, a file on this machine; never in locations.json, the show or
//               the repo) + folderId. No sign-in. A service account has no Drive storage of its own, so folderId is a
//               folder in a Shared Drive the account is a member of (Content manager); a My Drive folder shared with
//               it can be listed and read, but new files there fail (no storage quota). Scope: drive (it sees only
//               what is shared with it), or "scope" in the entry.
//   onedrive  Microsoft Graph, scope Files.ReadWrite.AppFolder (Apps/<app name>) or Files.ReadWrite + a folder.
//             Sign-in: OAuth device flow. Personal and work/school accounts; a work tenant may need admin consent.
//   dropbox   Dropbox API v2, an "App folder" app (Apps/<app name>). Sign-in: OAuth with PKCE and no redirect: SETUP
//             shows a link, Dropbox shows a code, the code is pasted back into SETUP.
//
// Config (never in the repo): <data folder>/locations.json, or QLX_LOCATIONS_FILE, plus QLX_LOCATIONS (JSON). A
// value "env:NAME" is read from that environment variable, so a config file can be kept without secrets.
//   { "detect": true,
//     "locations": [
//       { "id": "share", "kind": "folder", "label": "SHOW SHARE", "path": "\\\\server\\lighting\\qlx" },
//       { "id": "net", "kind": "s3", "label": "NETWORK STORE", "bucket": "…", "prefix": "qlx/shows", "region": "us-west-2",
//         "profile": "qlx", "probe": "tcp://host.example:443" },
//       { "id": "gdrive", "kind": "gdrive", "clientId": "…", "clientSecret": "env:QLX_GDRIVE_SECRET" },
//       { "id": "team-drive", "kind": "gdrive", "keyFile": "C:\\QLX-keys\\qlx-drive.json", "folderId": "…" },
//       { "id": "onedrive", "kind": "onedrive", "clientId": "…", "tenant": "common" },
//       { "id": "dropbox", "kind": "dropbox", "appKey": "…" } ] }
// localFolder: where SAVE AS > THIS COMPUTER > FOLDER starts on this machine (a full path, or QLX_LOCAL_FOLDER;
// default: the user's Documents). A company's own path (C:\<company>\QLX) goes here, never in the repo.
// autosave: a location id (or QLX_AUTOSAVE_LOCATION); every change is also written there as "<show> (autosave)".
// syncFolder: the folder QLX uses inside each sync client's folder found here (default "QLX"; "a/b" or "a\\b" for
// a nested one), or QLX_SYNC_FOLDER. It has to be inside the sync client's folder: only that is uploaded.
// probe: the location exists only while that answers (tcp://host:port, dns:host, or an http(s) URL: any HTTP status
// counts). While it doesn't answer the location is absent everywhere: SAVE AS, OPEN, SETUP > LOCATIONS, the API and
// the log. Nothing in the app names what the probe is for.
// Sign-in tokens: <data folder>/.locations/<id>.json (mode 600), or QLX_LOCATION_<ID>_REFRESH_TOKEN. The S3 mirror
// skips locations.json and .locations/.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import dns from 'node:dns/promises';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { S3Store, credentialChain } from './store.js';

const KINDS = new Set(['folder', 's3', 'gdrive', 'onedrive', 'dropbox']);
const SUFFIX = '.qlx.json';
const timed = ms => AbortSignal.timeout(ms);
const err = (message, code) => Object.assign(new Error(message), { code: code || message });

// A show name as a file name: letters (any script), digits, space . _ - ( ), at most 64, ending .qlx.json.
export function showFileName(name) {
  const base = String(name ?? '').normalize('NFC').replace(/\.qlx\.json$|\.json$/i, '').replace(/[^\p{L}\p{N}_ .()-]+/gu, '-').replace(/\s+/g, ' ').replace(/^[\s.-]+|[\s.-]+$/g, '').slice(0, 64);
  return /[\p{L}\p{N}]/u.test(base) ? `${base}${SUFFIX}` : null;
}
const isShowFile = n => typeof n === 'string' && n.endsWith(SUFFIX) && !n.includes('/') && !n.includes('\\') && !n.startsWith('.');

// ---- config ----

const deref = (v, env) => (typeof v === 'string' && v.startsWith('env:') ? env[v.slice(4)] || '' : v);

export function locationsConfig({ env = process.env, dir = null } = {}) {
  const problems = [];
  let conf = {};
  const file = env.QLX_LOCATIONS_FILE || (dir ? path.join(dir, 'locations.json') : null);
  if (file && fs.existsSync(file)) {
    try { conf = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { problems.push(`${path.basename(file)}: ${e.message}`); }
  }
  let list = Array.isArray(conf) ? conf : Array.isArray(conf.locations) ? conf.locations : [];
  if (env.QLX_LOCATIONS) {
    try { const x = JSON.parse(env.QLX_LOCATIONS); list = [...list, ...(Array.isArray(x) ? x : x.locations || [])]; if (x.detect != null) conf.detect = x.detect; }
    catch (e) { problems.push(`QLX_LOCATIONS: ${e.message}`); }
  }
  const out = [], seen = new Set();
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const L = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, deref(v, env)]));
    const id = String(L.id || '').toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]{0,31}$/.test(id)) { problems.push(`location id ${JSON.stringify(L.id)}: a-z 0-9 _ -`); continue; }
    if (!KINDS.has(L.kind)) { problems.push(`location ${id}: kind ${JSON.stringify(L.kind)} unknown`); continue; }
    if (seen.has(id)) { problems.push(`location ${id}: listed twice`); continue; }
    seen.add(id); out.push({ ...L, id });
  }
  const detect = conf.detect ?? (env.QLX_LOCATIONS_DETECT ? env.QLX_LOCATIONS_DETECT !== '0' : true);
  const wantSub = conf.syncFolder ?? env.QLX_SYNC_FOLDER ?? null;
  if (wantSub != null && !syncFolderParts(wantSub)) problems.push(`syncFolder ${JSON.stringify(wantSub)}: 1 to 4 folder names, no drive or ..`);
  const syncFolder = wantSub != null && syncFolderParts(wantSub) ? String(wantSub).trim() : SYNC_FOLDER_DEFAULT;
  // localFolder: where SAVE AS > THIS COMPUTER > FOLDER starts on this machine (a full path; default: Documents).
  const wantLocal = conf.localFolder ?? env.QLX_LOCAL_FOLDER ?? null;
  if (wantLocal != null && !localFolderOk(wantLocal)) problems.push(`localFolder ${JSON.stringify(wantLocal)}: a full folder path`);
  const localFolder = wantLocal != null && localFolderOk(wantLocal) ? String(wantLocal).trim() : null;
  // autosave: a location id; every change is also written there as "<show> (autosave).qlx.json".
  const wantAuto = conf.autosave ?? env.QLX_AUTOSAVE_LOCATION ?? null;
  const autosave = wantAuto != null && /^[a-z0-9][a-z0-9_-]{0,31}$/.test(String(wantAuto).toLowerCase()) ? String(wantAuto).toLowerCase() : null;
  if (wantAuto != null && !autosave) problems.push(`autosave ${JSON.stringify(wantAuto)}: a location id`);
  return { file, locations: out, detect: !!detect, syncFolder, localFolder, autosave, problems, fromEnv: new Set(env.QLX_LOCATIONS ? out.map(l => l.id).filter(id => !(Array.isArray(conf) ? conf : conf.locations || []).some(x => String(x?.id || '').toLowerCase() === id)) : []) };
}

// ---- the app's own sign-in clients (a build's, never the repo's) ----
// So a person only presses CONNECT: QLX ships with its own Google OAuth client (TVs and Limited Input, drive.file).
// Read from, first found: QLX_GDRIVE_CLIENT_ID + QLX_GDRIVE_CLIENT_SECRET; the file QLX_OAUTH_CLIENTS names; or
// config/oauth-clients.json in the app folder ({ "gdrive": { "clientId": "…", "clientSecret": "…" } }), which the build
// writes and git ignores. For an installed app Google does not treat the client secret as secret. A location's own
// clientId (ADVANCED) wins over this. Never sent to a panel: the panel only learns that one exists.
export const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export function builtinClients({ env = process.env, root = APP_ROOT, warn = () => {} } = {}) {
  const out = {};
  const ok = c => c && typeof c.clientId === 'string' && c.clientId.trim() && typeof c.clientSecret === 'string' && c.clientSecret.trim();
  if (env.QLX_GDRIVE_CLIENT_ID && env.QLX_GDRIVE_CLIENT_SECRET) out.gdrive = { clientId: env.QLX_GDRIVE_CLIENT_ID.trim(), clientSecret: env.QLX_GDRIVE_CLIENT_SECRET.trim(), from: 'env' };
  const file = env.QLX_OAUTH_CLIENTS || (root ? path.join(root, 'config', 'oauth-clients.json') : null);
  if (!out.gdrive && file && fs.existsSync(file)) {
    try {
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (ok(j.gdrive)) out.gdrive = { clientId: j.gdrive.clientId.trim(), clientSecret: j.gdrive.clientSecret.trim(), from: 'file' };
      else if (j.gdrive) warn(`locations: ${path.basename(file)}: gdrive needs clientId and clientSecret`);
    } catch (e) { warn(`locations: ${path.basename(file)}: ${e.message}`); }
  }
  return out;
}

// ---- desktop sync folders on this computer ----

export const SYNC_FOLDER_DEFAULT = 'QLX';
// A full folder path on this machine (Windows C:\… or \\server\share\…, or /… elsewhere), no .. parts.
export function localFolderOk(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 260 || /[\u0000-\u001f<>"|?*]/.test(s.replace(/^[a-z]:/i, ''))) return false;
  if (!(/^[a-z]:[\\/]/i.test(s) || /^\\\\[^\\/]+[\\/][^\\/]+/.test(s) || s.startsWith('/'))) return false;
  return !s.split(/[\\/]+/).some(x => x === '..');
}
// The folder inside each sync root: 1 to 4 names, / or \ between them, no drive, no .. , nothing Windows refuses.
// Returns the names, or null when the text can't be used.
export function syncFolderParts(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s.length > 200 || /^[a-z]:|^[\\/]/i.test(s)) return null;
  const parts = s.split(/[\\/]+/).map(x => x.trim()).filter(Boolean);
  if (!parts.length || parts.length > 4) return null;
  for (const x of parts) if (x === '.' || x === '..' || x.length > 64 || /[<>:"|?*\u0000-\u001f]/.test(x) || /[. ]$/.test(x)) return null;
  return parts;
}

// { id, kind: 'folder', sync, label, root, path }: root is the sync client's folder, path its QLX subfolder.
export function detectSyncFolders({ env = process.env, platform = process.platform, home = env.HOME || env.USERPROFILE || os.homedir(), exists = p => fs.existsSync(p), readFile = p => fs.readFileSync(p, 'utf8'), readdir = p => fs.readdirSync(p), sub = SYNC_FOLDER_DEFAULT } = {}) {
  const P = platform === 'win32' ? path.win32 : path.posix;
  const subParts = syncFolderParts(sub) || [SYNC_FOLDER_DEFAULT];
  const found = [], roots = new Set();
  const add = (sync, label, root) => {
    if (!root || roots.has(root) || !exists(root)) return;
    roots.add(root);
    const n = found.filter(f => f.sync === sync).length;
    found.push({ id: `${sync}-sync${n ? `-${n + 1}` : ''}`, kind: 'folder', sync, label, root, path: P.join(root, ...subParts) });
  };
  const cloud = platform === 'darwin' ? (() => { try { return readdir(P.join(home, 'Library', 'CloudStorage')); } catch { return []; } })() : [];
  const acct = n => n.replace(/^[^-]+-?/, '').toUpperCase();
  // Google Drive for desktop: macOS ~/Library/CloudStorage/GoogleDrive-<account>/My Drive; Windows a drive letter
  // (G: by default) with "My Drive"; older clients ~/Google Drive.
  for (const n of cloud.filter(n => /^GoogleDrive/i.test(n))) add('gdrive', `GOOGLE DRIVE${acct(n) ? ` · ${acct(n)}` : ''}`, P.join(home, 'Library', 'CloudStorage', n, 'My Drive'));
  if (platform === 'win32') for (const l of 'GDEFHIJKLMNOPQRSTUVWXYZ') add('gdrive', 'GOOGLE DRIVE', `${l}:\\My Drive`);
  add('gdrive', 'GOOGLE DRIVE', P.join(home, 'Google Drive'));
  // OneDrive: Windows sets OneDriveCommercial / OneDriveConsumer / OneDrive; macOS ~/Library/CloudStorage/OneDrive-*.
  if (platform === 'win32') {
    add('onedrive', 'ONEDRIVE · WORK', env.OneDriveCommercial || env.ONEDRIVECOMMERCIAL);
    add('onedrive', 'ONEDRIVE', env.OneDriveConsumer || env.ONEDRIVECONSUMER);
    add('onedrive', 'ONEDRIVE', env.OneDrive || env.ONEDRIVE);
  }
  for (const n of cloud.filter(n => /^OneDrive/i.test(n))) add('onedrive', `ONEDRIVE${acct(n) ? ` · ${acct(n)}` : ''}`, P.join(home, 'Library', 'CloudStorage', n));
  // Dropbox: info.json names the folders (personal, business).
  const infos = platform === 'win32' ? [env.APPDATA, env.LOCALAPPDATA].filter(Boolean).map(d => P.join(d, 'Dropbox', 'info.json')) : [P.join(home, '.dropbox', 'info.json')];
  for (const f of infos) {
    let j = null; try { j = JSON.parse(readFile(f)); } catch {}
    if (j?.personal?.path) add('dropbox', 'DROPBOX', j.personal.path);
    if (j?.business?.path) add('dropbox', 'DROPBOX · WORK', j.business.path);
  }
  for (const n of cloud.filter(n => /^Dropbox/i.test(n))) add('dropbox', 'DROPBOX', P.join(home, 'Library', 'CloudStorage', n));
  return found;
}

// ---- reachability probe ----

export async function probe(spec, { fetch: f = fetch, timeoutMs = 2500 } = {}) {
  const s = String(spec || '').trim();
  if (!s) return true;
  try {
    if (/^tcp:\/\//i.test(s)) {
      const u = new URL(s.replace(/^tcp:/i, 'http:'));
      return await new Promise(ok => {
        const sock = net.connect({ host: u.hostname, port: Number(u.port) || 443 });
        const done = v => { sock.destroy(); ok(v); };
        sock.setTimeout(timeoutMs, () => done(false));
        sock.once('connect', () => done(true)); sock.once('error', () => done(false));
      });
    }
    if (/^dns:/i.test(s)) { await dns.lookup(s.slice(4).replace(/^\/\//, '')); return true; }
    if (/^https?:\/\//i.test(s)) { const r = await f(s, { method: 'HEAD', redirect: 'manual', signal: timed(timeoutMs) }); await r.arrayBuffer().catch(() => {}); return true; }
  } catch { return false; }
  return false;
}

// ---- backends: list() -> [{ name, size, modified }], read(name) -> Buffer, write(name, Buffer) ----

// The reason an API gave for an error, as a short word (never the HTTP number again, never its long message).
// Google: error.details[].reason (SERVICE_DISABLED…) or error.errors[0].reason (insufficientPermissions…), else
// error.status; Microsoft Graph: error.code (accessDenied…); Dropbox: error_summary; OAuth: error.
export function apiReason(j) {
  const e = j?.error;
  if (!j) return '';
  const pick = [
    ...(Array.isArray(e?.details) ? e.details.map(d => d?.reason) : []),
    ...(Array.isArray(e?.errors) ? e.errors.map(d => d?.reason) : []),
    typeof e?.code === 'string' ? e.code : null, e?.status, j.error_summary, typeof e === 'string' ? e : null];
  const r = pick.find(v => typeof v === 'string' && /^[\w./:-]{2,80}$/.test(v.trim()));
  return r ? r.trim().replace(/[/.]+$/, '') : '';
}
// What to do about the common ones, in the panel's words.
const API_HINTS = {
  SERVICE_DISABLED: 'TURN ON THE GOOGLE DRIVE API IN THE CLOUD PROJECT',
  accessNotConfigured: 'TURN ON THE GOOGLE DRIVE API IN THE CLOUD PROJECT',
  ACCESS_TOKEN_SCOPE_INSUFFICIENT: 'SIGN-IN LACKS DRIVE ACCESS: DISCONNECT, CONNECT',
  insufficientPermissions: 'SIGN-IN LACKS DRIVE ACCESS: DISCONNECT, CONNECT',
  appNotAuthorizedToFile: 'NOT A FILE QLX MADE',
  storageQuotaExceeded: 'DRIVE IS FULL',
  insufficientFilePermissions: 'NO WRITE ACCESS TO THAT FOLDER',
};

class FolderBackend {
  constructor({ path: dir, root = null }) { this.dir = dir; this.root = root; }
  where() { return this.dir; }
  ready() { return fs.existsSync(this.root || this.dir) ? null : 'NOT FOUND'; }
  async list() {
    let names = [];
    try { names = fs.readdirSync(this.dir); } catch (e) { if (e.code === 'ENOENT' && this.root) return []; throw e; }
    return names.filter(isShowFile).map(name => { const s = fs.statSync(path.join(this.dir, name)); return { name, size: s.size, modified: s.mtime.toISOString() }; });
  }
  async read(name) { return fs.readFileSync(path.join(this.dir, name)); }
  async write(name, body) {
    if (this.root) fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, name), tmp = path.join(this.dir, `.${name}.${process.pid}.tmp`);
    fs.writeFileSync(tmp, body); fs.renameSync(tmp, file);
  }
}

class S3Backend {
  constructor(L, { env, fetch: f }) {
    const credentials = L.accessKeyId && L.secretAccessKey
      ? { get: async () => ({ accessKeyId: L.accessKeyId, secretAccessKey: L.secretAccessKey, sessionToken: L.sessionToken || null }) }
      : credentialChain(env, { fetch: f, region: L.region || 'us-east-1', profile: L.profile || null });
    const endpoint = String(L.endpoint || '').replace(/\/+$/, '');
    this.client = new S3Store({ bucket: L.bucket, region: L.region || env.AWS_REGION || 'us-east-1', endpoint, pathStyle: L.pathStyle ?? (!!endpoint || String(L.bucket).includes('.')), credentials, fetch: f });
    this.prefix = String(L.prefix || '').replace(/^\/+|\/+$/g, '');
    this.p = this.prefix ? `${this.prefix}/` : '';
  }
  where() { return `s3://${this.client.bucket}/${this.p}`; }
  ready() { return this.client.bucket ? null : 'NO BUCKET'; }
  async list() {
    return (await this.client.list(this.p)).map(o => ({ name: o.key.slice(this.p.length), size: o.size, modified: new Date(o.modified).toISOString() })).filter(o => isShowFile(o.name));
  }
  async read(name) { return this.client.get(this.p + name); }
  async write(name, body) { return this.client.put(this.p + name, body); }
}

// OAuth: tokens kept in a file (refresh token + extras); access token refreshed when it is near expiry.
class OAuthBackend {
  constructor(L, { env, fetch: f, tokenDir, log }) {
    Object.assign(this, { L, env, fetch: f, tokenDir, log });
    this.tokenFile = tokenDir ? path.join(tokenDir, `${L.id}.json`) : null;
    this.tokens = this.loadTokens();
    this.auth = null;        // a sign-in in progress: { mode, url, code, expiresAt, message }
    this.poller = null;
  }
  loadTokens() {
    const fromEnv = this.env[`QLX_LOCATION_${this.L.id.toUpperCase().replace(/-/g, '_')}_REFRESH_TOKEN`];
    let t = {};
    if (this.tokenFile) { try { t = JSON.parse(fs.readFileSync(this.tokenFile, 'utf8')); } catch {} }
    if (fromEnv && !t.refresh) t = { refresh: fromEnv };
    return t;
  }
  saveTokens() {
    if (!this.tokenFile) return;
    fs.mkdirSync(path.dirname(this.tokenFile), { recursive: true, mode: 0o700 });
    const { access, expiresAt, ...keep } = this.tokens;
    const tmp = `${this.tokenFile}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(keep, null, 1), { mode: 0o600 }); fs.renameSync(tmp, this.tokenFile);
  }
  connected() { return !!this.tokens.refresh; }
  ready() { return this.missing() || (this.connected() ? null : 'NOT CONNECTED'); }
  authInfo() {
    if (this.auth?.mode && Date.now() > this.auth.expiresAt) this.auth = { state: 'expired', message: 'CODE EXPIRED' };
    return { connected: this.connected(), account: this.tokens.account || null, ...(this.auth ? { signin: this.auth } : {}) };
  }
  async post(url, params) {
    const r = await this.fetch(url, { method: 'POST', body: new URLSearchParams(params).toString(), headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, signal: timed(15_000) });
    let j = {}; try { j = await r.json(); } catch {}
    return { status: r.status, ok: r.ok, j };
  }
  gotTokens(j) {
    this.tokens = { ...this.tokens, access: j.access_token, expiresAt: Date.now() + (Number(j.expires_in) || 3600) * 1000, ...(j.refresh_token ? { refresh: j.refresh_token } : {}) };
    this.saveTokens();
  }
  async accessToken(force = false) {
    if (!force && this.tokens.access && this.tokens.expiresAt - Date.now() > 60_000) return this.tokens.access;
    if (!this.tokens.refresh) throw err('NOT CONNECTED');
    const r = await this.post(this.tokenUrl(), this.refreshParams());
    if (!r.ok || !r.j.access_token) {
      const code = r.j.error || `HTTP${r.status}`;
      if (code === 'invalid_grant') { this.tokens = {}; this.saveTokens(); throw err('SIGN-IN EXPIRED: CONNECT AGAIN', 'invalid_grant'); }
      throw err(`TOKEN ${code}`.toUpperCase(), code);
    }
    this.gotTokens(r.j);
    return this.tokens.access;
  }
  // A request with the bearer token; on 401 the token is refreshed once.
  async api(url, init = {}, retry = true) {
    const tok = await this.accessToken();
    const r = await this.fetch(url, { ...init, headers: { ...(init.headers || {}), authorization: `Bearer ${tok}` }, signal: timed(60_000) });
    if (r.status === 401 && retry) { await r.arrayBuffer().catch(() => {}); await this.accessToken(true); return this.api(url, init, false); }
    return r;
  }
  async fail(r, what) {
    const x = await r.text().catch(() => '');
    let j = null; try { j = JSON.parse(x); } catch {}
    const reason = apiReason(j);
    const hint = API_HINTS[reason] || API_HINTS[String(reason).toLowerCase()];
    const tail = hint ? ` ${reason}: ${hint}` : reason ? ` ${reason}` : '';
    throw err(`${what}: ${r.status}${tail}`.slice(0, 160), r.status === 404 ? 'NOT_FOUND' : r.status === 403 ? 'ACCESS_DENIED' : 'API');
  }
  // Device flow (Google, Microsoft): ask for a code, then poll the token URL in the background.
  async deviceStart(url, params, pollParams) {
    const r = await this.post(url, params);
    if (!r.ok || !r.j.device_code) throw err(`SIGN-IN NOT STARTED: ${r.j.error || r.status}`.toUpperCase());
    const j = r.j;
    this.auth = { mode: 'device', state: 'pending', url: j.verification_url || j.verification_uri, code: j.user_code, expiresAt: Date.now() + (Number(j.expires_in) || 900) * 1000 };
    let wait = Math.max(Number(this.pollMs ?? (Number(j.interval) || 5) * 1000), 10);
    const poll = async () => {
      this.poller = null;
      if (!this.auth || this.auth.mode !== 'device' || Date.now() > this.auth.expiresAt) { if (this.auth?.mode) this.auth = { state: 'expired', message: 'CODE EXPIRED' }; return; }
      let t;
      try { t = await this.post(this.tokenUrl(), { ...pollParams, device_code: j.device_code }); } catch { t = { j: { error: 'network' } }; }
      if (t.j.access_token) { this.gotTokens(t.j); await this.afterSignIn().catch(() => {}); this.auth = null; this.log?.(`location ${this.L.id}: connected`); return; }
      const e = t.j.error;
      if (e === 'slow_down') wait += 5000;
      if (e && !['authorization_pending', 'slow_down', 'network'].includes(e)) { this.auth = { state: 'error', message: `SIGN-IN ${e}`.toUpperCase() }; return; }
      this.poller = setTimeout(poll, wait); this.poller.unref?.();
    };
    this.poller = setTimeout(poll, wait); this.poller.unref?.();
    return this.authInfo();
  }
  async afterSignIn() {}
  async finish() { throw err('NOTHING TO FINISH'); }
  disconnect() { clearTimeout(this.poller); this.poller = null; this.auth = null; this.tokens = {}; this.saveTokens(); if (this.tokenFile) fs.rmSync(this.tokenFile, { force: true }); }
  stop() { clearTimeout(this.poller); this.poller = null; }
}

// A service account's JSON key (keyFile): read when first needed, only client_email, private_key and token_uri kept.
// Errors name the problem, never the file's contents.
export function readServiceAccountKey(file, { readFile = p => fs.readFileSync(p, 'utf8') } = {}) {
  let j;
  try { j = JSON.parse(readFile(file)); } catch (e) { throw err(e.code === 'ENOENT' ? 'KEY FILE NOT FOUND' : 'KEY FILE CAN\'T BE READ', 'KEY_FILE'); }
  if (j?.type !== 'service_account' || !j.client_email || !j.private_key) throw err('NOT A SERVICE ACCOUNT KEY', 'KEY_FILE');
  try { crypto.createPrivateKey(j.private_key); } catch { throw err('KEY FILE: PRIVATE KEY UNREADABLE', 'KEY_FILE'); }
  return { email: String(j.client_email), key: j.private_key, tokenUri: j.token_uri || null };
}

// The signed JWT a service account trades for an access token (RFC 7523, Google's jwt-bearer grant).
export function serviceAccountJwt({ email, key }, { scope, aud, now = Date.now() }) {
  const b64 = o => Buffer.from(JSON.stringify(o)).toString('base64url');
  const iat = Math.floor(now / 1000);
  const head = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: email, scope, aud, iat, exp: iat + 3600 })}`;
  return `${head}.${crypto.sign('RSA-SHA256', Buffer.from(head), key).toString('base64url')}`;
}

class GoogleDriveBackend extends OAuthBackend {
  constructor(L, o) {
    super(L, o);
    this.auth2 = L.authUrl || 'https://oauth2.googleapis.com';
    this.base = L.apiUrl || 'https://www.googleapis.com';
    this.folderName = L.folder || 'QLX';
    // Service account: no sign-in, no token file; the access token lives in memory only.
    this.sa = L.keyFile ? { file: L.keyFile, folderId: L.folderId || null, scope: L.scope || 'https://www.googleapis.com/auth/drive' } : null;
    // The location's own OAuth client, else the app's (builtinClients).
    const app = !L.clientId && !this.sa ? o.builtin?.gdrive || null : null;
    this.client = { id: L.clientId || app?.clientId || null, secret: L.clientId ? L.clientSecret || null : app?.clientSecret || null, builtin: !!app };
    if (this.sa) this.tokens = {};
    this.noSignin = !!this.sa;
  }
  saKey() {
    if (!this.sa.key) this.sa.key = readServiceAccountKey(this.sa.file);
    return this.sa.key;
  }
  missing() {
    if (this.sa) {
      try { this.saKey(); } catch (e) { return e.message; }
      return this.sa.folderId ? null : 'NO FOLDER ID';
    }
    return !this.client.id ? 'NO CLIENT ID' : !this.client.secret ? 'NO CLIENT SECRET' : null;
  }
  connected() { return this.sa ? !this.missing() : super.connected(); }
  authInfo() { return this.sa ? { connected: this.connected(), account: this.sa.key?.email || null, serviceAccount: true } : { ...super.authInfo(), ...(this.client.builtin ? { builtinClient: true } : {}) }; }
  where() { return this.sa ? `Google Drive: folder ${this.sa.folderId || '?'} (service account)` : `Google Drive: My Drive/${this.folderName}`; }
  tokenUrl() { return this.sa && !this.L.authUrl ? (this.saKey().tokenUri || `${this.auth2}/token`) : `${this.auth2}/token`; }
  refreshParams() { return { client_id: this.client.id, client_secret: this.client.secret, refresh_token: this.tokens.refresh, grant_type: 'refresh_token' }; }
  async accessToken(force = false) {
    if (!this.sa) return super.accessToken(force);
    if (!force && this.tokens.access && this.tokens.expiresAt - Date.now() > 60_000) return this.tokens.access;
    const k = this.saKey(), aud = this.tokenUrl();
    const r = await this.post(aud, { grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: serviceAccountJwt(k, { scope: this.sa.scope, aud }) });
    if (!r.ok || !r.j.access_token) { const code = r.j.error || `HTTP${r.status}`; throw err(`SERVICE ACCOUNT TOKEN ${code}`.toUpperCase(), code); }
    this.tokens = { access: r.j.access_token, expiresAt: Date.now() + (Number(r.j.expires_in) || 3600) * 1000 };
    return this.tokens.access;
  }
  saveTokens() { if (!this.sa) super.saveTokens(); }
  disconnect() { if (this.sa) { this.tokens = {}; return; } super.disconnect(); }
  // Shared Drive items need these on every call (harmless for My Drive).
  q(o = {}) { return new URLSearchParams({ ...o, ...(this.sa ? { supportsAllDrives: 'true' } : {}) }); }
  connect() {
    if (this.sa) throw err('SERVICE ACCOUNT: NO SIGN-IN NEEDED');
    return this.deviceStart(`${this.auth2}/device/code`, { client_id: this.client.id, scope: 'https://www.googleapis.com/auth/drive.file' },
      { client_id: this.client.id, client_secret: this.client.secret, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  }
  async json(url, init, what) { const r = await this.api(url, init); if (!r.ok) await this.fail(r, what); return r.json(); }
  async folder() {
    if (this.sa) {
      if (this.checked) return this.sa.folderId;
      const r = await this.api(`${this.base}/drive/v3/files/${encodeURIComponent(this.sa.folderId)}?${this.q({ fields: 'id,trashed,mimeType' })}`);
      if (!r.ok) await this.fail(r, 'FOLDER');
      const j = await r.json();
      if (j.trashed || j.mimeType !== 'application/vnd.google-apps.folder') throw err('FOLDER ID IS NOT A FOLDER', 'NOT_FOUND');
      this.checked = true;
      return this.sa.folderId;
    }
    if (this.tokens.folderId && this.checked) return this.tokens.folderId;
    if (this.tokens.folderId) {
      const r = await this.api(`${this.base}/drive/v3/files/${encodeURIComponent(this.tokens.folderId)}?fields=id,trashed`);
      const j = r.ok ? await r.json() : (await r.arrayBuffer().catch(() => {}), null);
      if (j && !j.trashed) { this.checked = true; return this.tokens.folderId; }
    }
    const q = `name='${this.folderName.replace(/['\\]/g, '\\$&')}' and mimeType='application/vnd.google-apps.folder' and 'root' in parents and trashed=false`;
    const found = await this.json(`${this.base}/drive/v3/files?${new URLSearchParams({ q, fields: 'files(id)', spaces: 'drive' })}`, {}, 'FOLDER');
    let id = found.files?.[0]?.id;
    if (!id) {
      id = (await this.json(`${this.base}/drive/v3/files?fields=id`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: this.folderName, mimeType: 'application/vnd.google-apps.folder', parents: ['root'] }) }, 'FOLDER')).id;
    }
    this.tokens.folderId = id; this.checked = true; this.saveTokens();
    return id;
  }
  async afterSignIn() { this.checked = false; }
  async files() {
    const parent = await this.folder(), out = [];
    let page = null;
    do {
      const q = this.q({ q: `'${parent}' in parents and trashed=false`, fields: 'nextPageToken,files(id,name,size,modifiedTime)', pageSize: '1000', spaces: 'drive',
        ...(this.sa ? { includeItemsFromAllDrives: 'true', corpora: 'allDrives' } : {}) });
      if (page) q.set('pageToken', page);
      const j = await this.json(`${this.base}/drive/v3/files?${q}`, {}, 'LIST');
      out.push(...(j.files || []));
      page = j.nextPageToken || null;
    } while (page);
    return out;
  }
  async list() { return (await this.files()).filter(f => isShowFile(f.name)).map(f => ({ name: f.name, size: Number(f.size) || 0, modified: f.modifiedTime })); }
  async read(name) {
    const f = (await this.files()).find(x => x.name === name);
    if (!f) throw err('NO SUCH FILE', 'NOT_FOUND');
    const r = await this.api(`${this.base}/drive/v3/files/${encodeURIComponent(f.id)}?${this.q({ alt: 'media' })}`);
    if (!r.ok) await this.fail(r, 'READ');
    return Buffer.from(await r.arrayBuffer());
  }
  async write(name, body) {
    const f = (await this.files()).find(x => x.name === name);
    if (f) return void await this.json(`${this.base}/upload/drive/v3/files/${encodeURIComponent(f.id)}?${this.q({ uploadType: 'media', fields: 'id' })}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body }, 'WRITE');
    const b = `qlx-${crypto.randomUUID()}`;
    const multipart = Buffer.concat([
      Buffer.from(`--${b}\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [await this.folder()], mimeType: 'application/json' })}\r\n--${b}\r\ncontent-type: application/json\r\n\r\n`),
      body, Buffer.from(`\r\n--${b}--\r\n`)]);
    await this.json(`${this.base}/upload/drive/v3/files?${this.q({ uploadType: 'multipart', fields: 'id' })}`, { method: 'POST', headers: { 'content-type': `multipart/related; boundary=${b}` }, body: multipart }, 'WRITE');
  }
}

class OneDriveBackend extends OAuthBackend {
  constructor(L, o) {
    super(L, o);
    this.login = `${L.authUrl || 'https://login.microsoftonline.com'}/${encodeURIComponent(L.tenant || 'common')}/oauth2/v2.0`;
    this.graph = `${L.apiUrl || 'https://graph.microsoft.com/v1.0'}/me/drive`;
    this.appFolder = !L.folder;
    this.segs = String(L.folder || '').split(/[\\/]+/).filter(Boolean).map(encodeURIComponent).join('/');
    this.scope = `${this.appFolder ? 'Files.ReadWrite.AppFolder' : 'Files.ReadWrite'} offline_access`;
  }
  missing() { return this.L.clientId ? null : 'NO CLIENT ID'; }
  where() { return this.appFolder ? 'OneDrive: Apps folder' : `OneDrive: ${this.L.folder}`; }
  tokenUrl() { return `${this.login}/token`; }
  refreshParams() { return { client_id: this.L.clientId, refresh_token: this.tokens.refresh, grant_type: 'refresh_token', scope: this.scope }; }
  connect() {
    return this.deviceStart(`${this.login}/devicecode`, { client_id: this.L.clientId, scope: this.scope },
      { client_id: this.L.clientId, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' });
  }
  async afterSignIn() {
    const r = await this.api(`${this.graph}?$select=owner`);
    if (r.ok) { const j = await r.json(); this.tokens.account = j.owner?.user?.displayName || null; this.saveTokens(); }
  }
  item(name) { return this.appFolder ? `${this.graph}/special/approot:/${encodeURIComponent(name)}:` : `${this.graph}/root:/${this.segs}/${encodeURIComponent(name)}:`; }
  async list() {
    let url = this.appFolder ? `${this.graph}/special/approot/children` : `${this.graph}/root:/${this.segs}:/children`;
    url += '?$select=name,size,lastModifiedDateTime,file&$top=200';
    const out = [];
    while (url) {
      const r = await this.api(url);
      if (r.status === 404) { await r.arrayBuffer().catch(() => {}); return []; }   // folder not made yet
      if (!r.ok) await this.fail(r, 'LIST');
      const j = await r.json();
      for (const x of j.value || []) if (x.file && isShowFile(x.name)) out.push({ name: x.name, size: x.size || 0, modified: x.lastModifiedDateTime });
      url = j['@odata.nextLink'] || null;
    }
    return out;
  }
  async read(name) {
    const r = await this.api(`${this.item(name)}/content`);
    if (!r.ok) await this.fail(r, 'READ');
    return Buffer.from(await r.arrayBuffer());
  }
  // Simple upload (one PUT), up to 250 MB; a folder path is made by OneDrive.
  async write(name, body) {
    const r = await this.api(`${this.item(name)}/content`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body });
    if (!r.ok) await this.fail(r, 'WRITE');
    await r.arrayBuffer().catch(() => {});
  }
}

// Dropbox's Dropbox-API-Arg header: JSON with non-ASCII as \uXXXX.
const dbxArg = o => JSON.stringify(o).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

class DropboxBackend extends OAuthBackend {
  constructor(L, o) {
    super(L, o);
    this.www = L.authUrl || 'https://www.dropbox.com';
    this.apiBase = L.apiUrl || 'https://api.dropboxapi.com';
    this.content = L.contentUrl || 'https://content.dropboxapi.com';
    this.dir = String(L.folder || '').split(/[\\/]+/).filter(Boolean).join('/');
  }
  missing() { return this.L.appKey ? null : 'NO APP KEY'; }
  where() { return `Dropbox: Apps folder${this.dir ? `/${this.dir}` : ''}`; }
  tokenUrl() { return `${this.apiBase}/oauth2/token`; }
  refreshParams() { return { client_id: this.L.appKey, refresh_token: this.tokens.refresh, grant_type: 'refresh_token' }; }
  path(name = '') { const p = [this.dir, name].filter(Boolean).join('/'); return p ? `/${p}` : ''; }
  // PKCE, no redirect: Dropbox shows the code to paste into finish().
  async connect() {
    const verifier = crypto.randomBytes(48).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const url = `${this.www}/oauth2/authorize?${new URLSearchParams({ client_id: this.L.appKey, response_type: 'code', token_access_type: 'offline', code_challenge: challenge, code_challenge_method: 'S256' })}`;
    this.auth = { mode: 'paste', state: 'pending', url, expiresAt: Date.now() + 10 * 60_000 };
    this.verifier = verifier;
    return this.authInfo();
  }
  async finish(code) {
    if (this.auth?.mode !== 'paste' || !this.verifier) throw err('CONNECT FIRST');
    const c = String(code || '').trim();
    if (!c) throw err('CODE REQUIRED');
    const r = await this.post(this.tokenUrl(), { code: c, grant_type: 'authorization_code', client_id: this.L.appKey, code_verifier: this.verifier });
    if (!r.ok || !r.j.access_token) { this.auth = { ...this.auth, message: `SIGN-IN ${r.j.error || r.status}`.toUpperCase() }; throw err(this.auth.message); }
    this.gotTokens(r.j); this.auth = null; this.verifier = null;
    const a = await this.api(`${this.apiBase}/2/users/get_current_account`, { method: 'POST' }).catch(() => null);
    if (a?.ok) { const j = await a.json(); this.tokens.account = j.email || j.name?.display_name || null; this.saveTokens(); }
    return this.authInfo();
  }
  async rpc(endpoint, args, what) {
    const r = await this.api(`${this.apiBase}/2/${endpoint}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(args) });
    if (r.status === 409) { const j = await r.json().catch(() => ({})); throw err(`${what}: ${j.error_summary || 'conflict'}`, /not_found/.test(j.error_summary || '') ? 'NOT_FOUND' : 'API'); }
    if (!r.ok) await this.fail(r, what);
    return r.json();
  }
  async list() {
    const out = [];
    let j;
    try { j = await this.rpc('files/list_folder', { path: this.path(), limit: 2000 }, 'LIST'); } catch (e) { if (e.code === 'NOT_FOUND') return []; throw e; }
    for (;;) {
      for (const x of j.entries || []) if (x['.tag'] === 'file' && isShowFile(x.name)) out.push({ name: x.name, size: x.size || 0, modified: x.server_modified });
      if (!j.has_more) break;
      j = await this.rpc('files/list_folder/continue', { cursor: j.cursor }, 'LIST');
    }
    return out;
  }
  async read(name) {
    const r = await this.api(`${this.content}/2/files/download`, { method: 'POST', headers: { 'dropbox-api-arg': dbxArg({ path: this.path(name) }) } });
    if (!r.ok) await this.fail(r, 'READ');
    return Buffer.from(await r.arrayBuffer());
  }
  // One upload call, up to 150 MB.
  async write(name, body) {
    const r = await this.api(`${this.content}/2/files/upload`, { method: 'POST', headers: { 'content-type': 'application/octet-stream', 'dropbox-api-arg': dbxArg({ path: this.path(name), mode: 'overwrite', mute: true }) }, body });
    if (!r.ok) await this.fail(r, 'WRITE');
    await r.arrayBuffer().catch(() => {});
  }
}

const BACKENDS = { gdrive: GoogleDriveBackend, onedrive: OneDriveBackend, dropbox: DropboxBackend };
const KIND_LABEL = { folder: 'FOLDER', s3: 'S3', gdrive: 'GOOGLE DRIVE', onedrive: 'ONEDRIVE', dropbox: 'DROPBOX' };

// Fields per kind, for SETUP > LOCATIONS (and its checks). secret: never sent back to the panel.
export const FIELDS = {
  folder: [{ key: 'path', label: 'PATH', required: true }],
  s3: [{ key: 'bucket', label: 'BUCKET', required: true }, { key: 'prefix', label: 'PREFIX' }, { key: 'region', label: 'REGION' }, { key: 'endpoint', label: 'ENDPOINT' },
    { key: 'profile', label: 'AWS PROFILE' }, { key: 'accessKeyId', label: 'ACCESS KEY ID' }, { key: 'secretAccessKey', label: 'SECRET ACCESS KEY', secret: true }],
  // A person signs in with the app's own client (builtinClients), or this location's clientId + clientSecret, or a
  // service account (keyFile + folderId, no sign-in): checked in clean(). advanced: under ADVANCED in the panel.
  gdrive: [{ key: 'clientId', label: 'CLIENT ID', required: true, unless: 'keyFile', builtin: true, advanced: true },
    { key: 'clientSecret', label: 'CLIENT SECRET', secret: true, required: true, unless: 'keyFile', builtin: true, advanced: true },
    { key: 'folder', label: 'FOLDER', advanced: true }, { key: 'keyFile', label: 'SERVICE ACCOUNT KEY FILE', advanced: true },
    { key: 'folderId', label: 'FOLDER ID', requiredWith: 'keyFile', advanced: true }],
  onedrive: [{ key: 'clientId', label: 'APPLICATION ID', required: true }, { key: 'tenant', label: 'TENANT' }, { key: 'folder', label: 'FOLDER' }],
  dropbox: [{ key: 'appKey', label: 'APP KEY', required: true }, { key: 'folder', label: 'FOLDER' }],
};
const COMMON = ['id', 'kind', 'label', 'probe'];
const allowed = kind => new Set([...COMMON, ...(FIELDS[kind] || []).map(f => f.key)]);
const secretKeys = kind => (FIELDS[kind] || []).filter(f => f.secret).map(f => f.key);

// ---- the registry ----

export class Locations {
  // dir: the data folder (or the show's folder): locations.json and .locations/ live there.
  // builtin: the app's own sign-in clients (builtinClients), read once at start.
  constructor({ env = process.env, dir = null, fetch: f = fetch, log = console.log, warn = console.warn, detect = detectSyncFolders, probeTtlMs = 60_000, builtin = null } = {}) {
    Object.assign(this, { env, dir, fetch: f, log, warn, detectFn: detect, probeTtlMs });
    // The app folder's file is read only for the real environment (a test's own env reads env values only).
    this.builtin = builtin || builtinClients({ env, warn, root: env === process.env ? APP_ROOT : null });
    this.tokenDir = dir ? path.join(dir, '.locations') : null;
    this.load();
  }
  load() {
    this.stop();
    const c = locationsConfig({ env: this.env, dir: this.dir });
    for (const p of c.problems) this.warn(`locations: ${p}`);
    const configured = c.locations.map(L => this.make(L)).filter(Boolean);
    const taken = new Set(configured.map(x => x.id));
    this.syncFolder = c.syncFolder;
    this.localFolder = c.localFolder;
    this.autosave = c.autosave;
    const found = c.detect && this.detectFn ? this.detectFn({ env: this.env, sub: c.syncFolder }).filter(L => !taken.has(L.id)).map(L => this.make(L)).filter(Boolean) : [];
    this.items = [...configured, ...found];
    this.problems = c.problems;
    this.probes = new Map();
    return this;
  }
  make(L) {
    try {
      const o = { env: this.env, fetch: this.fetch, tokenDir: this.tokenDir, log: this.log, builtin: this.builtin };
      const backend = L.kind === 'folder' ? new FolderBackend({ path: L.path, root: L.root || null })
        : L.kind === 's3' ? new S3Backend(L, o) : new BACKENDS[L.kind](L, o);
      if (L.kind === 'folder' && !L.path) throw new Error('no path');
      if (L.pollMs != null && backend.auth !== undefined) backend.pollMs = Number(L.pollMs);
      return { id: L.id, kind: L.kind, label: String(L.label || KIND_LABEL[L.kind]).toUpperCase().slice(0, 40), sync: L.sync || null, probe: L.probe || null, backend };
    } catch (e) { if (!L.probe) this.warn(`locations: ${L.id}: ${e.message}`); return null; }
  }
  get(id) { return this.items.find(x => x.id === id) || null; }
  async reachable(x) {
    if (!x.probe) return true;
    const c = this.probes.get(x.id);
    if (c && Date.now() - c.at < this.probeTtlMs) return c.ok;
    const ok = await probe(x.probe, { fetch: this.fetch });
    this.probes.set(x.id, { ok, at: Date.now() });
    return ok;
  }
  async info(x) {
    // Probe not answering: absent, not greyed out (AC, Dec 13).
    if (!(await this.reachable(x))) return { id: x.id, hidden: true };
    const why = x.backend.ready();
    const auth = x.backend.authInfo ? x.backend.authInfo() : null;
    return { id: x.id, kind: x.kind, label: x.label, sync: x.sync, where: x.backend.where(),
      available: !why, reason: why, signin: x.kind in BACKENDS ? (x.backend.missing() ? 'config' : x.backend.noSignin ? null : 'oauth') : null, ...(auth ? { auth } : {}) };
  }
  // Every location that can be used or set up here. One whose probe isn't answering is left out.
  async list() { return (await Promise.all(this.items.map(x => this.info(x)))).filter(i => !i.hidden); }
  async use(id) {
    const x = this.get(id);
    if (!x) throw err('NO SUCH LOCATION');
    const i = await this.info(x);
    if (i.hidden) throw err('NO SUCH LOCATION');
    if (!i.available) throw err(i.reason);
    return x;
  }
  async files(id) {
    const x = await this.use(id);
    return (await x.backend.list()).sort((a, b) => String(b.modified).localeCompare(String(a.modified)));
  }
  // Write a show. An existing file needs replace: true (else code EXISTS).
  async save(id, name, doc, { replace = false } = {}) {
    const file = showFileName(name);
    if (!file) throw err('NAME REQUIRED');
    const x = await this.use(id);
    if (!replace && (await x.backend.list()).some(f => f.name === file)) throw err('EXISTS');
    await x.backend.write(file, Buffer.from(JSON.stringify(doc, null, 1)));
    return { file, label: x.label, where: x.backend.where() };
  }
  async open(id, name) {
    if (!isShowFile(name)) throw err('NO SUCH FILE');
    const x = await this.use(id);
    const buf = await x.backend.read(name);
    try { return JSON.parse(buf.toString('utf8')); } catch { throw err('NOT A SHOW FILE'); }
  }
  oauth(id) {
    const x = this.get(id);
    if (!x) throw err('NO SUCH LOCATION');
    if (!(x.kind in BACKENDS)) throw err('NO SIGN-IN FOR THIS LOCATION');
    const m = x.backend.missing();
    if (m) throw err(m);
    return x.backend;
  }
  // ---- config editing (SETUP > LOCATIONS, Setup PIN). The file keeps "env:" values as written. ----
  configFile() { return this.env.QLX_LOCATIONS_FILE || (this.dir ? path.join(this.dir, 'locations.json') : null); }
  readConfig() {
    const file = this.configFile();
    let j = {};
    if (file && fs.existsSync(file)) { try { j = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw err('LOCATIONS.JSON CAN\'T BE READ: FIX OR REMOVE IT'); } }
    if (Array.isArray(j)) j = { locations: j };
    if (!Array.isArray(j.locations)) j.locations = [];
    return { file, j };
  }
  writeConfig(j) {
    const file = this.configFile();
    if (!file) throw err('NO CONFIG FOLDER');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, `${JSON.stringify(j, null, 2)}\n`, { mode: 0o600 }); fs.renameSync(tmp, file);
    this.load();
  }
  // What SETUP shows: config entries with secrets masked, the ones from QLX_LOCATIONS (read only), sync folders found.
  // Entries whose probe isn't answering are left out (they stay in the file: edits rewrite it whole).
  async configViewShown() {
    const v = this.configView();
    const shown = async L => !L.probe || await this.reachable(this.get(String(L.id || '').toLowerCase()) || { id: `_cfg:${L.id}`, probe: L.probe });
    const keep = await Promise.all(v.locations.map(shown));
    const env = await Promise.all(v.fromEnv.map(x => this.reachable(this.get(x.id) || x)));
    return { ...v, locations: v.locations.filter((_, i) => keep[i]), fromEnv: v.fromEnv.filter((_, i) => env[i]) };
  }
  configView() {
    const { file, j } = this.readConfig();
    const mask = L => Object.fromEntries(Object.entries(L).map(([k, v]) => (secretKeys(L.kind).includes(k) && !(typeof v === 'string' && v.startsWith('env:')) ? [k, ''] : [k, v])));
    const set = L => Object.fromEntries(secretKeys(L.kind).filter(k => L[k]).map(k => [k, true]));
    const fileIds = new Set(j.locations.map(L => String(L?.id || '').toLowerCase()));
    return { file, detect: j.detect ?? (this.env.QLX_LOCATIONS_DETECT ? this.env.QLX_LOCATIONS_DETECT !== '0' : true), kinds: FIELDS,
      builtin: Object.fromEntries(Object.keys(this.builtin || {}).map(k => [k, true])),
      syncFolder: this.syncFolder || SYNC_FOLDER_DEFAULT, syncFolderDefault: SYNC_FOLDER_DEFAULT, syncFolderFromEnv: j.syncFolder == null && !!this.env.QLX_SYNC_FOLDER,
      localFolder: this.localFolder || null, localFolderFromEnv: j.localFolder == null && !!this.env.QLX_LOCAL_FOLDER,
      autosave: this.autosave || null, autosaveFromEnv: j.autosave == null && !!this.env.QLX_AUTOSAVE_LOCATION,
      locations: j.locations.filter(L => L && typeof L === 'object').map(L => ({ ...mask(L), secretSet: set(L) })),
      fromEnv: this.items.filter(x => !x.sync && !fileIds.has(x.id)).map(x => ({ id: x.id, kind: x.kind, label: x.label })),
      detected: this.detectFn ? this.detectFn({ env: this.env, sub: this.syncFolder }).map(L => ({ id: L.id, sync: L.sync, label: L.label, path: L.path })) : [] };
  }
  // A config entry from the panel: known fields only, trimmed; a blank secret keeps the one already saved.
  clean(raw, prev = null) {
    const kind = String(raw?.kind || prev?.kind || '');
    if (!KINDS.has(kind)) throw err('PICK A TYPE');
    const keep = allowed(kind), L = { kind };
    for (const [k, v] of Object.entries(raw || {})) if (keep.has(k) && k !== 'kind' && v != null && String(v).trim() !== '') L[k] = String(v).trim().slice(0, 500);
    for (const k of secretKeys(kind)) if (!L[k] && prev?.[k] && !raw?.clear?.includes?.(k)) L[k] = prev[k];
    for (const f of FIELDS[kind]) {
      // The app's own client stands in for a blank one; a CLIENT ID typed here still needs its SECRET.
      const builtinOk = f.builtin && this.builtin?.[kind] && !L.clientId;
      if (f.required && !L[f.key] && !(f.unless && L[f.unless]) && !builtinOk) throw err(`${f.label} REQUIRED`);
      if (f.requiredWith && L[f.requiredWith] && !L[f.key]) throw err(`${f.label} REQUIRED`);
    }
    if (L.probe && !/^(tcp:\/\/[^/\s]+:\d+|dns:\S+|https?:\/\/\S+)$/i.test(L.probe)) throw err('PROBE: tcp://host:port, dns:host OR http(s)://…');
    if (L.label) L.label = L.label.slice(0, 40);
    delete L.id;
    return L;
  }
  editConfig({ op, loc, id, detect, syncFolder, localFolder, autosave } = {}) {
    const { j } = this.readConfig();
    const idx = i => j.locations.findIndex(L => String(L?.id || '').toLowerCase() === i);
    if (op === 'detect') { j.detect = !!detect; this.writeConfig(j); return { ok: true }; }
    // The folder inside each sync root. Blank or the default: the default again (key removed).
    if (op === 'syncFolder') {
      const v = String(syncFolder ?? '').trim();
      if (!v || v === SYNC_FOLDER_DEFAULT) delete j.syncFolder;
      else if (!syncFolderParts(v)) throw err('FOLDER: 1 TO 4 NAMES, NO DRIVE LETTER OR ..', 'BAD_FOLDER');
      else j.syncFolder = v;
      this.writeConfig(j);
      return { ok: true, syncFolder: this.syncFolder };
    }
    // SAVE AS > THIS COMPUTER > FOLDER's starting folder on this machine. Blank: Documents again (key removed).
    if (op === 'localFolder') {
      const v = String(localFolder ?? '').trim();
      if (!v) delete j.localFolder;
      else if (!localFolderOk(v)) throw err('LOCAL FOLDER: A FULL FOLDER PATH', 'BAD_FOLDER');
      else j.localFolder = v;
      this.writeConfig(j);
      return { ok: true, localFolder: this.localFolder };
    }
    // AUTOSAVE ALSO TO: one location (any kind), or blank for none.
    if (op === 'autosave') {
      const v = String(autosave ?? '').trim().toLowerCase();
      if (!v) delete j.autosave;
      else if (!this.get(v)) throw err('NO SUCH LOCATION');
      else j.autosave = v;
      this.writeConfig(j);
      return { ok: true, autosave: this.autosave };
    }
    if (op === 'remove') {
      const i = idx(String(id || '')); if (i < 0) throw err('NO SUCH LOCATION');
      const x = this.get(j.locations[i].id); if (x?.backend.disconnect) x.backend.disconnect();
      if (j.autosave === String(j.locations[i].id).toLowerCase()) delete j.autosave;
      j.locations.splice(i, 1); this.writeConfig(j); return { ok: true, id };
    }
    if (op === 'add' || op === 'edit') {
      const prevI = op === 'edit' ? idx(String(id || loc?.id || '')) : -1;
      if (op === 'edit' && prevI < 0) throw err('NO SUCH LOCATION');
      const prev = prevI >= 0 ? j.locations[prevI] : null;
      const L = this.clean(loc, prev);
      let newId = prev ? prev.id : String(loc?.id || L.label || L.kind).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || L.kind;
      if (!prev) { const taken = new Set([...j.locations.map(x => String(x?.id || '').toLowerCase()), ...this.items.map(x => x.id)]); let n = 2; const b = newId; while (taken.has(newId)) newId = `${b}-${n++}`; }
      // Keys the panel doesn't edit (pollMs, URL overrides, scope…) stay as written.
      const extras = prev ? Object.fromEntries(Object.entries(prev).filter(([k]) => !allowed(L.kind).has(k) && k !== 'kind')) : {};
      const entry = { id: newId, ...L, ...extras };
      if (prev) j.locations[prevI] = entry; else j.locations.push(entry);
      this.writeConfig(j);
      return { ok: true, id: newId };
    }
    throw err('UNKNOWN OP');
  }
  // TEST before saving: reachable, configured, and a listing (sign-in kinds: config only until connected).
  async test(raw, id = null) {
    const { j } = this.readConfig();
    const prev = id ? j.locations.find(L => String(L?.id || '').toLowerCase() === id) : null;
    const L = this.clean(raw, prev);
    const t = { id: id || '_test', ...Object.fromEntries(Object.entries(L).map(([k, v]) => [k, deref(v, this.env)])) };
    if (id && this.get(id)) t.id = id;
    const x = this.make(t);
    if (!x) throw err('CAN\'T BUILD THAT LOCATION');
    try {
      if (!(await this.reachable({ ...x, id: `_test:${t.id}` }))) return { ok: false, message: 'PROBE NOT ANSWERING' };
      const why = x.backend.ready();
      if (why) return { ok: why === 'NOT CONNECTED', message: why === 'NOT CONNECTED' ? 'CONFIG OK · CONNECT AFTER SAVE' : why, where: x.backend.where() };
      const files = await x.backend.list();
      return { ok: true, message: `OK · ${files.length} SHOW${files.length === 1 ? '' : 'S'}`, where: x.backend.where() };
    } catch (e) { return { ok: false, message: String(e.message || e).toUpperCase().slice(0, 160) }; }
    finally { x.backend.stop?.(); }
  }
  async read(id, name) {
    if (!isShowFile(name)) throw err('NO SUCH FILE');
    const x = await this.use(id);
    return x.backend.read(name);
  }
  async connect(id) { return this.oauth(id).connect(); }
  async finish(id, code) { return this.oauth(id).finish(code); }
  disconnect(id) { const b = this.oauth(id); b.disconnect(); return b.authInfo(); }
  stop() { for (const x of this.items || []) x.backend.stop?.(); }
}
