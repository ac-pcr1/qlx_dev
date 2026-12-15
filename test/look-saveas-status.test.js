// SAVE AS status line and location errors (AC, Dec 14: "UI · SAVE SHOW AS · REFUSED" after a test save). The line says where the copy
// went, or that nothing was written and why. A name that was already there and REPLACE not pressed is "NOT SAVED",
// not a refusal. No "UI · " in front of any panel status.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import http from 'node:http';
import crypto from 'node:crypto';
import { Locations, apiReason } from '../src/look/locations.js';
import { startLookServer } from '../src/look/server.js';

const read = f => fs.readFileSync(f, 'utf8');

// Q.feedback and Q.saveResult from app.js, with the status painter stubbed.
function loadFeedback() {
  const src = read('public/look/app.js');
  const start = src.indexOf('  Q.feedback = (label');
  const end = src.indexOf('  Q.showResult = ', start);
  assert.ok(start > 0 && end > start, 'Q.feedback … Q.saveResult in app.js');
  const ctx = { Q: {}, feedback: null };
  vm.runInNewContext(`const paintFeedback = () => {};\n${src.slice(start, end)}\nthis.get = () => feedback;`, ctx);
  return ctx;
}

test('status line: no "UI · " prefix', () => {
  const c = loadFeedback();
  c.Q.feedback('Operator · ann');
  assert.equal(c.get().text, 'OPERATOR · ANN');
  assert.doesNotMatch(read('public/look/app.js'), /`UI · /);
});

test('SAVE AS status: saved to where, declined, failed', () => {
  const c = loadFeedback();
  c.Q.saveResult('Google Drive', { ok: true });
  assert.deepEqual({ ...c.get() }, { text: 'SAVE AS · SAVED TO GOOGLE DRIVE', bad: false });
  c.Q.saveResult('GOOGLE DRIVE', { ok: false, code: 'EXISTS', message: 'EXISTS' }, true);
  assert.deepEqual({ ...c.get() }, { text: 'SAVE AS · NOT SAVED · NAME ALREADY IN GOOGLE DRIVE', bad: false });
  c.Q.saveResult('GOOGLE DRIVE', { ok: false, message: 'NOT CONNECTED' });
  assert.deepEqual({ ...c.get() }, { text: 'SAVE AS · NOT SAVED · NOT CONNECTED', bad: true });
  assert.doesNotMatch(read('public/look/app.js') + read('public/look/locations.js'), /actionResult\('SAVE SHOW AS'/);
});

// locations.js saveTo against a stand-in api: REPLACE pressed saves; CANCEL writes nothing and says so.
function loadSaveTo({ replace }) {
  const src = read('public/look/locations.js');
  const start = src.indexOf('  async function saveTo(');
  const end = src.indexOf('\n  }\n', start) + 4;
  const calls = [], toasts = [], results = [];
  const api = { save: async (loc, name, rep = false) => { calls.push(rep); return rep || calls.length > 1 ? { ok: true, message: 'SAVED TO GOOGLE DRIVE', file: `${name}.qlx.json` } : { ok: false, code: 'EXISTS', message: 'EXISTS' }; } };
  const Q = { confirm: async () => replace, saveResult: (...a) => results.push(a), toast: (...a) => toasts.push(a) };
  const ctx = { api, Q, U: s => String(s ?? '').toUpperCase(), showName: f => f };
  vm.runInNewContext(`${src.slice(start, end)}\nthis.saveTo = saveTo;`, ctx);
  return { saveTo: ctx.saveTo, calls, toasts, results };
}

test('SAVE AS to a location: REPLACE saves, CANCEL is NOT SAVED (no REFUSED)', async () => {
  const a = loadSaveTo({ replace: true });
  await a.saveTo('google-drive', 'test', 'Google Drive');
  assert.deepEqual(a.calls, [false, true]);
  assert.equal(a.results[0][0], 'GOOGLE DRIVE'); assert.equal(a.results[0][1].ok, true); assert.equal(a.results[0][2], false);
  const b = loadSaveTo({ replace: false });
  await b.saveTo('google-drive', 'test', 'Google Drive');
  assert.deepEqual(b.calls, [false]);
  assert.equal(b.results[0][2], true, 'declined');
  assert.deepEqual(b.toasts, []);
});

test('POST /api/show/saveas answers SAVED: <NAME> (message was null)', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-saveas-'));
  const show = path.join(dir, 'show.qlx.json'); fs.copyFileSync('test/fixtures/sample-show.qlx.json', show);
  const s = await startLookServer({ show, port: 0, host: '127.0.0.1', rosstalk: 0, closures: 0, osc: 0, sacn: false, tsl: false, quiet: true, log: false, locations: false });
  try {
    const r = await (await fetch(`http://127.0.0.1:${s.port}/api/show/saveas`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'test save' }) })).json();
    assert.equal(r.ok, true);
    assert.match(String(r.message), /^SAVED: \S/);
    assert.ok(fs.existsSync(r.savedTo));
  } finally { await s.close(); }
});

// A Drive 403 says Google's reason and what to do, not "403 403" (AC's OPEN SHOW: GOOGLE DRIVE · FOLDER: 403 403).

test('apiReason: Google, Microsoft, Dropbox and OAuth shapes; never the number', () => {
  const google = { error: { code: 403, message: 'Google Drive API has not been used in project 1 before or it is disabled.',
    errors: [{ reason: 'accessNotConfigured' }], status: 'PERMISSION_DENIED', details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }] } };
  assert.equal(apiReason(google), 'SERVICE_DISABLED');
  assert.equal(apiReason({ error: { code: 403, errors: [{ reason: 'insufficientPermissions' }], status: 'PERMISSION_DENIED' } }), 'insufficientPermissions');
  assert.equal(apiReason({ error: { code: 403, status: 'PERMISSION_DENIED' } }), 'PERMISSION_DENIED');
  assert.equal(apiReason({ error: { code: 'accessDenied', message: 'x' } }), 'accessDenied');
  assert.equal(apiReason({ error_summary: 'path/not_found/..' }), 'path/not_found');
  assert.equal(apiReason({ error: 'invalid_grant' }), 'invalid_grant');
  assert.equal(apiReason({ error: { code: 403 } }), '');
  assert.equal(apiReason(null), '');
});

test('Drive API turned off: OPEN / SAVE say SERVICE_DISABLED and to turn the API on', async () => {
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), 'qlx-403-'));
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const keyFile = path.join(keys, 'k.json');
  fs.writeFileSync(keyFile, JSON.stringify({ type: 'service_account', client_email: 'qlx@example.iam.gserviceaccount.com', private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }) }));
  const g = http.createServer((req, res) => {
    req.resume(); req.on('end', () => {
      res.writeHead(req.url.startsWith('/g/token') ? 200 : 403, { 'content-type': 'application/json' });
      res.end(JSON.stringify(req.url.startsWith('/g/token') ? { access_token: 'T', expires_in: 3600 }
        : { error: { code: 403, message: 'Google Drive API has not been used in project 1 before or it is disabled.', errors: [{ reason: 'accessNotConfigured' }], status: 'PERMISSION_DENIED',
          details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'SERVICE_DISABLED' }] } }));
    });
  });
  await new Promise(r => g.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${g.address().port}`;
  const loc = new Locations({ env: { QLX_LOCATIONS: JSON.stringify([{ id: 'gd', kind: 'gdrive', keyFile, folderId: 'F', authUrl: `${url}/g`, apiUrl: `${url}/gapi` }]) },
    dir: keys, log: () => {}, warn: () => {}, detect: null });
  try {
    await assert.rejects(loc.files('gd'), e => {
      assert.equal(e.message, 'FOLDER: 403 SERVICE_DISABLED: TURN ON THE GOOGLE DRIVE API IN THE CLOUD PROJECT');
      assert.doesNotMatch(e.message, /403 403/);
      return true;
    });
    await assert.rejects(loc.save('gd', 'test', { name: 'x' }), /403 SERVICE_DISABLED/);
  } finally { g.close(); }
});
