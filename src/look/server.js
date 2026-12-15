#!/usr/bin/env node
// QLX look server (milestone 4): the look engine with its web UI. One show file; RossTalk, closures and OSC in;
// sACN and TSL tally out; the panel over HTTP and a WebSocket live feed.
//
//   node src/look/server.js --show=examples/sample-show.qlx.json [--port=8080]
//   node src/look/server.js                      shows/show.qlx.json (empty the first time; the web UI offers the demos)
//   node src/look/server.js --show=demo:film-set   a fresh copy of examples/film-set.qlx.json in shows/
//   node src/look/server.js --station=<id>       stations/<id>/show.qlx.json, made from station.json the first time
//   node src/look/server.js --data=/data/kgo     <dir>/show.qlx.json (Docker): the station is --station, else LX_STATION
//
// Every button on the panel sends one of the typed commands in commands.js (POST /api/command), and the command
// line sends text through the same parser as the terminal CLI (POST /api/cmd), so a button, a typed line, a
// RossTalk verb and an OSC message all land as the same command in the same trigger log.
//
// Options: --port=8080 --host=, --rosstalk=7788 --closures=7789 --osc=8000 (0 = off), --no-sacn, --unicast=ip[,ip@1+2,ip@3-6] (one or more receivers, each all universes or only those after @), --iface=,
// --no-tsl, --no-sacn-monitor (or --sacn-monitor with --no-sacn), --no-viewer, --viewer-pack=dir, --state=file, --log=file, --setup-pin=nnnn (or QLX_SETUP_PIN), --setup-timeout=30 (minutes),
// --outputs=file (SETUP > OUTPUTS bind store; default outputs.json in the data folder or beside the show; --iface seeds it the first time),
// --https-port=8443, --no-https, --cert=file --key=file (own certificate), --tls-dir=dir (default ~/QLX/tls), --version.
// Remote store (hosted deploy, src/look/store.js): QLX_STORE=<name> with --data mirrors the data folder to that S3 store.
// Pair (primary/backup, SETUP > PAIR, src/look/pair.js): --node=A|B --peer=host[:port] --pair-key=… (or QLX_PAIR_KEY)
// override <show>.pair.json for this run.
//
// The Setup PIN guards the Setup pages only (AC, Dec 6): config, triggers, TSL, universes and patch. Looks,
// overlays, FX, groups, palettes, playback and typing levels never ask for it. With no --setup-pin, the first
// unlock sets one and it is kept hashed beside the show (<show>.access.json, not in the show file).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import dgram from 'node:dgram';
import { AsyncLocalStorage } from 'node:async_hooks';
import { fileURLToPath } from 'node:url';
import { loadShowFile, writeJsonAtomic, readJson } from './showfile.js';
import { loadShow } from './show.js';
import { LookEngine } from './engine.js';
import { allFrames, SacnOutput } from './output.js';
import { OutputsHost, PROFILES, PROTOCOLS, KILL_HOW } from './outputs.js';
import { outputStatus, outputText, priorityPlan, controlOf, selfAddress } from './output-state.js';
import { handleRossTalkLine, handleClosureInput, execAll } from './triggers.js';
import { startRossTalk, startClosureUdp } from '../inputs.js';
import { CommandLine } from './cli/commandline.js';
import { printCommand } from './cli/print.js';
import { parse } from './cli/parse.js';
import { cheatSheetHtml, commandCatalog, commandCatalogCsv, helpFor, TOPICS, KEYS, SHORT } from './cli/help.js';
import { PLAYBACK_OPS, needsSetup, FIELD_KINDS, SECTION } from './commands.js';
import { spaceSwatches, swatch } from './swatch.js';
import { gamut } from './profile.js';
import { decodeOsc, oscRequest } from './osc.js';
import { WsHub } from '../ws.js';
import { SacnMonitor } from '../sacn-monitor.js';
import { viewerPackDir, viewerPackInfo, VIEWER_PACK_FILES } from './viewer-pack.js';
import { liveFixtures } from './live.js';
import { roomTools, readRoom, writePack } from './viewer-room.js';
import { boxTls, fileTls } from '../tls.js';
import { TslOut, umdFor } from '../tsl.js';
import { stationFile, stationDir, defaultStation } from '../stations.js';
import { showFromStation } from './import-station.js';
import { readImport, mergeShow, review, SECTIONS, detect, FORMATS } from './importers.js';
import { keyCommand, keyFromQuery, companionSheet } from './deck.js';
import { companionPageExport, companionDeckExport, companionPollExport, fileSlug } from './companion-export.js';
import { VERSION, buildInfo, updateWatcher } from '../version.js';
import { rawValues } from './program.js';
import { PARAMS, classOf, rangeOf } from './params.js';
import { entryValue, resolveSpace } from './resolve.js';
import { listDemos, readDemo, emptyShow, isEmptyShow, prepareDemoShow, wizardShow, SHOW_KINDS } from './demos.js';
import { inspectShowMode, profileCatalog, resolveQlxProfileBin } from './qlx-profile.js';
import { applyPatch, resolveQlxPatchBin, reviewPatch } from './qlx-patch.js';
import { APP_SETTINGS, appSettingsFrom, appSettingsEdit } from './app-settings.js';
import { openTriggerLog, logCsv } from './log-file.js';
import { storeFromEnv } from './store.js';
import { Locations } from './locations.js';
import { MOVABLE, checkNewPath, readPaths, sameMachine, hasDesktop, openFolder } from './paths.js';
import { LookPair, pairConfig, pairEdit, peerUrl, keyMatches, helloPeer, newPairKey, pairText, companionPairVars, pointsAtSelf, PAIR_DEFAULTS, PAIR_LIMITS, HANDOVER_ARM_MS } from './pair.js';
import { simulateFailover, frameDiff } from './failover-sim.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC = path.join(ROOT, 'public');
const ROOM_FILES = /^(editor\/(index\.html|editor\.js|model\.js)|room\.js|eos\.js|examples\/[a-z0-9-]+\.room\.json)$/;
// Download names carry the date and the time (this computer's clock), so a new copy doesn't land on an old one.
// The controller as Companion reaches it: ?base=, else this request's host (https behind a proxy that says so).
// Companion's Base URL: base= (EXPORT COMPANION · FOR SERVER…, e.g. the network server), else the address this
// panel reached the controller on. A panel on the engine's own HTTPS port says https (it used to say http with the
// HTTPS port, which Companion can't reach).
const companionBase = (q, req) => {
  const given = String(q.get('base') || '').trim();
  if (given) return (/^https?:\/\//i.test(given) ? given : `http://${given}`).replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || (req.socket?.encrypted ? 'https' : 'http')).split(',')[0].trim();
  return `${proto}://${req.headers.host || 'CONTROLLER:8080'}`.replace(/\/$/, '');
};
const stamp = (d = new Date()) => { const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`; };

export function parseArgs(argv) {
  return Object.fromEntries(argv.map(a => { const m = a.match(/^--([^=]+)(?:=(.*))?$/); return m ? [m[1], m[2] ?? true] : [a, true]; }));
}

// The show file for a station profile: stations/<id>/show.qlx.json, imported from its station.json the first time.
// With dir (--data, as in Docker), it lives there instead: <dir>/show.qlx.json, with its state, log and PIN beside it,
// so the image stays read-only and a redeploy keeps the show.
export function stationShow(id, { log = console.log, dir = null } = {}) {
  const file = path.join(dir || stationDir(ROOT, id), 'show.qlx.json');
  if (fs.existsSync(file)) return file;
  if (dir) fs.mkdirSync(dir, { recursive: true });
  const config = JSON.parse(fs.readFileSync(stationFile(ROOT, id), 'utf8'));
  const { show, report } = showFromStation(config);
  const r = loadShow(show);
  if (r.errors.length) throw new Error(`Station ${id} doesn't import cleanly:\n${r.errors.join('\n')}`);
  report.forEach(l => log(`import note: ${l}`));
  writeJsonAtomic(file, show);
  log(`Made ${path.relative(ROOT, file)} from station ${id}`);
  return file;
}

// Start a look server. Returns { server, engine, close(), port } once it is listening. Tests call this directly.
export async function startLookServer(opts = {}) {
  const log = opts.quiet ? () => {} : console.log;
  const warn = opts.quiet ? () => {} : console.warn;
  const station = opts.station ?? (opts.data ? defaultStation(ROOT) : null);
  // --show=demo:<name> runs a fresh copy of a demo. With no show at all, QLX starts on shows/show.qlx.json, made empty
  // the first time; the web UI then offers the demos or an empty show (firstStart).
  const shows = opts.shows || path.join(ROOT, 'shows');
  const demoArg = typeof opts.show === 'string' && /^demo:/i.test(opts.show) ? opts.show.slice(5) : null;
  const noShowArg = !opts.show && station == null;
  // The data folder's store (S3, opts.store): its copies come down before the show is read or imported.
  const store = opts.data ? opts.store || null : null;
  if (store) await store.restore();
  let showPath = demoArg != null ? prepareDemoShow(demoArg, { into: opts.data || shows, dir: opts.examples, log })
    : opts.show || (station != null ? stationShow(String(station), { log, dir: opts.data || null }) : null);
  if (noShowArg) {
    showPath = path.join(shows, 'show.qlx.json');
    if (!fs.existsSync(showPath)) { fs.mkdirSync(shows, { recursive: true }); writeJsonAtomic(showPath, emptyShow({ firstStart: true })); log(`No show given: started an empty show at ${showPath}`); }
  }
  const loaded = loadShowFile(showPath);
  loaded.warnings.forEach(w => warn(`warning: ${w}`));
  let warnings = loaded.warnings;
  const base = showPath.replace(/(\.qlx)?\.json$/i, '');
  // SETTINGS > SYSTEM > PATHS: moved state, trigger log, show history and shows folder (<show>.paths.json). Start
  // options (--state, --log, --library) win over it.
  const pathsFile = `${base}.paths.json`;
  const moved = readPaths(pathsFile);
  const movedPath = id => (typeof moved[id] === 'string' && moved[id] ? path.resolve(path.dirname(path.resolve(showPath)), moved[id]) : null);
  let stateFile = opts.state || movedPath('state') || `${base}.state.json`;
  let logFile = (typeof opts.log === 'string' && opts.log) || movedPath('log') || `${base}.log.jsonl`;
  const accessFile = `${base}.access.json`;
  const settingsFile = `${base}.settings.json`;
  let appSettings = appSettingsFrom(readJson(settingsFile));
  let triggerLog = opts.log === false ? null : openTriggerLog(logFile, { onError: e => warn(`Trigger log: ${e.message}`) });
  // Who sent the request a command came in on (DIAGNOSTICS > TRIGGER LOG > DETAIL). Inputs (OSC, RossTalk) have none.
  const requestWho = new AsyncLocalStorage();
  let hub = null, showSeq = 1;
  const instance = crypto.randomUUID();
  const libraryRevision = () => `${instance}:${showSeq}`;
  let tlsInfo = null, secure = null, tlsError = null;   // HTTPS (opts.https)
  // Show history: copies of the show at points worth going back to (see snapshot()), in <show>.history/, newest 100
  // kept. RESTORE puts one back, keeping a copy of what it replaces.
  let histDir = movedPath('history') || `${base}.history`;
  // <show>.history/index.json: per copy, the show it was a copy of ({ show, savedAs, showFile }), written at copy time.
  const histIndex = () => path.join(histDir, 'index.json');
  const readHistIndex = () => { const x = readJson(histIndex()); return x && typeof x === 'object' && !Array.isArray(x) ? x : {}; };
  // Copies made before the index: the show name read from the copy itself (once; copies never change).
  const histNameCache = new Map();
  const nameInCopy = f => {
    if (!histNameCache.has(f)) { const d = readJson(path.join(histDir, f)); histNameCache.set(f, d && typeof d.name === 'string' ? d.name : null); }
    return histNameCache.get(f);
  };
  const stateHistDir = `${base}.state-history`;
  // Show chip: vN is the revision at the last SAVE. Edits since then are pending, shown as +N (amber text).
  const revPath = `${base}.rev.json`;
  const loadedRev = readJson(revPath);
  let revInfo = loadedRev && Number.isInteger(loadedRev.rev) && Number.isInteger(loadedRev.saved) && loadedRev.rev >= loadedRev.saved ? loadedRev : { rev: 1, saved: 1 };
  const writeRev = () => { try { writeJsonAtomic(revPath, revInfo); } catch (e) { warn(`rev: ${e.message}`); } };
  // savedAs: the show's name in the shows folder (SAVE AS, or OPEN from there); SAVE writes that file too. savedAt: last SAVE.
  const revFields = () => ({ rev: revInfo.saved, pending: Math.max(0, revInfo.rev - revInfo.saved), savedAs: revInfo.name || null, savedAt: revInfo.savedAt || null });
  // Shows folder: named shows (SAVE AS, OPEN SHOW). Beside the show file, in shows/ (the folder itself when the show
  // file already lives in one called shows). With --data that is <data>/shows, which the store (QLX_STORE) mirrors.
  const showDir = path.dirname(path.resolve(showPath));
  let libDir = opts.library || movedPath('shows') || (path.basename(showDir) === 'shows' ? showDir : path.join(showDir, 'shows'));
  const libSlug = n => String(n ?? '').trim().toLowerCase().replace(/\.qlx\.json$/i, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 64);
  const libFile = n => { const f = libSlug(n); return f ? path.join(libDir, `${f}.qlx.json`) : null; };
  const listLibrary = () => {
    let names = [];
    try { names = fs.readdirSync(libDir).filter(f => f.endsWith('.qlx.json') && path.join(libDir, f) !== path.resolve(showPath)); } catch { return []; }
    return names.map(f => { try { const st = fs.statSync(path.join(libDir, f)); return { name: f.replace(/\.qlx\.json$/, ''), file: f, at: st.mtime.toISOString(), size: st.size }; } catch { return null; } })
      .filter(Boolean).sort((a, b) => b.at.localeCompare(a.at));
  };
  // Another show (demo, new, wizard, whole import, restore): SAVE no longer writes the shows-folder file it came from.
  const forgetSavedAs = () => { if (revInfo.name) { revInfo.name = null; writeRev(); saveInfo = { ...saveInfo, ...revFields() }; } };
  // The remote copy of the data folder (QLX_STORE), named from config, only when the store is usable.
  const remote = () => { const st = store?.status(); return st && st.mode !== 'local-only' ? { label: st.title || st.store, mode: st.mode, lastSync: st.lastSync, pending: st.pending, error: st.error } : null; };
  // AUTOSAVE ALSO TO (SETTINGS > SYSTEM > STORAGE): a location that gets every change too, a few seconds after the
  // last one, as "<show> (autosave).qlx.json". Status: { id, label, at, ok, message, file }.
  let autoLoc = null;
  const autosaveInfo = () => ({ on: true, file: showPath, at: saveInfo?.at || null, remote: remote(), ...(autoLoc ? { location: autoLoc } : {}) });
  const saveShowTo = (name, why) => {
    try {
      writeJsonAtomic(showPath, engine.doc);
      if (name) { fs.mkdirSync(libDir, { recursive: true }); writeJsonAtomic(path.join(libDir, `${name}.qlx.json`), engine.doc); }
      revInfo.saved = revInfo.rev; revInfo.name = name || null; revInfo.savedAt = new Date().toISOString(); writeRev();
      saveInfo = { at: revInfo.savedAt, ok: true, message: null, ...revFields() };
    } catch (e) { saveInfo = { ...saveInfo, ok: false, message: `NOT SAVED: ${e.code || e.message}` }; lastState = -1; return { ok: false, message: saveInfo.message }; }
    const kept = snapshot(engine.doc, why);
    lastState = -1;
    return { ...saveInfo, ok: true, message: name ? `SAVED: ${name.toUpperCase()}` : 'SAVED', file: showPath, savedTo: name ? path.join(libDir, `${name}.qlx.json`) : showPath, kept };
  };
  let lastDoc = loaded.doc;
  // The show's identity for a pair: new on every change here, the leader's after this copy takes the leader's show.
  let docTag = crypto.randomUUID();
  // A named version ends .named.qlx.json and is never pruned; the rest keep the newest 100.
  // Copies only at points worth going back to (AC, Dec 13): SAVE, SAVE AS, OPEN, IMPORT, RESTORE, NEW SHOW, a pair copy,
  // QLX start (one a session: UNDO is lost on restart) and before a big delete. Edit-by-edit steps are UNDO's.
  // No copy when the show is the same as the newest copy (that copy's name is returned). A burst (same reason within
  // BURST_MS): repeated SAVEs keep the last (the newest copy is replaced), other reasons keep the first.
  const BURST_MS = 5000;
  const docHash = doc => crypto.createHash('sha1').update(JSON.stringify(doc)).digest('hex');
  const stampOf = f => Date.parse(f.split('__')[0].replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, '$1T$2:$3:$4.$5Z')) || 0;
  const whyOf = f => (f.replace(/(\.named)?\.qlx\.json$/, '').split('__')[1] || '');
  const snapshot = (doc, why = 'copy', named = false) => {
    if (!doc) return null;
    try {
      fs.mkdirSync(histDir, { recursive: true });
      const slug = String(why).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 48) || 'copy';
      const idx = readHistIndex(), hash = docHash(doc);
      const copies = fs.readdirSync(histDir).filter(x => x.endsWith('.qlx.json') && !x.endsWith('.named.qlx.json')).sort();
      const newest = copies.at(-1);
      if (newest && !named) {
        let h = idx[newest]?.hash;
        if (!h) { const d = readJson(path.join(histDir, newest)); h = d ? docHash(d) : null; }
        if (h === hash) return newest;
        if (whyOf(newest) === slug && Date.now() - stampOf(newest) < BURST_MS) {
          if (!/^saved/.test(slug)) return newest;
          fs.unlinkSync(path.join(histDir, newest)); copies.pop(); delete idx[newest];
        }
      }
      const f = `${new Date().toISOString().replace(/[:.]/g, '-')}__${slug}${named ? '.named' : ''}.qlx.json`;
      writeJsonAtomic(path.join(histDir, f), doc);
      if (!named) copies.push(f);
      for (const old of copies.slice(0, Math.max(0, copies.length - 100))) fs.unlinkSync(path.join(histDir, old));
      // Which show this was a copy of, recorded now: the list can hold copies of several shows (OPEN, IMPORT, RESTORE
      // and NEW SHOW all keep the outgoing show here). The copy itself is the show exactly as it was.
      idx[f] = { show: doc.name ?? null, savedAs: revInfo.name || null, showFile: path.resolve(showPath), hash };
      const have = new Set(fs.readdirSync(histDir));
      for (const k of Object.keys(idx)) if (!have.has(k)) delete idx[k];
      try { writeJsonAtomic(histIndex(), idx); } catch (e) { warn(`History index not saved: ${e.message}`); }
      return f;
    } catch (e) { warn(`History copy not saved: ${e.message}`); return null; }
  };
  // A big delete: an edit that takes 10 or more fixtures, looks, presets, overlays, FX or groups out of the show.
  const BIG_DELETE = 10;
  const removedBy = (a, b) => ['fixtures', 'looks', 'presets', 'overlays', 'fx', 'groups']
    .reduce((n, k) => n + Object.keys(a?.[k] || {}).filter(id => !(b?.[k] && id in b[k])).length, 0);
  // Remote locations for show files (src/look/locations.js): S3, Google Drive, OneDrive, Dropbox, folders. Config and
  // sign-in tokens beside the data folder (or the show). opts.locations: false (off), a Locations, or its options.
  const locations = opts.locations === false ? null : opts.locations instanceof Locations ? opts.locations
    : new Locations({ dir: opts.data || path.dirname(showPath), log, warn, ...(opts.locations || {}) });
  const AUTOSAVE_DELAY_MS = opts.autosaveDelayMs ?? 3000;
  let autoTimer = null, autoBusy = false, autoAgain = false;
  const autosaveName = () => `${revInfo.name || engine.doc?.name || 'show'} (autosave)`;
  function autosaveSoon() {
    if (!locations?.autosave) { if (autoLoc && !locations?.autosave) autoLoc = null; return; }
    clearTimeout(autoTimer);
    autoTimer = setTimeout(autosaveNow, AUTOSAVE_DELAY_MS);
    autoTimer.unref?.();
  }
  async function autosaveNow() {
    const id = locations?.autosave;
    if (!id) { autoLoc = null; return; }
    if (autoBusy) { autoAgain = true; return; }
    autoBusy = true;
    const label = locations.get(id)?.label || id.toUpperCase();
    try {
      const r = await locations.save(id, autosaveName(), engine.doc, { replace: true });
      autoLoc = { id, label: r.label, at: new Date().toISOString(), ok: true, message: null, file: r.file };
    } catch (e) {
      const message = String(e.message || e).toUpperCase().slice(0, 120);
      if (autoLoc?.message !== message) warn(`Autosave to ${label}: ${e.message}`);
      autoLoc = { id, label, at: autoLoc?.at || null, ok: false, message, file: autoLoc?.file || null };
    } finally {
      autoBusy = false;
      lastState = -1;
      if (autoAgain) { autoAgain = false; autosaveSoon(); }
    }
  }
  const histFile = f => (typeof f === 'string' && /^[\w.-]+\.qlx\.json$/.test(f) && fs.existsSync(path.join(histDir, f)) ? f : null);
  // kind: AUTOSAVE (before an edit, one a minute: older copies only, no longer made), SAVE (SAVE / SAVE AS), VERSION
  // (named), COPY (QLX start, before OPEN, IMPORT, RESTORE, NEW SHOW, a pair copy, a big delete). show/savedAs: the show it was a copy of; recorded false = read from the copy.
  // current: the same show as the live one (its shows-folder name when both have one, else its show name).
  const sameShow = (a, b) => String(a ?? '').trim().toLowerCase() === String(b ?? '').trim().toLowerCase();
  const listHistory = () => {
    let all = [];
    try { all = fs.readdirSync(histDir).filter(x => x.endsWith('.qlx.json')).sort().reverse(); } catch {}
    const idx = readHistIndex(), dir = path.resolve(histDir);
    const cur = { show: engine.doc?.name ?? null, savedAs: revInfo.name || null };
    return all.map(f => {
      const named = f.endsWith('.named.qlx.json');
      const [stamp, why = ''] = f.replace(/(\.named)?\.qlx\.json$/, '').split('__');
      const iso = stamp.replace(/^(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-(\d+)Z$/, '$1T$2:$3:$4.$5Z');
      let size = 0; try { size = fs.statSync(path.join(histDir, f)).size; } catch {}
      const rec = idx[f] && typeof idx[f] === 'object' ? idx[f] : null;
      const show = rec ? rec.show ?? null : nameInCopy(f), savedAs = rec?.savedAs || null;
      const w = why.replace(/-/g, ' ');
      const kind = named ? 'version' : w === 'auto' ? 'autosave' : /^saved\b/.test(w) ? 'save' : 'copy';
      const current = savedAs && cur.savedAs ? sameShow(savedAs, cur.savedAs) : sameShow(show, cur.show);
      return { file: f, path: path.join(dir, f), at: Date.parse(iso) || null, why: w, kind, size, show, savedAs,
        showFile: rec?.showFile || null, recorded: !!rec, current, ...(named ? { named: true } : {}) };
    });
  };
  // IMPORT: a file read and waiting for review (by id), kept 30 minutes, five at most.
  const imports = new Map();
  // OPEN SHOW: QLX show files read and checked, waiting for the operator to take them (id -> { name, doc, at }).
  const opens = new Map();
  // Stream Deck dials: where each one points (deck:dial -> look index), until it is turned again.
  const dialPos = new Map();

  // Every change is written to the show file as it happens. ABOUT and TOOLS > SHOW FILE say when, and say so if it failed.
  let saveInfo = { at: (() => { try { return fs.statSync(showPath).mtime.toISOString(); } catch { return null; } })(), ok: true, message: null, ...revFields() };
  const engine = new LookEngine(loaded.show, {
    doc: loaded.doc,
    // RESET STATE: the state as it was goes to <show>.state-history/ first (newest 20 kept); no copy, no reset.
    onReset: st => {
      try {
        fs.mkdirSync(stateHistDir, { recursive: true });
        const file = `${new Date().toISOString().replace(/[:.]/g, '-')}__reset.state.json`;
        writeJsonAtomic(path.join(stateHistDir, file), st);
        const old = fs.readdirSync(stateHistDir).filter(f => f.endsWith('.state.json')).sort().reverse().slice(20);
        for (const f of old) { try { fs.unlinkSync(path.join(stateHistDir, f)); } catch {} }
        return { ok: true, file };
      } catch (e) { return { ok: false, message: `STATE NOT RESET: COPY FAILED (${e.code || e.message})` }; }
    },
    logContext: () => requestWho.getStore(),
    onLog: e => {
      triggerLog?.write(e);
      hub?.broadcast({ type: 'event', event: logEntry(e) }, c => c.opts.events);
    },
    onShowChange: (d, w) => {
      warnings = w;
      if (lastDoc && lastDoc !== d && removedBy(lastDoc, d) >= BIG_DELETE) snapshot(lastDoc, 'before big delete');
      lastDoc = d;
      revInfo.rev++; writeRev();
      try { writeJsonAtomic(showPath, d); saveInfo = { at: new Date().toISOString(), ok: true, message: null, ...revFields() }; }
      catch (e) { warn(`Show not saved: ${e.message}`); saveInfo = { ...saveInfo, ok: false, message: `NOT SAVED: ${e.code || e.message}` }; }
      autosaveSoon();
      showChanged();
    },
  });
  // One copy a session, at start (skipped when the newest copy is the same show): UNDO doesn't survive a restart.
  if (!isEmptyShow(engine.doc)) snapshot(engine.doc, 'qlx start');
  if (triggerLog) engine.log.push(...triggerLog.tail(engine.logSize));
  const saved = readJson(stateFile);
  const resumed = !!(saved && engine.loadState(saved));
  if (resumed) log(`Resumed state from ${stateFile}`);
  // A programmer that came back with the saved state waits parked, off stage (RESTORE / DISCARD PROGRAMMER).
  const parkedAtStart = resumed ? engine.parkProgrammer() : 0;
  if (parkedAtStart) log(`Programmer parked: ${parkedAtStart} fixtures (RESTORE PROGRAMMER ALL or DISCARD PROGRAMMER ALL)`);
  engine._log({ at: engine.now(), input: 'SYSTEM', by: 'system', cmd: null, ok: true, message: `QLX ${VERSION} STARTED${resumed ? ' · STATE RESUMED' : ''}${parkedAtStart ? ` · PROGRAMMER PARKED ${parkedAtStart}` : ''}` });
  let savedSeq = engine.runtime.seq;
  const saveState = () => { if (engine.runtime.seq !== savedSeq) { savedSeq = engine.runtime.seq; try { writeJsonAtomic(stateFile, engine.state()); } catch (e) { warn(`state: ${e.message}`); } } };

  // ---- sACN and TSL out ----
  const health = { started: Date.now(), version: VERSION };
  if (store) Object.defineProperty(health, 'store', { enumerable: true, get: () => store.status() });
  // sACN monitor (the SACN page): listens on 5568 for every source on the show's universes, the discovery group
  // and any universe a page asks to watch. On by default with sACN out; --no-sacn-monitor turns it off,
  // --sacn-monitor turns it on with sACN out off (watching another console).
  const showUniverses = () => [...new Set(Object.values(engine.show.spaces).flatMap(S => Object.keys(S.universes).map(Number)))];
  const monOn = opts.sacnMonitor ?? (opts.sacn !== false);
  const mon = monOn ? new SacnMonitor({ universes: showUniverses(), iface: opts.iface, onError: e => { health.sacnMonitor = { error: e.message }; } }) : null;
  const out = opts.sacn === false ? null : new SacnOutput({ show: engine.show, frame: () => { const now = engine.now(); engine.tick(now); return allFrames(engine.show, engine.resolved(now)); },
    unicast: opts.unicast || null, iface: opts.iface, onError: e => { health.sacnError = e.message; }, onPacket: mon ? buf => mon.ingest(buf, {}, { tap: true }) : null });
  if (mon && out) mon.ownCid = out.cid.toString('hex');
  // Send nothing until the pair (if any) has started: a copy that starts paired syncs first and must not put its
  // saved state on the wire at full priority meanwhile. startPair() below sets the hold for the role it starts in.
  if (out) out.hold = true;
  // SETUP > OUTPUTS: named targets, one socket per adapter (src/look/outputs.js). outputs.json beside the data folder
  // (--data) or the show; --outputs=<file> names it. Machine settings: never in the show, never sent to a pair peer.
  const outputs = new OutputsHost({ dir: opts.data || showDir, file: opts.outputs || null, iface: opts.iface || null, out,
    adapters: opts.adapters || undefined, pollMs: opts.outputsPollMs ?? 5000, log, warn });
  outputs.start();
  if (out?.targets) {
    health.unicast = out.unicast;
    log(`sACN unicast to ${out.targets.map(t => t.universes ? `${t.ip} (universes ${[...t.universes].join(', ')})` : `${t.ip} (all universes)`).join('; ')}`);
    const miss = out.unsent();
    if (miss.length) { health.sacnMulticast = miss; log(`sACN multicast (no unicast target): universe ${miss.join(', ')}`); }
  }
  out?.start();
  // Studio viewer: an optional add-on. Nothing in the engine or the panel depends on it; it is a page that reads the
  // same level feed as any client. Off with --no-viewer, or when public/viewer is not installed (a build without it).
  // Viewer pack: --viewer-pack=dir, QLX_VIEWER_PACK, <show>.viewer, <--data>/viewer, ~/QLX/viewer/<station>, or ~/QLX/viewer.
  // Packs may stamp station / showName so e.g. the KGO Studio pack only applies on the KGO station.
  // The room builder (tools/room, part of the add-on) makes one from an Eos import or the room editor, into
  // <show>.viewer unless the pack in use was itself built from a room.
  const viewerOn = opts.viewer !== false && fs.existsSync(path.join(PUBLIC, 'viewer', 'index.html'));
  const showPack = `${base}.viewer`;
  let savedPack = null; // the pack the room editor or an import last wrote: shown until the server restarts
  const packCtx = () => ({ station, showName: engine.show?.name });
  const resolvePackDir = () => {
    if (!viewerOn) return null;
    if (savedPack && fs.existsSync(path.join(savedPack, 'rig.json'))) return savedPack;
    return viewerPackDir({ ...opts, station, showPack }, packCtx());
  };
  let packDir = resolvePackDir();
  const rooms = viewerOn ? await roomTools(ROOT).catch(e => { warn(`room builder: ${e.message}`); return null; }) : null;
  // Written into the pack in use only when it was built from a room (room.json); a pack made some other way (the KGO
  // model) is never overwritten: the new one goes to <show>.viewer.
  const roomDir = () => (packDir && readRoom(packDir) ? packDir : showPack);
  // A new pack from a room spec, written where the viewer reads it; the files it replaces kept in .prev.
  const savePack = spec => {
    const p = rooms.packFromRoom(spec, engine.doc);
    if (p.problems.length) return { ok: false, message: `ROOM: ${p.problems.slice(0, 3).join('; ').toUpperCase()}`, problems: p.problems };
    const dir = roomDir();
    writePack(dir, { room: spec, rig: p.rig, glb: p.glb });
    savedPack = packDir = path.resolve(dir);
    hub?.broadcast?.({ type: 'viewer', pack: viewerPackInfo(packDir) });
    return { ok: true, fixtures: Object.keys(p.rig.fixtures || {}).length, notes: p.notes };
  };
  const tsl = opts.tsl === false ? null : new TslOut();
  let tslForce = 0;
  const tslTargets = () => {
    const st = engine.status();
    return Object.values(engine.show.spaces).filter(S => S.tsl).map(S => {
      const s = st[S.id], L = s.look ? engine.show.looks[s.look] : null, X = s.fx[0] ? engine.show.fx[s.fx[0].fx] : null;
      const umd = umdFor({ name: S.name, look: s.look, lookLabel: L?.name, onAir: s.onAir, panic: s.safe, chase: X ? { label: X.name } : null }, S.tsl);
      return { space: S.id, protocol: 'udp', version: 3.1, screen: 0, ...S.tsl, umd };
    });
  };

  // ---- the Setup PIN ----
  const PIN_ITER = 100000;
  const timeoutMs = Math.max(1, Number(opts.setupTimeout || 30)) * 60000;
  const pinHash = (pin, salt, iter) => crypto.pbkdf2Sync(String(pin), salt, iter, 20, 'sha1').toString('hex');
  const fixedPin = opts.setupPin != null && opts.setupPin !== true && String(opts.setupPin) !== '' ? String(opts.setupPin) : null;
  let access = readJson(accessFile);
  const pinSet = () => !!fixedPin || !!access?.hash;
  const pinOk = pin => {
    if (typeof pin !== 'string') return false;
    if (fixedPin) { const a = Buffer.from(pin), b = Buffer.from(fixedPin); return a.length === b.length && crypto.timingSafeEqual(a, b); }
    if (!access?.hash) return false;
    return crypto.timingSafeEqual(Buffer.from(pinHash(pin, access.salt, access.iter), 'hex'), Buffer.from(access.hash, 'hex'));
  };
  // ---- kiosks: a key per kiosk (in the access file, never in the show), checked on every call ----
  const kioskHash = key => crypto.createHash('sha256').update(String(key)).digest('hex');
  const kioskFor = (id, key) => {
    const K = engine.show.kiosks?.[id], h = access?.kiosks?.[id]?.hash;
    if (!K || !h || typeof key !== 'string' || !key) return null;
    const a = Buffer.from(kioskHash(key), 'hex'), b = Buffer.from(h, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b) ? K : null;
  };
  // What a kiosk page shows: its items with names and what is up, and whether the space is on air.
  const kioskState = K => {
    const st = engine.status()[K.space] || {}, S = engine.show.spaces[K.space] || {};
    const sect = { look: 'looks', overlay: 'overlays', fx: 'fx' };
    // On: running and not released, from the tap on (a fade-in at 0 % is already on, so a second tap turns it off).
    const rt = engine.runtime.spaces[K.space] || {}, now = Date.now(), live = i => i.rel == null || i.rel > now;
    const on = it => (it.kind === 'look' ? st.look === it.id : it.kind === 'overlay' ? !!rt.overlays?.some(i => i.overlay === it.id && live(i)) : !!rt.fx?.some(i => i.fx === it.id && live(i)));
    const label = it => K.style?.labels?.[`${it.kind}:${it.id}`];
    // A fade still running ({ ms, left }), for the fill on the tile that started it.
    const run = it => (it.kind === 'look' ? (st.fade && st.fade.look === it.id && st.fade.via !== 'release' ? st.fade : undefined)
      : it.kind === 'overlay' ? st.overlays?.find(o => o.overlay === it.id)?.run : st.fx?.find(o => o.fx === it.id)?.run);
    const pick = r => r && { ms: r.ms, left: r.left, ...(r.dir ? { dir: r.dir } : {}) };
    return { ok: true, id: K.id, name: K.name, space: { id: K.space, name: S.name || K.space }, onAir: !!st.onAir, release: K.release, style: K.style || {},
      ...(K.release && st.fade?.via === 'release' ? { releaseRun: pick(st.fade) } : {}),
      items: K.items.map(it => ({ ...it, name: label(it) || engine.show[sect[it.kind]][it.id]?.name || it.id, on: on(it), ...(run(it) ? { run: pick(run(it)) } : {}) })) };
  };
  // A kiosk fires only what is on its list, in its space, never on air (the lockout has no override here).
  const kioskFire = (K, b) => {
    const st = engine.status()[K.space] || {};
    if (st.onAir) return { ok: false, message: 'ON AIR' };
    let cmd;
    if (b.release) { if (!K.release) return { ok: false, message: 'NOT ON THIS KIOSK' }; cmd = { op: 'release', space: K.space }; }
    else {
      const it = K.items.find(x => x.kind === b.kind && x.id === b.id);
      if (!it) return { ok: false, message: 'NOT ON THIS KIOSK' };
      const live = kioskState(K).items.find(x => x.kind === it.kind && x.id === it.id)?.on;
      cmd = it.kind === 'look' ? { op: 'fire', space: K.space, look: it.id }
        : it.kind === 'overlay' ? { op: 'overlay', space: K.space, overlay: it.id, on: !live } : { op: 'fx', space: K.space, fx: it.id, on: !live };
    }
    const r = engine.exec(cmd, { input: `KIOSK ${K.name}`, by: `kiosk ${K.id}` });
    return { ...r, state: kioskState(K) };
  };
  const sessions = new Map();
  const isSetup = (req, touch = false) => {
    const t = req.headers['x-qlx-setup'], exp = t && sessions.get(t);
    if (!exp) return false;
    if (exp < Date.now()) { sessions.delete(t); return false; }
    if (touch) sessions.set(t, Date.now() + timeoutMs);
    return true;
  };
  const badPins = new Map();

  // ---- pair: primary/backup (SETUP > PAIR, src/look/pair.js) ----
  // Every command goes through engine.exec: alone or leading it runs here; following, it goes to the leader. A
  // RossTalk line, closure or OSC packet both copies receive is a "wire" input, matched between them by its key.
  const rawExec = engine.exec.bind(engine), rawReplaceDoc = engine.replaceDoc.bind(engine);
  // This running copy. The peer API answers with it, so a peer address that comes back to this copy is caught.
  const instanceId = crypto.randomUUID();
  let wire = null, pair = null;
  // A pair file (or --peer) that points at this copy is not used: this copy runs alone and the top bar says why.
  let pairIgnored = null, simBusy = false, failTest = null;
  const PAIR_SELF = 'PAIR FILE POINTS AT THIS COPY · IGNORED';
  // Filled in once the server listens (the port is part of "this copy").
  let ownPort = opts.port ?? 8080;
  function fromWire(key, fn) { const prev = wire; wire = { key, n: 0 }; try { return fn(); } finally { wire = prev; } }
  // TEST FAILOVER (op pairtest) runs on the copy it was typed on, leading or not: never sent to the leader.
  engine.exec = (cmd, o = {}) => (cmd?.op === 'pairtest' ? failTestCmd(cmd, o)
    : pair ? pair.submit(cmd, o, wire ? `${wire.key}#${wire.n++}` : null) : rawExec(cmd, o));
  engine.replaceDoc = (doc, why = 'IMPORT', o) => (pair && !pair.leading
    ? { ok: false, message: `FOLLOWER: ${String(why).toUpperCase()} ON ${pair.leaderLetter || 'THE LEADER'}` } : rawReplaceDoc(doc, why, o));
  const pairFile = `${base}.pair.json`;
  const pairCli = {
    ...(opts.node != null && opts.node !== true ? { node: String(opts.node) } : {}),
    ...(typeof opts.peer === 'string' && opts.peer ? { peer: opts.peer, enabled: true } : {}),
    ...(typeof opts.pairKey === 'string' && opts.pairKey ? { key: opts.pairKey } : {}),
  };
  const pairFromCli = !!pairCli.peer;
  let pairCfg = pairConfig({ ...readJson(pairFile), ...pairCli });
  const sourceName = () => engine.show.output?.sourceName || 'QLX';
  const pairStatus = () => ({ ...(pair ? pair.status() : { paired: false, node: pairCfg.node, role: null, enabled: pairCfg.enabled, ...(pairIgnored ? { ignored: pairIgnored } : {}) }),
    ...(failTest ? { failTest } : {}) });
  // Who this copy is, as the peer sees it on TEST (SETUP > PAIR shows both before it links).
  const selfInfo = () => ({ host: os.hostname(), instance: instanceId, port: ownPort, show: engine.show.name, version: VERSION });
  const applyRole = () => {
    const role = pair?.role ?? null;
    if (out) { out.priorityOffset = role === 'follower' ? pairCfg.priorityOffset : 0; out.hold = role === 'syncing'; }
    hub?.broadcast({ type: 'pair', pair: pairStatus() });
  };
  const stopPair = () => {
    if (pair) { pair.close(); pair = null; }
    if (out) out.sourceName = sourceName();
    applyRole();
  };
  // startAs 'leader': pairing a copy that is running (keeps its output on; if the peer already leads, this copy yields).
  const ignorePair = why => {
    pairIgnored = PAIR_SELF;
    stopPair();
    warn(`Pair: ${pairCfg.peer} is this copy (${why}). Pair ignored; running alone. SETUP > PAIR to fix.`);
    engine._log({ at: engine.now(), input: 'PAIR', by: 'pair', cmd: null, ok: false, message: PAIR_SELF });
  };
  const startPair = startAs => {
    stopPair();
    pairIgnored = null;
    if (!pairCfg.enabled || !pairCfg.peer || !pairCfg.key) return;
    if (pointsAtSelf(pairCfg.peer, ownPort)) { ignorePair('own address and port'); return; }
    pair = new LookPair(pairCfg, {
      engine, rawExec, rawReplaceDoc, startAs, instance: instanceId,
      // The peer answered with this copy's own id (a name or address that reaches this machine): not a peer.
      onSelf: () => setImmediate(() => { if (pair) ignorePair('it answered with this copy\'s id'); }),
      tag: { get: () => docTag, adopt: t => { docTag = t; } },
      beforeCopy: doc => snapshot(doc, 'before pair copy'),
      onRole: (role, prev, reason) => { if (pair) applyRole(); if (prev) log(`Pair: ${pairCfg.node} ${prev} -> ${role} (${reason})`); },
      kill: { get: () => outputs.kill, adopt: k => { if (outputs.adoptKill(k)) { outputCache = null; killLogged(k, `PAIR ${pair?.leaderLetter || 'LEADER'}`); } } },
    });
    if (out) out.sourceName = `${sourceName()} ${pairCfg.node}`.slice(0, 63);
    applyRole();
  };
  // A call from the other copy: the pair key must match. 503 when this copy is not paired.
  const peerCall = (req, fn) => {
    if (!pair) return { __status: 503, ok: false, paired: false, message: 'NOT PAIRED' };
    if (!keyMatches(req.headers['x-qlx-pair'], pairCfg.key)) return { __status: 403, ok: false, message: 'PAIR KEY' };
    return fn();
  };
  // ---- TEST FAILOVER (SETUP > PAIR, CLI TEST FAILOVER [s]) ----
  // A real handover to the other copy with output on, held for a set time, then handed back. Both handovers are
  // timed, and the leading copy's output levels are compared before and after each at the same moment (the other
  // copy answers POST /api/peer/frames). Setup PIN; asks first; refused while any space is ON AIR.
  const FAILTEST = { defaultMs: 10000, minMs: 3000, maxMs: 120000 };
  const framesAt = at => allFrames(engine.show, engine.resolved(at));
  const encFrames = fr => Object.fromEntries(Object.entries(fr).map(([sp, us]) => [sp, Object.fromEntries(Object.entries(us).map(([u, b]) => [u, Buffer.from(b).toString('base64')]))]));
  const decFrames = fr => Object.fromEntries(Object.entries(fr || {}).map(([sp, us]) => [sp, Object.fromEntries(Object.entries(us || {}).map(([u, b]) => [u, new Uint8Array(Buffer.from(String(b), 'base64'))]))]));
  // The leading copy's levels at a time: here, or asked of the other copy. null when it can't say (an older QLX).
  const leaderFrames = async (p, at) => {
    if (p.leading) return framesAt(at);
    try { const r = await p.post('/api/peer/frames', { at }, 3000); return r?.ok && r.frames ? decFrames(r.frames) : null; } catch { return null; }
  };
  const levelsText = d => (!d ? 'LEVELS NOT CHECKED' : d.differ ? `LEVELS DIFFER · ${d.differ} OF ${d.compared}` : 'LEVELS MATCH');
  const failTestHoldMs = v => {
    const n = Number(v);
    return Number.isFinite(n) && v != null && v !== '' ? Math.min(FAILTEST.maxMs, Math.max(FAILTEST.minMs, Math.round(n))) : FAILTEST.defaultMs;
  };
  const failTestProblem = () => {
    if (!pair) return 'NOT PAIRED';
    if (failTest?.running) return 'TEST FAILOVER RUNNING';
    if (pair.role === 'syncing') return 'SYNCING';
    const peer = pair.status().peer || {};
    if (!peer.ok) return 'PEER NOT ANSWERING';
    if (peer.role === 'syncing') return 'PEER SYNCING';
    if (!pair.leaderLetter) return 'NO LEADER';
    const air = Object.entries(engine.runtime.spaces || {}).filter(([, rt]) => rt.onAir).map(([id]) => id.toUpperCase());
    if (air.length) return `ON AIR (${air.join(', ')})`;
    return null;
  };
  const failTestShow = patch => { failTest = { ...failTest, ...patch }; hub?.broadcast({ type: 'pair', pair: pairStatus() }); };
  const sleep = ms => new Promise(res => setTimeout(res, ms));
  const waitUntil = async (fn, ms) => { const end = Date.now() + ms; while (!fn() && Date.now() < end) await sleep(50); return fn(); };
  async function runFailTest(p, holdMs, by) {
    const from = p.leaderLetter, to = from === pairCfg.node ? p.status().peer?.node : pairCfg.node;
    const tag = `TEST FAILOVER ${by || ''}`.trim();
    const finish = (ok, message) => {
      failTestShow({ running: false, step: 'DONE', ok, message, at: Date.now() });
      engine._log({ at: engine.now(), input: 'SETUP PAIR', by: by || 'panel', cmd: null, ok, message: `TEST FAILOVER · ${message}`.slice(0, 200) });
    };
    failTest = { running: true, step: 'TAKEOVER', startedAt: Date.now(), holdMs, by: by || null, from, to,
      takeoverMs: null, handbackMs: null, levelsTakeover: null, levelsHandback: null, ok: null, message: `${to} TAKING OVER` };
    failTestShow({});
    engine._log({ at: engine.now(), input: 'SETUP PAIR', by: by || 'panel', cmd: null, ok: true, message: `TEST FAILOVER · START · ${from} → ${to} · HOLD ${holdMs / 1000} S` });
    try {
      let at = engine.now();
      const before = await leaderFrames(p, at);
      let t0 = Date.now();
      const r1 = await p.handover(tag);
      if (!r1.ok) return finish(false, `TAKEOVER REFUSED · ${r1.message} · ${from} STILL LEADS`);
      const takeoverMs = Date.now() - t0;
      await waitUntil(() => p.leaderLetter === to, 2000);
      const after = before && await leaderFrames(p, at);
      const levelsTakeover = before && after ? frameDiff(before, after) : null;
      failTestShow({ step: 'HOLD', takeoverMs, levelsTakeover, holdUntil: Date.now() + holdMs, message: `${to} LEADS · TAKEOVER ${takeoverMs} MS · ${levelsText(levelsTakeover)}` });
      engine._log({ at: engine.now(), input: 'SETUP PAIR', by: by || 'panel', cmd: null, ok: !levelsTakeover?.differ, message: `TEST FAILOVER · ${to} LEADS · TAKEOVER ${takeoverMs} MS · ${levelsText(levelsTakeover)}` });
      await sleep(holdMs);
      if (pair !== p) return finish(false, 'PAIR CHANGED DURING THE TEST');
      await waitUntil(() => p.leaderLetter != null, 2000);
      if (p.leaderLetter !== to) return finish(false, p.leaderLetter ? `${p.leaderLetter} TOOK THE LEAD DURING THE HOLD · NOT HANDED BACK` : 'NO LEADER AFTER THE HOLD');
      failTestShow({ step: 'HANDBACK', message: `HANDING BACK TO ${from}` });
      at = engine.now();
      const before2 = await leaderFrames(p, at);
      t0 = Date.now();
      const r2 = await p.handover(tag);
      if (!r2.ok) return finish(false, `HANDBACK REFUSED · ${r2.message} · ${to} STILL LEADS · FORCE FAILOVER TO GO BACK`);
      const handbackMs = Date.now() - t0;
      await waitUntil(() => p.leaderLetter === from, 2000);
      const after2 = before2 && await leaderFrames(p, at);
      const levelsHandback = before2 && after2 ? frameDiff(before2, after2) : null;
      failTestShow({ handbackMs, levelsHandback });
      const differ = !!(levelsTakeover?.differ || levelsHandback?.differ);
      const levels = differ ? `LEVELS DIFFER (TAKEOVER ${levelsTakeover?.differ ?? '—'}, HANDBACK ${levelsHandback?.differ ?? '—'})`
        : levelsTakeover && levelsHandback ? 'LEVELS MATCH' : 'LEVELS NOT CHECKED';
      return finish(!differ, `${differ ? 'FAIL' : 'PASS'} · TAKEOVER ${takeoverMs} MS · HANDBACK ${handbackMs} MS · ${levels} · ${from} LEADS`);
    } catch (e) {
      return finish(false, `STOPPED · ${String(e.message || e).toUpperCase()}`);
    }
  }
  // op pairtest { holdMs?, confirm? }: from the CLI (TEST FAILOVER [s]) or POST /api/pair/failtest. Asks first.
  function failTestCmd(cmd, o = {}) {
    const at = engine.now(), input = o.input ?? 'TEST FAILOVER', by = o.by ?? 'api';
    const done = r => { engine._log({ at, input, by, cmd, ok: r.ok, message: r.message }); return r; };
    if (!o.setup) return done({ ok: false, message: 'SETUP PIN' });
    const problem = failTestProblem();
    if (problem) return done({ ok: false, message: `TEST FAILOVER REFUSED · ${problem}` });
    const holdMs = failTestHoldMs(cmd.holdMs);
    const from = pair.leaderLetter, to = from === pairCfg.node ? pair.status().peer?.node : pairCfg.node;
    const what = `${to} LEADS FOR ${holdMs / 1000} S WITH REAL OUTPUT, THEN HANDS BACK TO ${from}`;
    if (!cmd.confirm) {
      const question = `TEST FAILOVER · ${what}`;
      return { ok: false, message: question, ask: { question, options: [{ label: 'TEST', cmd: { op: 'pairtest', holdMs, confirm: true } }] } };
    }
    runFailTest(pair, holdMs, by).catch(() => {});
    return done({ ok: true, message: `TEST FAILOVER · ${what}` });
  }
  // HAND OVER on a deck key (Companion, RUN > DECK): first press arms, a second within HANDOVER_ARM_MS hands over.
  let handoverArmedAt = 0, companionN = 0;
  const handoverArmed = () => !!handoverArmedAt && Date.now() - handoverArmedAt <= HANDOVER_ARM_MS;
  // Companion export options: this copy's base URL, and both copies' when paired.
  const companionOpts = (q, req) => {
    const base = companionBase(q, req);
    const paired = q.get('pair') !== '0' && pairCfg.enabled && !!pairCfg.peer;
    const peer = paired ? peerUrl(q.get('peer')) || pairCfg.peer : null;
    return { base, key: q.get('key') === '1', build: `qlx ${VERSION}`, ...(paired ? { pair: pairCfg.node === 'B' ? { A: peer, B: base } : { A: base, B: peer } } : {}) };
  };
  const pairView = (q, req) => ({ ok: true, ...pairStatus(), self: selfInfo(), fromCli: pairFromCli, defaults: PAIR_DEFAULTS, limits: PAIR_LIMITS, version: VERSION, show: engine.show.name,
    selfUrl: selfUrl(), output: outputState(), plan: plan(),
    config: { ...pairCfg, key: undefined, keySet: !!pairCfg.key, ...(q?.get?.('reveal') && isSetup(req) ? { key: pairCfg.key } : {}) } });

  // ---- output state: the full-time banner, the priority plan, KILL / RELEASE (src/look/output-state.js) ----
  const killLogged = (k, by) => {
    const message = k ? `OUTPUT KILLED · ${k.how === 'terminate' ? 'STREAM TERMINATED' : 'STOPPED'}` : 'OUTPUT RELEASED';
    log(`Outputs: ${message.toLowerCase()} (${by})`);
    engine._log({ at: engine.now(), input: 'KILL', by, cmd: null, ok: true, message: `${message}${by ? ` · ${String(by).toUpperCase()}` : ''}`.slice(0, 160) });
  };
  const showPriorities = () => Object.values(engine.show.spaces).flatMap(S => Object.entries(S.universes).map(([u, o]) => ({ u: +u, priority: o.priority })));
  const pairedOffset = () => (pairCfg.enabled && pairCfg.peer ? pairCfg.priorityOffset : null);
  const plan = () => {
    const cfg = outputs.cfg;
    return priorityPlan({ universes: showPriorities(), mode: cfg.mode, backupOffset: out?.backupOffset ?? 10, pairOffset: pairedOffset(), other: cfg.other,
      targets: outputs.view().targets.filter(t => t.enabled && t.protocol === 'sacn' && t.live).map(t => ({ name: t.name, priority: t.priority, universes: t.universes })) });
  };
  const selfUrl = () => {
    const ip = selfAddress(outputs.nics, pairCfg.peer);
    let pt = null;
    try { pt = server.address()?.port ?? null; } catch {}   // not listening yet
    return ip ? `http://${ip}${pt ? `:${pt}` : ''}` : null;
  };
  const control = () => {
    if (!mon) return null;
    const us = showUniverses(), own = {}, sources = [];
    const fresh = out?.lastSend && Date.now() - out.lastSend.at <= 1500 && !out.killed && !out.hold;
    for (const u of us) {
      const ps = fresh ? (out.lastSend.universes[u] || []).filter(p => typeof p === 'number') : [];
      if (ps.length) own[u] = Math.max(...ps);
      for (const t of mon.live(u)) if (t.cid !== mon.ownCid) sources.push({ u, priority: t.priority ?? null, name: mon.sources.get(t.cid)?.name || '' });
    }
    const peerNode = pair?.status().peer?.node || (pairCfg.node === 'A' ? 'B' : 'A');
    return controlOf({ universes: us, own, sources, self: pair ? `QLX ${pairCfg.node}` : 'QLX', names: pair ? { peer: `${sourceName()} ${peerNode}`.slice(0, 63), peerLabel: `QLX ${peerNode}` } : {} });
  };
  let outputCache = null, outputCacheAt = 0;
  const outputState = () => {
    const now = Date.now();
    if (outputCache && now - outputCacheAt < 250) return outputCache;
    const pl = plan();
    outputCache = outputStatus({ sacn: !!out, hold: !!out?.hold, kill: outputs.kill, mode: outputs.cfg.mode, lastSend: out?.lastSend || null, now,
      pair: pairStatus(), pairCfg, selfUrl: selfUrl(), other: outputs.cfg.other, control: control(), universes: showUniverses(), warnings: pl.warnings });
    outputCacheAt = now;
    return outputCache;
  };
  // KILL / RELEASE. Following with a leader answering: the leader sets it and this copy copies it back; applied here
  // at once either way, so the stop never waits on the link.
  const setKill = async (kill, by) => {
    const op = kill ? { kill: { how: kill.how, by } } : { release: true };
    let forwarded = false;
    if (pair && !pair.leading) {
      const f = await pair.sendKill(kill ? { how: kill.how, by } : null);
      forwarded = !!f.ok;
    }
    const r = outputs.edit(op);
    if (!r.ok) return r;
    killLogged(outputs.kill, by);
    outputCache = null;
    return { ok: true, message: r.message + (pair ? (forwarded ? ' · BOTH COPIES' : pair.leading ? ' · FOLLOWER COPIES IT' : ' · THIS COPY ONLY (NO LEADER)') : ''), kill: outputs.kill };
  };

  // ---- command lines: one bar per panel tab (selection, open object, history), plus RossTalk and OSC ----
  const bars = new Map();
  const barFor = (client, by = 'panel') => {
    let b = bars.get(client);
    if (!b) {
      if (bars.size > 200) bars.delete(bars.keys().next().value);
      b = new CommandLine({ engine, mode: 'edit', by });
      bars.set(client, b);
    }
    if (!engine.show.spaces[b.space]) b.space = Object.keys(engine.show.spaces)[0];
    return b;
  };
  const runLine = (bar, line, options) => {
    const r = bar.enter(line, options);
    return { ...r, bar: bar.bar(), mode: bar.mode };
  };
  // RossTalk "CMD <line>" and OSC /qlx/cmd: a typed line from a control-room box, in RUN unless it says EDIT.
  const remoteLine = (by, line, { space = null, mode = 'run' } = {}) => {
    const bar = barFor(`${by}:${mode}`, by);
    bar.setMode(mode);
    if (space) { if (!engine.show.spaces[space]) return { ok: false, message: `NO SPACE ${String(space).toUpperCase()}` }; bar.space = space; }
    // Set up in advance on the box that sends it: no question over 50 channels (nobody there to answer).
    return runLine(bar, line, { confirmed: true });
  };

  // ---- inputs ----
  const onError = (what, e) => { health[what] = { ...(health[what] || {}), error: e.message }; };
  const rtPort = opts.rosstalk === undefined ? 7788 : +opts.rosstalk;
  const ccPort = opts.closures === undefined ? 7789 : +opts.closures;
  const oscPort = opts.osc === undefined ? 8000 : +opts.osc;
  const rossTalk = cmd => fromWire(`rosstalk|${cmd.text}`, () => {
    const m = String(cmd.text).match(/^CMD\s+(.+)$/i);
    if (m) return remoteLine('rosstalk', m[1]);
    return handleRossTalkLine(engine, cmd.text, cmd.by);
  });
  const rt = rtPort ? startRossTalk(rossTalk, onError, rtPort, health) : null;
  const cc = ccPort ? startClosureUdp(cmd => fromWire(`closure|${cmd.n}|${cmd.state}`, () => handleClosureInput(engine, cmd.n, cmd.state, cmd.by)), onError, ccPort, health) : null;
  let osc = null;
  const handleOsc = (buf, by = 'osc') => {
    let msgs;
    try { msgs = decodeOsc(buf); } catch (e) { engine._log({ at: engine.now(), input: 'OSC (bad packet)', by, cmd: null, ok: false, message: String(e.message).toUpperCase() }); return [{ ok: false, message: e.message }]; }
    return msgs.map(m => {
      const q = oscRequest(m);
      const input = `OSC ${m.address}${m.args.length ? ' ' + m.args.map(a => JSON.stringify(a)).join(' ') : ''}`.slice(0, 120);
      if (q.error) { engine._log({ at: engine.now(), input, by, cmd: null, ok: false, message: q.error }); return { ok: false, message: q.error }; }
      if (q.line) return remoteLine('osc', q.line, q);
      return engine.exec(q.cmd, { input, by });
    });
  };
  if (oscPort) {
    health.osc = { port: oscPort, last: null, listening: false };
    osc = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    osc.on('message', (buf, rinfo) => { health.osc.last = Date.now(); fromWire(`osc|${buf.toString('base64')}`, () => handleOsc(buf, `osc ${rinfo.address}`)); });
    osc.on('error', e => { health.osc.error = e.message; });
    osc.bind(oscPort, () => { health.osc.listening = true; });
  }

  // ---- what the panel reads ----
  const order = {};
  // First start: QLX was started with no show and the show is still the empty one. The web UI offers the demos.
  const firstStart = () => noShowArg && !!engine.doc?._firstStart && isEmptyShow(engine.doc);
  const showSummary = () => {
    const s = engine.show;
    for (const S of Object.values(s.spaces)) order[S.id] = S.fixtures;
    // A colour palette's display colour: the first fixture in it that has one (for the PALETTES list).
    const presetColour = P => { if (P.palette !== 'color') return null; for (const v of Object.values(P.values || {})) { try { const c = swatch(v)[1]; if (c) return c; } catch {} } return null; };
    const pick = (o, f) => Object.fromEntries(Object.entries(o).map(([id, v]) => [id, f(v)]));
    const live = liveFixtures(engine.doc);
    return {
      name: s.name, seq: showSeq, warnings, firstStart: firstStart(), strobe: s.output.strobe,
      spaces: Object.values(s.spaces).map(S => ({ id: S.id, name: S.name, universes: S.universes, sync: S.sync, fade: S.fade,
        manualOnTake: S.manualOnTake, tsl: S.tsl, fixtures: S.fixtures, homePalette: S.homePalette, hasSafe: S.safe.length > 0,
        ...(S.talentPositions ? { talentPositions: S.talentPositions } : {}) })),
      fixtures: pick(s.fixtures, F => ({ label: F.label, space: F.space, universe: F.universe, address: F.address, footprint: F.mode.footprint,
        profile: F.profile, type: engine.doc?.profiles?.[F.profile]?.name || F.profile, params: [...F.params], ...(live.has(F.id) ? { live: true } : {}), ...(F.map ? { map: F.map } : {}), ...(Object.keys(F.trim).length ? { trim: F.trim } : {}),
        ranges: Object.fromEntries([...F.params].flatMap(p => {
          const slots = F.mode.slots.filter(slot => slot.param === p && slot.fixed == null);
          const ranges = slots.map(slot => [slot.min, slot.max]);
          if (p === 'cct' && F.mode.bicolour) ranges.push([F.mode.bicolour.warm, F.mode.bicolour.cool].sort((a, b) => a - b));
          if (!ranges.length) return [];
          const [min, max] = rangeOf(p);
          return [[p, [Math.max(min, ...ranges.map(r => r[0])), Math.min(max, ...ranges.map(r => r[1]))]]];
        })),
      })),
      groups: pick(s.groups, G => ({ name: G.name, number: G.number, members: G.members })),
      presets: pick(s.presets, P => ({ name: P.name, number: P.number ?? null, palette: P.palette ?? null, ...(P.gel ? { gel: P.gel } : {}), ...(presetColour(P) ? { colour: presetColour(P) } : {}) })),
      looks: pick(s.looks, L => ({ name: L.name, space: L.space, tags: L.tags || [], number: L.number, ...(L.archived ? { archived: true } : {}) })),
      overlays: pick(s.overlays, O => ({ name: O.name, space: O.space, number: O.number, hit: O.hit || null, exclusive: O.exclusive || null, merge: O.merge, priority: O.priority })),
      fx: pick(s.fx, X => ({ name: X.name, space: X.space, number: X.number, type: X.type, exclusive: X.exclusive || null, stopOnTake: !!X.stopOnTake, param: X.param || null })),
      effectsBus: {
        recipes: pick(s.effectsBus?.recipes || {}, R => ({
          name: R.name, space: R.space, kind: R.kind, type: R.type, exclusive: R.exclusive || null, param: R.param || null,
        })),
      },
      talent: pick(s.talent || {}, P => ({ name: P.name, short: P.short, tags: P.tags || [], archived: !!P.archived, rundown: P.rundown, cct: P.cct, trims: P.trims || {}, overrides: P.overrides || {}, more: P.more })),
      // Lightweight deck list so RUN can offer a multi-deck selector without a full show-doc fetch.
      decks: pick(s.decks || {}, D => ({ name: D.name, model: D.model, pages: (D.pages || []).length })),
      triggers: s.triggers,
      // What colour each fixture type can make (profile -> { kind: hs|cct|rgb|null, cct: [lo, hi], tint }): the colour picker.
      gamuts: Object.fromEntries(Object.values(s.fixtures).map(F => [F.profile, F.mode]).filter(([, m]) => m).map(([p, m]) => [p, { ...gamut(m), name: engine.doc?.profiles?.[p]?.name || p }])),
    };
  };
  let summaryCache = null;
  const summary = () => (summaryCache ||= showSummary());
  const runtimeState = () => {
    const st = engine.status();
    for (const [id, rt] of Object.entries(engine.runtime.spaces)) st[id].back = rt.prev ? rt.prev.look : undefined;
    return { seq: engine.runtime.seq, showSeq, spaces: st, saved: autoLoc ? { ...saveInfo, autoTo: autoLoc } : saveInfo, pair: pairStatus(), output: outputState() };
  };
  function showChanged() {
    showSeq++; summaryCache = null; docTag = crypto.randomUUID();
    packDir = resolvePackDir();
    if (out) out.show = engine.show;
    if (mon) for (const u of showUniverses()) mon.watch(u);
    hub?.broadcast({ type: 'show', show: summary() });
    lastState = -1;
  }
  const logEntry = e => ({ at: e.at, input: e.input, by: e.by, ok: e.ok, message: e.message || '', line: e.cmd ? safePrint(e.cmd) : '',
    space: typeof e.cmd?.space === 'string' ? e.cmd.space : null, ...(e.who ? { who: e.who } : {}) });
  const logEntries = () => (triggerLog ? triggerLog.all() : engine.log).map(logEntry);
  const safePrint = (cmd, ctx = {}) => { try { return printCommand(engine.show, cmd, ctx); } catch { return cmd.op || ''; } };
  const levels = (spaces, preview) => {
    const now = engine.now(), r = engine.resolved(now, preview ? { preview: true } : undefined), o = {};
    for (const id of spaces) if (engine.show.spaces[id]) o[id] = spaceSwatches(engine.show.spaces[id].fixtures, r[id]);
    return o;
  };
  // An Edit readout, not the live DMX or the Stage view. Untouched fields come from the base/overlays;
  // Programmer entries can show even when tally holds that layer off stage.
  const programmerLevels = spaces => {
    const now = engine.now(), { show } = engine;
    return Object.fromEntries(spaces.filter(id => Object.hasOwn(show.spaces, id)).map(id => {
      const S = show.spaces[id], rt = engine.rt(id);
      const values = resolveSpace(show, S, { ...rt, manual: [], safe: false, gm: null, blackout: false }, now, { preview: true, fx: false });
      return [id, values];
    }));
  };

  // ---- HTTP ----
  const send = (res, code, body, type = 'application/json') => {
    res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
    res.end(type === 'application/json' ? JSON.stringify(body) : body);
  };
  // Import options from the review screen: replace only for a whole show; sections and spaces from what was read.
  const importOpts = (imp, b) => ({
    mode: b.mode === 'replace' && imp.whole ? 'replace' : b.mode === 'new' && !imp.whole && (imp.spaces || []).length ? 'new' : b.mode === 'sync' ? 'sync' : 'merge',
    sections: Array.isArray(b.sections) ? b.sections.filter(s => SECTIONS.includes(s)) : SECTIONS,
    spaces: imp.spaces || [],
    showName: String(b.showName || '').trim().slice(0, 80), spaceName: String(b.spaceName || '').trim().slice(0, 60),
  });
  const readBody = (req, max = 2e6) => new Promise((ok, bad) => {
    let s = '';
    req.on('data', d => { s += d; if (s.length > max) { bad(new Error('too big')); req.destroy(); } });
    req.on('end', () => { try { ok(s ? JSON.parse(s) : {}); } catch { bad(new Error('bad JSON')); } });
  });
  // Panel live-check (check.js) imports show.js and its graph; keep this list in sync with those relative imports.
  const BROWSER_MODULES = new Set(['show.js', 'params.js', 'profile.js', 'commands.js', 'library-numbers.js', 'targets.js', 'fx.js', 'bus.js', 'resolve.js', 'swatch.js', 'colour.js', 'gels.js', 'deck.js', 'talent.js',
    'cli/parse.js', 'cli/print.js', 'cli/help.js', 'cli/aliases.js', 'cli/preview.js', 'cli/pages.js']);
  const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
  const serveFile = (res, rel) => {
    const file = path.normalize(path.join(PUBLIC, rel));
    if (!file.startsWith(PUBLIC + path.sep)) return send(res, 404, 'not found', 'text/plain');
    fs.readFile(file, (e, data) => {
      if (e) return send(res, 404, 'not found', 'text/plain');
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
      res.end(data);
    });
  };

  // Run commands from the panel. Setup edits (op config) need the unlocked Setup session; nothing else does.
  const runCommands = (cmds, req, by, ctx) => {
    const setup = isSetup(req, cmds.some(needsSetup));
    if (cmds.some(needsSetup) && !setup) return { ok: false, setup: false, message: 'SETUP PIN' };
    const echo = cmds.map(c => safePrint(c, ctx)).join(' ; ');
    const batch = cmds.find(c => c?.op === 'lookchannel' && c.changes !== undefined);
    if (batch) {
      if (cmds.length !== 1) return { ok: false, message: 'RE-RECORD MUST BE A SINGLE BATCH', echo };
      if (batch.revision !== libraryRevision()) return { ok: false, conflict: 'revision', message: 'SHOW CHANGED · REVIEW DRAFT AGAINST CURRENT VALUES', echo };
      const state = Object.hasOwn(engine.show.spaces, batch.space) && engine.rt(batch.space);
      // Include overlays fading out; the rounded display level can reach zero before the instance is finished.
      const active = batch.kind === 'look' ? state?.base?.look === batch.id : state?.overlays?.some(o => o.overlay === batch.id);
      if (state?.onAir && active && batch.confirmedOnAir !== true) return { ok: false, conflict: 'onAir', message: 'TARGET IS ON AIR · REVIEW AGAIN TO CONFIRM', echo };
    }
    let r = { ok: true };
    for (const c of cmds) {
      r = engine.exec(c, { input: `PANEL "${echo.slice(0, 100)}"`, by, setup });
      if (!r.ok) break;
    }
    return { ...r, echo };
  };

  // Release check: off unless asked for (the command line turns it on; --no-update-check turns it off).
  const updates = updateWatcher({ enabled: !!opts.updateCheck, log });
  const build = buildInfo();
  const about = () => ({
    product: 'QLX', version: VERSION, build, node: process.version, platform: `${os.platform()} ${os.arch()}`, host: os.hostname(),
    started: new Date(health.started).toISOString(), uptime: Math.round((Date.now() - health.started) / 1000),
    show: { name: engine.show.name, file: showPath || null, station: station ?? null },
    ports: { http: server.address()?.port ?? null, https: secure?.address()?.port ?? null, rosstalk: rtPort || null, closures: ccPort || null, osc: oscPort || null },
    sacn: !!out, tsl: !!tsl, viewer: viewerOn, update: updates.status(), store: store ? store.status() : null,
    https: tlsInfo && { port: secure?.address()?.port ?? null, ca: tlsInfo.caName, fingerprint: tlsInfo.caFingerprint, own: !tlsInfo.caDer, expires: tlsInfo.expires,
      names: [...tlsInfo.names.dns, ...tlsInfo.names.ips], outside: tlsInfo.outside, error: tlsError },
  });
  // The web app manifest. A kiosk's own (?kiosk=id&key=…) opens that kiosk, with its key in the start address
  // only when the key is right, because an iPad home-screen app doesn't share Safari's storage.
  const manifest = q => {
    const id = q.get('kiosk'), K = id && kioskFor(id, q.get('key'));
    const start = id && /^[a-z0-9_-]+$/i.test(id) ? `/kiosk/${id}${K ? `?key=${encodeURIComponent(q.get('key'))}` : ''}` : '/';
    const label = id ? `QLX ${(engine.show.kiosks?.[id]?.name || id).toUpperCase()}` : 'QLX';
    return {
      name: label, short_name: label.slice(0, 12), id: id ? `/kiosk/${id}` : '/', start_url: start, scope: '/',
      display: 'fullscreen', display_override: ['fullscreen', 'standalone'], orientation: 'any',
      background_color: '#07090b', theme_color: '#07090b',
      icons: [
        { src: '/look/icons/qlx-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
        { src: '/look/icons/qlx-512.png', sizes: '512x512', type: 'image/png', purpose: 'any maskable' },
      ],
    };
  };
  const locCall = async fn => {
    if (!locations) return { ok: false, message: 'LOCATIONS OFF' };
    try { return await fn(); } catch (e) { return { ok: false, code: e.code || null, message: String(e.message || e).toUpperCase().slice(0, 160) }; }
  };
  // The browser is on this machine (tests can say so with opts.sameMachine).
  const isLocal = req => (opts.sameMachine ? opts.sameMachine(req) : sameMachine(req));
  // PATHS rows. scope: SHOW (beside and named after the show file) or MACHINE. movable: false says why.
  const defaultPath = id => ({ state: `${base}.state.json`, log: `${base}.log.jsonl`, history: `${base}.history`,
    shows: path.basename(showDir) === 'shows' ? showDir : path.join(showDir, 'shows') }[id]);
  const pathRows = () => {
    const st = (p) => { try { const x = fs.statSync(p); return { exists: true, size: x.isDirectory() ? null : x.size, at: x.mtime.toISOString() }; } catch { return { exists: false }; } };
    const mirrored = store ? `DATA FOLDER MIRRORED TO ${String(remote()?.label || 'THE STORE').toUpperCase()}: MOVE IT WITH --data` : null;
    const startOpt = { state: opts.state ? '--state' : null, log: typeof opts.log === 'string' ? '--log' : null, shows: opts.library ? '--library' : null, history: null }; 
    const mov = (id, label, scope, p, note, extra = {}) => {
      const why = startOpt[id] ? `SET AT START (${startOpt[id]})` : mirrored;
      return { id, label, scope, kind: MOVABLE[id].kind, path: path.resolve(p), movable: !why, why, source: startOpt[id] ? 'START OPTION' : moved[id] ? 'MOVED' : 'DEFAULT', default: path.resolve(defaultPath(id)), note, ...st(p), ...extra };
    };
    const fixed = (id, label, scope, kind, p, why, note = null) => (p ? { id, label, scope, kind, path: path.resolve(p), movable: false, why, note, ...st(p) } : null);
    const tlsDir = !opts.https ? null : opts.cert ? path.dirname(path.resolve(opts.cert)) : opts.tlsDir || path.join(opts.data || path.join(os.homedir(), 'QLX'), 'tls');
    return [
      fixed('show', 'SHOW FILE · AUTOSAVE', 'SHOW', 'file', showPath, 'SET AT START (--show, --data). OPEN AND SAVE AS CHANGE THE SHOW, NOT THIS FILE', 'EVERY CHANGE WRITTEN HERE'),
      mov('shows', 'SHOWS FOLDER', 'MACHINE', libDir, 'SAVE AS, OPEN'),
      mov('history', 'SHOW HISTORY', 'SHOW', histDir, 'COPIES ALREADY MADE STAY IN THE OLD FOLDER'),
      mov('state', 'STATE', 'SHOW', stateFile, 'LIVE LEVELS, PROGRAMMER, OVERLAYS, FX. MOVED LIVE; OLD FILE KEPT'),
      fixed('statehist', 'STATE HISTORY', 'SHOW', 'folder', `${base}.state-history`, 'FOLLOWS THE SHOW FILE', 'RESET STATE COPIES'),
      opts.log === false ? null : mov('log', 'TRIGGER LOG', 'SHOW', logFile, 'ROLLS TO .1 .. .3 AT 5 MB; OLD FILE KEPT'),
      fixed('rev', 'SAVE VERSION', 'SHOW', 'file', revPath, 'FOLLOWS THE SHOW FILE'),
      fixed('settings', 'TABLET DEFAULTS', 'SHOW', 'file', settingsFile, 'FOLLOWS THE SHOW FILE'),
      fixed('access', 'SETUP PIN, KIOSK KEYS', 'SHOW', 'file', accessFile, 'HOLDS THE SETUP PIN: STAYS BESIDE THE SHOW FILE'),
      fixed('pair', 'PAIR', 'SHOW', 'file', pairFile, 'FOLLOWS THE SHOW FILE; START OPTIONS OVERRIDE IT'),
      fixed('paths', 'PATHS', 'SHOW', 'file', pathsFile, 'HOLDS THESE MOVES: MUST BE FOUND BESIDE THE SHOW FILE'),
      fixed('outputs', 'OUTPUTS', 'MACHINE', 'file', outputs.file, 'SET AT START (--outputs, --data)'),
      fixed('locations', 'LOCATIONS', 'MACHINE', 'file', locations?.configFile?.(), 'SET AT START (QLX_LOCATIONS_FILE, --data)'),
      fixed('tokens', 'LOCATION SIGN-INS', 'MACHINE', 'folder', locations?.tokenDir, 'BESIDE LOCATIONS; TOKENS, NOT SHOWN'),
      fixed('viewer', 'VIEWER PACK', 'SHOW', 'folder', viewerOn ? (packDir || showPack) : null, 'SET AT START (--viewer-pack) OR <show>.viewer'),
      fixed('tls', 'HTTPS CERTIFICATES', 'MACHINE', 'folder', tlsDir, 'SET AT START (--tls-dir, --cert)'),
    ].filter(Boolean);
  };
  const routes = {
    'GET /api/look': () => ({ show: summary(), state: runtimeState(), version: VERSION }),
    'GET /api/show': () => engine.doc,
    'GET /api/library': q => {
      const { show } = engine, kind = q.get('kind'), id = q.get('id');
      const section = FIELD_KINDS.includes(kind) && show[SECTION[kind]];
      if (!section || !Object.hasOwn(section, id)) return { ok: false, message: 'NO SUCH LIBRARY ITEM' };
      const item = section[id];
      const channels = (entries, htp = false) => {
        const byFixture = new Map();
        for (const e of entries) {
          if (!byFixture.has(e.f)) byFixture.set(e.f, new Map());
          const params = byFixture.get(e.f), value = entryValue(show, e);
          const previous = params.get(e.p)?.value;
          if (previous != null && (value == null || (htp && e.p === 'intensity' && value < previous))) continue;
          const palette = e.v?.preset && show.presets[e.v.preset];
          params.set(e.p, { name: e.p, value: value ?? null, source: e.source,
            ...(palette ? { palette: palette.name, paletteRef: {
              id: palette.id, number: palette.number, kind: palette.palette ?? 'all', gel: palette.gel,
            } } : {}) });
        }
        return [...byFixture].map(([fixture, params]) => ({ fixture, params: [...params.values()] }))
          .sort((a, b) => a.fixture.localeCompare(b.fixture, undefined, { numeric: true }));
      };
      const info = { ok: true, seq: showSeq, revision: libraryRevision() };
      if (kind !== 'fx') return { ...info, channels: channels(item.entries, item.merge === 'htp') };
      if (item.type === 'chase') return { ...info, steps: item.steps.map(step => channels(step.entries)) };
      const [min, max] = rangeOf(item.param);
      return { ...info, targets: item.fixtures, param: item.param, min, max, ...(item.mode === 'rel' ? { size: item.size } : { low: item.low, high: item.high }) };
    },
    'GET /api/state': () => runtimeState(),
    'GET /api/log': (q) => engine.log.slice(-Math.min(500, +(q.get('n') || 200))).map(logEntry),
    // DIAGNOSTICS > TRIGGER LOG > EXPORT: every entry still on disk (the rolled files too), as CSV or JSON.
    'GET /api/log/export': (q) => {
      const csv = q.get('format') === 'csv', rows = logEntries();
      return { download: { name: `qlx-trigger-log-${stamp()}.${csv ? 'csv' : 'json'}`, type: csv ? 'text/csv; charset=utf-8' : undefined,
        body: csv ? logCsv(rows) : JSON.stringify(rows, null, 1) } };
    },
    // DIAGNOSTICS > EXPORT: a report to keep or send. part: overview (health, spaces, warnings), sacn, or all (with the log).
    'GET /api/diagnostics/export': (q) => {
      const part = ['overview', 'sacn'].includes(q.get('part')) ? q.get('part') : 'all';
      const report = { product: 'QLX', report: part, exportedAt: new Date().toISOString(), about: about(), health: routes['GET /api/health']() };
      if (part !== 'sacn') Object.assign(report, { state: runtimeState(), warnings });
      if (part !== 'overview') report.sacn = mon ? mon.snapshot({ universe: null }) : { disabled: true };
      if (part === 'all') report.log = logEntries();
      return { download: { name: `qlx-diagnostics-${part}-${stamp()}.json`, body: JSON.stringify(report, null, 1) } };
    },
    'GET /api/levels': (q) => ({ spaces: levels((q.get('space') || Object.keys(engine.show.spaces).join(',')).split(','), q.get('stage') === '1') }),
    'GET /api/preview': (q) => {
      const sp = q.get('space'), look = q.get('look') || null;
      const now = engine.now(), r = engine.preview(sp, look, now);
      if (!r) return { ok: false, message: 'NO SUCH SPACE OR LOOK' };
      const fixtures = engine.show.spaces[sp].fixtures;
      // Use the same timestamp so unrelated FX/fades cannot move between comparison frames.
      return { ok: true, space: sp, look, ...spaceSwatches(fixtures, r), program: spaceSwatches(fixtures, engine.space(sp, now)) };
    },
    // A space's PROGRAMMER and MANUAL, entry by entry, with the value each shows now (the PROGRAMMER page).
    'GET /api/layers': (q) => {
      const sp = q.get('space'), rt = engine.rt(sp);
      if (!rt) return { ok: false, message: 'NO SUCH SPACE' };
      const row = e => {
        const value = engine.layerValue(e);
        return { f: e.f, p: e.p, v: Number.isFinite(value) ? Math.round(value * 10) / 10 : null, ...(e.v?.preset ? { preset: e.v.preset } : {}) };
      };
      const kept = e => !e.out;
      return { ok: true, space: sp, programmer: rt.programmer.filter(kept).map(row), manual: rt.manual.filter(kept).map(row) };
    },
    // A line to commands without running it: the trigger editor types a trigger the way the command line does.
    'POST /api/parse': (q, b) => {
      const sp = engine.show.spaces[b.space] ? b.space : Object.keys(engine.show.spaces)[0];
      const p = parse(String(b.line || ''), { space: sp, mode: 'run', selection: [], open: null }, engine.show);
      if (!p.ok) return { ok: false, message: p.message, echo: p.echo, incomplete: !!p.incomplete, at: p.at };
      const cmds = p.commands.map(c => ({ ...c, ...(c.space == null && ['release', 'back', 'panic', 'gm', 'blackout', 'onair'].includes(c.op) ? { space: sp } : {}) }));
      if (b.playback && cmds.some(c => !PLAYBACK_OPS.has(c.op))) return { ok: false, message: 'TRIGGERS CARRY PLAYBACK COMMANDS ONLY', echo: p.echo };
      if (!cmds.length) return { ok: false, message: 'NOTHING TO RUN', echo: p.echo };
      return { ok: true, echo: p.echo, commands: cmds };
    },
    // A trigger's stored commands as the line that types them (the TRIGGERS page shows lines, not JSON).
    'POST /api/print': (q, b) => ({ ok: true, lines: (Array.isArray(b.cmds) ? b.cmds.slice(0, 500) : []).map(c => (Array.isArray(c) ? c.map(x => safePrint(x)).join(' ; ') : safePrint(c))) }),
    'GET /api/health': () => ({ ...health, now: Date.now(), sacn: out ? { ...out.stats, universes: Object.values(engine.show.spaces).flatMap(S => Object.keys(S.universes).map(Number)), rateHz: engine.show.output.rateHz, outputs: outputs.view().summary } : { disabled: true },
      tsl: tsl ? { destinations: tsl.status, spaces: Object.values(engine.show.spaces).filter(S => S.tsl).map(S => S.id) } : { disabled: true }, clients: hub?.clients.size ?? 0, showFile: path.relative(ROOT, path.resolve(showPath)), warnings: warnings.length }),
    // Companion (generic HTTP / JSON): flat variables, one per thing a button wants to light up.
    // ---- Stream Decks (deck.js): a key press from Companion or RUN > DECK, the dials, the Companion build sheet ----
    'GET /api/deck/press': async (q, b, req) => {
      const d = engine.show.decks?.[q.get('deck')], pg = d?.pages[Number(q.get('page'))], k = Number(q.get('key'));
      // Companion exports since Dec 15 carry the key's action (do=look&id=...): the press does what the button says,
      // on whichever server Companion points at, even where that server's saved deck layout differs or is missing.
      const own = keyFromQuery(engine.show, q);
      const key = own && !own.error ? own : own?.error ? null : pg?.keys[k];
      if (!key) {
        // Refused presses are logged (with where they came from) and answer 404, so Companion's connection shows
        // the error instead of the key silently doing nothing.
        const message = own?.error || (!d ? `NO DECK ${String(q.get('deck') || '').toUpperCase().slice(0, 40)} ON THIS SERVER` : 'NO SUCH KEY ON THIS SERVER');
        const from = String(req?.socket?.remoteAddress || '').replace(/^::ffff:/, '');
        engine._log({ at: engine.now(), input: `DECK ${String(q.get('deck') || '?').slice(0, 40)} PAGE ${Number(q.get('page')) + 1} KEY ${k + 1}`, by: String(q.get('by') || `deck${from ? ` ${from}` : ''}`).slice(0, 60), cmd: null, ok: false, message });
        return { __status: 404, ok: false, message };
      }
      const deckName = d?.name || q.get('deck') || 'COMPANION', pageName = pg?.name || `PAGE ${Number(q.get('page')) + 1}`;
      if (key.do === 'page') return { ok: true, page: key.page, message: `PAGE ${key.page + 1}` };
      const by = String(q.get('by') || `deck ${d?.id || q.get('deck') || 'companion'}`).slice(0, 60);
      if (key.do === 'pair') return { ok: true, message: pairText(pairStatus()) };
      if (key.do === 'handover') {
        const input = `DECK ${deckName} ${pageName} KEY ${k + 1}`;
        if (!pair) return { ok: false, message: 'NOT PAIRED' };
        if (!handoverArmed()) { handoverArmedAt = Date.now(); return { ok: true, armed: true, message: 'HAND OVER ARMED · PRESS AGAIN' }; }
        handoverArmedAt = 0;
        const r = await pair.handover(by);
        engine._log({ at: engine.now(), input, by, cmd: null, ok: r.ok, message: `HAND OVER · ${r.message}` });
        return { ...r, pair: pairStatus() };
      }
      // A saved deck key is set up in advance: no question over 50 channels.
      if (key.do === 'line') return runLine(barFor(`deck:${d?.id || 'companion'}`, by), key.line, { confirmed: true });
      const cmd = keyCommand(engine.show, engine.status(), key);
      if (!cmd) return { ok: false, message: 'NOTHING TO DO' };
      const echo = safePrint(cmd, { mode: 'run', space: q.get('space') });
      return { ...engine.exec(cmd, { input: `DECK ${deckName} ${pageName} KEY ${k + 1}`, by }), echo };
    },
    // A dial walks a space's looks (turn moves the pointer, nothing changes on stage) and takes the one shown (push).
    'GET /api/deck/dial': q => {
      const d = engine.show.decks?.[q.get('deck')], i = Number(q.get('dial')), sp = d?.dials?.[i];
      if (!sp || !engine.show.spaces[sp]) return { ok: false, message: 'NO SUCH DIAL' };
      const looks = Object.entries(engine.show.looks).filter(([, L]) => L.space === sp && !L.archived).map(([id]) => id); // ARCHIVED: off the dial
      if (!looks.length) return { ok: false, message: 'NO LOOKS' };
      const key = `${d.id}:${i}`, live = engine.status()[sp]?.look;
      let pos = dialPos.has(key) ? dialPos.get(key) : Math.max(0, looks.indexOf(live));
      if (q.get('step')) pos = (((pos + Math.trunc(Number(q.get('step')) || 0)) % looks.length) + looks.length) % looks.length;
      dialPos.set(key, pos);
      const id = looks[pos], text = `${engine.show.looks[id].name}${id === live ? ' · LIVE' : ''}`;
      if (q.get('push')) {
        const cmd = { op: 'fire', space: sp, look: id };
        const echo = safePrint(cmd, { mode: 'run', space: q.get('space') });
        const r = engine.exec(cmd, { input: `DECK ${d.name} DIAL ${i + 1}`, by: `deck ${d.id}` });
        return { ...r, text, echo };
      }
      return { ok: true, text, look: id };
    },
    'GET /api/deck/companion': (q, b, req) => {
      const d = engine.show.decks?.[q.get('deck')]; if (!d) return { ok: false, message: 'NO SUCH DECK' };
      const base = companionBase(q, req);
      return { download: { name: `companion-${d.id}.md`, type: 'text/markdown; charset=utf-8', body: companionSheet(engine.show, d.id, d, base) } };
    },
    // Companion 5.x import files: one deck page (page = 0-based), and the trigger that polls /api/companion for
    // key feedback. key=1 adds the x-qlx-companion-key header, read from $(custom:qlx_key) on the Companion side.
    // Paired: the files reach both copies (src/look/companion-export.js). peer= gives Companion's address for the
    // other copy when it differs from the pair link's; pair=0 exports for this copy alone.
    'GET /api/deck/companion-export': (q, b, req) => {
      const d = engine.show.decks?.[q.get('deck')]; if (!d) return { ok: false, message: 'NO SUCH DECK' };
      const n = Number(q.get('page') || 0);
      if (!Number.isInteger(n) || !d.pages?.[n]) return { ok: false, message: 'NO SUCH PAGE' };
      const opts = companionOpts(q, req);
      const name = `qlx-${fileSlug(d.id)}-p${n + 1}-${fileSlug(d.pages[n].name || '')}.companionconfig`;
      return { download: { name, body: JSON.stringify(companionPageExport(engine.show, d.id, d, n, opts), null, 1) } };
    },
    // Every page of the deck in one Companion 'full' file (pages numbered from start=, default 1), with the tally
    // poll trigger and the qlx custom variables.
    'GET /api/deck/companion-export-all': (q, b, req) => {
      const d = engine.show.decks?.[q.get('deck')]; if (!d) return { ok: false, message: 'NO SUCH DECK' };
      if (!d.pages?.length) return { ok: false, message: 'NO PAGES' };
      const start = Number(q.get('start') || 1);
      if (!Number.isInteger(start) || start < 1) return { ok: false, message: 'BAD START PAGE' };
      const opts = { ...companionOpts(q, req), start };
      const name = `qlx-${fileSlug(d.id)}-all-pages.companionconfig`;
      return { download: { name, body: JSON.stringify(companionDeckExport(engine.show, d.id, d, opts), null, 1) } };
    },
    'GET /api/deck/companion-poll': (q, b, req) => {
      const opts = companionOpts(q, req);
      return { download: { name: opts.pair ? 'qlx-tally-poll-pair.companionconfig' : 'qlx-tally-poll.companionconfig', body: JSON.stringify(companionPollExport(opts), null, 1) } };
    },
    'GET /api/companion': () => {
      const st = engine.status(), v = {};
      for (const [id, s] of Object.entries(st)) {
        v[`${id}_look`] = s.look || ''; v[`${id}_look_name`] = s.look ? engine.show.looks[s.look]?.name || s.look : 'HOME';
        v[`${id}_onair`] = s.onAir ? 1 : 0; v[`${id}_safe`] = s.safe ? 1 : 0; v[`${id}_blackout`] = s.blackout ? 1 : 0; v[`${id}_gm`] = s.gm;
        v[`${id}_programmer`] = s.programmer; v[`${id}_manual`] = s.manual;
        v[`${id}_overlays`] = s.overlays.map(o => o.overlay).join(' '); v[`${id}_fx`] = s.fx.map(o => o.fx).join(' '); v[`${id}_fx_running`] = s.fx.length ? 1 : 0;
        v[`${id}_bus`] = (s.bus || []).map(o => o.recipe).join(' '); v[`${id}_fxgm`] = s.fxgm ?? 100;
      }
      for (const [id, L] of Object.entries(engine.show.looks)) v[`look_${id}`] = st[L.space].look === id ? 1 : 0;
      for (const [id, O] of Object.entries(engine.show.overlays)) v[`overlay_${id}`] = st[O.space].overlays.some(o => o.overlay === id) ? 1 : 0;
      for (const [id, X] of Object.entries(engine.show.fx)) v[`fx_${id}`] = st[X.space].fx.some(o => o.fx === id) ? 1 : 0;
      for (const [id, R] of Object.entries(engine.show.effectsBus?.recipes || {})) {
        v[`bus_${id}`] = st[R.space].bus?.some(o => o.recipe === id) ? 1 : 0;
      }
      companionN = (companionN + 1) % 1e9;
      const os = outputState();
      v.out_state = os.label; v.out_live = os.state === 'live' ? 1 : 0; v.out_killed = os.kill ? 1 : 0; v.out_priority = os.priority ?? ''; v.out_text = outputText(os);
      return Object.assign(v, companionPairVars(pairStatus(), companionN, handoverArmed()));
    },
    'POST /api/command': (q, b, req) => {
      const cmds = Array.isArray(b.cmds) ? b.cmds : b.cmd ? [b.cmd] : [];
      if (!cmds.length) return { ok: false, message: 'NO COMMAND' };
      if (cmds.some(cmd => cmd?.op === 'lookchannels')) return { ok: false, message: 'BATCH CHANNEL EDITS NEED AN OPEN LIBRARY ITEM' };
      return runCommands(cmds, req, String(b.by || 'panel').slice(0, 40), {
        mode: b.mode === 'run' ? 'run' : 'edit',
        space: typeof b.space === 'string' && Object.hasOwn(engine.show.spaces, b.space) ? b.space : undefined,
      });
    },
    // The command line. client: a tab's id; line, or answer: n, or mode: edit|run, or space.
    'POST /api/cmd': (q, b, req) => {
      const client = String(b.client || '').slice(0, 64);
      if (!client) return { ok: false, message: 'NO CLIENT' };
      const bar = barFor(client, String(b.by || 'panel').slice(0, 40));
      if (b.fixturePick !== undefined && b.expectedShow !== showSeq) return { ok: false, message: 'CHANNEL SELECTION TARGET CHANGED' };
      if (b.libraryChannels !== undefined || b.librarySelection !== undefined) {
        const selecting = b.librarySelection !== undefined;
        const payload = selecting ? b.librarySelection : b.libraryChannels;
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { ok: false, message: 'INVALID LIBRARY CHANNEL REQUEST' };
        const scope = { expectedOpen: b.expectedOpen, showMatches: b.expectedShow === showSeq };
        const r = selecting ? bar.selectLibraryChannels(payload, scope) : bar.editChannels(payload, scope);
        return { ...r, bar: bar.bar(), mode: bar.mode };
      }
      if (b.mode) bar.setMode(b.mode);
      if (b.ui !== undefined) bar.ui = ['run', 'edit', 'setup'].includes(b.ui) ? b.ui : null;
      if (b.space) { if (!engine.show.spaces[b.space]) return { ok: false, message: `NO SPACE ${String(b.space).toUpperCase()}` }; bar.space = b.space; }
      if (b.fixturePick !== undefined) {
        const pick = b.fixturePick;
        const result = pick && typeof pick === 'object' && !Array.isArray(pick) ? bar.pickFixtures(pick) : { ok: false, message: 'INVALID FIXTURE SELECTION' };
        return { ...result, bar: bar.bar(), mode: bar.mode };
      }
      if (b.clear === 'selection') bar.clearSelection();
      if (b.clear === 'open') bar.setOpen(null);
      if (b.answer != null) return { ...bar.answer(+b.answer, { setup: isSetup(req) }), bar: bar.bar(), mode: bar.mode };
      if (b.line == null) return { ok: true, bar: bar.bar(), mode: bar.mode, history: bar.history.slice(0, 20) };
      const expectedOpen = b.expectedShow !== undefined && b.expectedShow !== showSeq ? null : b.expectedOpen;
      return runLine(bar, String(b.line).slice(0, 500), { expectedOpen, expectedItem: b.expectedItem, setup: isSetup(req) });
    },
    // ---- show files: export, history, restore, import ----
    // What a palette holds, fixture by fixture (PALETTES > preset detail). Edits go back as { op: 'palvalue' }.
    'GET /api/preset': q => {
      const CLS = { intensity: 0, color: 1, other: 2 };
      const id = q.get('id'), P = engine.doc?.presets?.[id];
      if (!P || !engine.show.presets[id]) return { ok: false, message: 'NO SUCH PRESET' };
      const per = {};
      for (const [k, v] of rawValues(engine.show, P.values)) { const [f, p] = k.split('\u0000'); (per[f] ||= {})[p] = v; }
      // By fixture type: values every fixture of that type gets unless it has its own (shown greyed, marked TYPE).
      const byTypeOf = f => { const F = engine.show.fixtures[f], tv = P.profiles?.[F.profile]; return tv ? Object.fromEntries(Object.entries(tv).filter(([p]) => F.params.has(p))) : {}; };
      for (const F of Object.values(engine.show.fixtures)) if (P.profiles?.[F.profile] && Object.keys(byTypeOf(F.id)).length) per[F.id] ||= {};
      const order = new Map(Object.values(engine.show.spaces).flatMap(S => S.fixtures).map((f, i) => [f, i]));
      const fixtures = Object.keys(per).filter(f => engine.show.fixtures[f]).sort((a, b) => (order.get(a) ?? 1e9) - (order.get(b) ?? 1e9));
      const used = new Set(fixtures.flatMap(f => [...Object.keys(per[f]), ...Object.keys(byTypeOf(f))]));
      const mentions = (node, pid) => {
        if (!node || typeof node !== 'object') return false;
        if (node.preset === pid) return true;
        return (Array.isArray(node) ? node : Object.values(node)).some(v => mentions(v, pid));
      };
      const named = (bag, only) => Object.entries(bag || {}).filter(([, v]) => mentions(only ? v?.[only] : v, id)).map(([, v]) => v.name).filter(Boolean);
      const doc = engine.doc || {};
      return { ok: true, id, name: P.name ?? id, number: P.number ?? null, palette: P.palette ?? 'all', gel: P.gel ?? null,
        usedBy: { looks: named(doc.looks, 'set'), overlays: named(doc.overlays, 'set'), fx: named(doc.fx) },
        // Columns grouped INTENSITY, COLOUR, OTHER (zoom, strobe, raw slots…), each in a set order.
        params: [...used].sort((a, b) => CLS[classOf(a)] - CLS[classOf(b)] || (PARAMS.indexOf(a) + 1 || 99) - (PARAMS.indexOf(b) + 1 || 99) || a.localeCompare(b)),
        classes: Object.fromEntries([...used].map(p => [p, classOf(p)])),
        rows: fixtures.map(f => { const F = engine.show.fixtures[f]; return { f, label: F.label, space: F.space, profile: F.profile, params: [...F.params], values: per[f], type: byTypeOf(f) }; }),
        byType: Object.entries(P.profiles || {}).map(([profile, values]) => ({ profile, name: engine.doc.profiles?.[profile]?.name || profile, values })),
        groups: Object.keys(P.values || {}).filter(t => engine.show.groups[t]).map(t => engine.show.groups[t].number != null ? `GROUP ${engine.show.groups[t].number}` : `GROUP ${engine.show.groups[t].name}`) };
    },
    'GET /api/show/export': q => ({ download: { name: q.get('name') && libSlug(q.get('name')) ? `${libSlug(q.get('name'))}.qlx.json` : `${String(engine.doc?.name || 'show').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'show'}-${stamp()}.qlx.json`, body: JSON.stringify(engine.doc, null, 1) } }),
    // ---- SETTINGS > SYSTEM > PATHS (src/look/paths.js): every file QLX writes; four can move (Setup PIN).
    'GET /api/paths': (q, b, req) => ({ ok: true, rows: pathRows(), openFolder: isLocal(req) && hasDesktop(), base: showDir, file: pathsFile }),
    'POST /api/paths': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const id = String(b.id || ''), row = pathRows().find(r => r.id === id);
      if (!row) return { ok: false, message: 'NO SUCH PATH' };
      if (!row.movable) return { ok: false, message: row.why || 'THIS PATH CAN\'T MOVE' };
      const target = b.reset ? defaultPath(id) : null;
      const others = pathRows().filter(r => r.id !== id && r.path).map(r => r.path);
      const c = checkNewPath(id, target || b.path, { base: showDir, others, forbid: [ROOT] });
      if (!c.ok) return c;
      if (path.resolve(c.path) === path.resolve(row.path)) return { ok: true, message: 'NO CHANGE', rows: pathRows() };
      if (id === 'state' && fs.existsSync(c.path) && !b.overwrite) return { ok: false, exists: true, message: 'A FILE IS THERE: REPLACE IT WITH THE RUNNING STATE?' };
      try {
        // The running state is written to the new file before QLX switches to it: nothing is dropped. The old file stays.
        if (id === 'state') { writeJsonAtomic(c.path, engine.state()); stateFile = c.path; savedSeq = engine.runtime.seq; }
        else if (id === 'log') { triggerLog = openTriggerLog(c.path, { onError: e => warn(`Trigger log: ${e.message}`) }); logFile = c.path; }
        else if (id === 'history') { histDir = c.path; histNameCache.clear(); }
        else if (id === 'shows') { libDir = c.path; }
        if (b.reset) delete moved[id]; else moved[id] = c.path;
        writeJsonAtomic(pathsFile, moved);
      } catch (e) { return { ok: false, message: `NOT MOVED: ${e.code || e.message}` }; }
      log(`Paths: ${MOVABLE[id].label} now ${c.path}`);
      return { ok: true, message: `${MOVABLE[id].label} · ${c.path}`, rows: pathRows() };
    },
    'POST /api/paths/open': (q, b, req) => {
      if (!isLocal(req) || !hasDesktop()) return { ok: false, message: 'OPEN FOLDER: ONLY ON THE QLX MACHINE ITSELF' };
      const row = pathRows().find(r => r.id === String(b.id || ''));
      if (!row || !row.path) return { ok: false, message: 'NO SUCH PATH' };
      const dir = row.kind === 'folder' ? row.path : path.dirname(row.path);
      if (!fs.existsSync(dir)) return { ok: false, message: 'FOLDER NOT MADE YET' };
      (opts.openFolder || openFolder)(dir);
      return { ok: true, message: `OPENED ${dir}` };
    },
    'GET /api/show/history': () => ({ ok: true, dir: path.resolve(histDir), showFile: path.resolve(showPath), library: libDir,
      current: { show: engine.doc?.name ?? null, savedAs: revInfo.name || null }, items: listHistory() }),
    // AUTOSAVE: every change is written to the show file as it is made (and uploaded by the store, when there is one).
    // SAVE: write the show where it is saved (the show file, and its shows-folder file after SAVE AS / OPEN), with a
    // quiet copy in HISTORY. SAVE AS: a name and a place: the shows folder (server), or this computer (the browser
    // downloads /api/show/export?name=). No PIN: neither changes the live show.
    'GET /api/show/saved': () => ({ ok: true, file: showPath, library: libDir, autosave: autosaveInfo(), ...saveInfo }),
    // local: the browser is on this machine (SAVE AS > THIS COMPUTER can then write to a folder typed here).
    'GET /api/show/library': (q, b, req) => { const local = isLocal(req); return { ok: true, dir: libDir, sep: path.sep, remote: remote(), autosave: autosaveInfo(), items: listLibrary(), savedAs: revInfo.name || null,
      local, ...(local ? { home: os.homedir(), localFolder: locations?.localFolder || null } : {}) }; },
    // SAVE AS > THIS COMPUTER > FOLDER: a copy of the show into a folder on this machine, for a browser on this machine
    // only (anyone else gets a download). The live show and where SAVE writes are unchanged.
    'POST /api/show/saveto': (q, b, req) => {
      if (!isLocal(req)) return { ok: false, message: 'FOLDER: ONLY IN A BROWSER ON THE QLX MACHINE' };
      const slug = libSlug(b.name), dir = String(b.dir ?? '').trim();
      if (!slug) return { ok: false, message: 'NAME REQUIRED' };
      if (!dir || !path.isAbsolute(dir)) return { ok: false, message: 'FULL FOLDER PATH REQUIRED' };
      const file = path.join(path.resolve(dir), `${slug}.qlx.json`);
      if (path.resolve(file) === path.resolve(showPath)) return { ok: false, message: 'THAT IS THE LIVE SHOW FILE' };
      if (fs.existsSync(file) && !b.overwrite) return { ok: false, exists: true, file, message: `${slug.toUpperCase()}.QLX.JSON IS ALREADY THERE` };
      try { writeJsonAtomic(file, engine.doc); } catch (e) { return { ok: false, message: `NOT SAVED: ${e.code || e.message}` }; }
      return { ok: true, file, message: `SAVED A COPY: ${file}` };
    },
    'POST /api/show/save': () => saveShowTo(revInfo.name || null, 'saved'),
    'POST /api/show/saveas': (q, b) => {
      const name = String(b.name ?? '').trim().slice(0, 64);
      if (!libSlug(name)) return { ok: false, message: 'NAME REQUIRED' };
      if (fs.existsSync(libFile(name)) && !b.overwrite && libSlug(name) !== revInfo.name) return { ok: false, exists: true, message: `${libSlug(name).toUpperCase()} EXISTS IN THE SHOWS FOLDER` };
      return saveShowTo(libSlug(name), `saved as ${name}`);
    },
    'GET /api/show/copy': q => { const f = histFile(q.get('file')); return f ? { download: { name: f, body: fs.readFileSync(path.join(histDir, f), 'utf8') } } : { ok: false, message: 'NO SUCH COPY' }; },
    // ---- remote locations (src/look/locations.js). SAVE needs no PIN (as SAVE AS); OPEN and sign-in need Setup.
    'GET /api/locations': async () => (locations ? { ok: true, items: await locations.list(), problems: locations.problems } : { ok: true, items: [], problems: [] }),
    'GET /api/locations/files': async q => locCall(async () => ({ ok: true, loc: q.get('loc'), items: await locations.files(q.get('loc')) })),
    'POST /api/locations/save': async (q, b) => locCall(async () => {
      const r = await locations.save(String(b.loc || ''), b.name, engine.doc, { replace: b.replace === true });
      return { ok: true, message: `SAVED TO ${r.label}`, ...r };
    }),
    'POST /api/locations/open': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      return locCall(async () => {
        const doc = await locations.open(String(b.loc || ''), String(b.file || ''));
        const kept = snapshot(engine.doc, `before open ${b.file}`);
        const r = engine.replaceDoc(doc, `OPENED ${String(b.file).replace(/\.qlx\.json$/, '').toUpperCase()}`);
        return r.ok ? { ...r, kept } : r;
      });
    },
    'POST /api/locations/connect': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      return locCall(async () => ({ ok: true, auth: await locations.connect(String(b.loc || '')) }));
    },
    'POST /api/locations/finish': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      return locCall(async () => ({ ok: true, auth: await locations.finish(String(b.loc || ''), b.code) }));
    },
    'POST /api/locations/disconnect': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      return locCall(async () => ({ ok: true, auth: locations.disconnect(String(b.loc || '')) }));
    },
    // Config (locations.json): Setup PIN. Secrets are never sent back; a blank secret on EDIT keeps the saved one.
    'GET /api/locations/config': async (q, b, req) => {
      if (!isSetup(req)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!locations) return { ok: false, message: 'LOCATIONS OFF' };
      try { return { ok: true, ...(await locations.configViewShown()) }; } catch (e) { return { ok: false, message: String(e.message || e) }; }
    },
    'POST /api/locations/config': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      return locCall(async () => {
        const r = locations.editConfig({ op: b.op, loc: b.loc, id: b.id != null ? String(b.id).toLowerCase() : undefined, detect: b.detect, syncFolder: b.syncFolder, localFolder: b.localFolder, autosave: b.autosave });
        const what = { add: 'ADDED', edit: 'SAVED', remove: 'REMOVED', detect: b.detect ? 'SYNC FOLDERS SHOWN' : 'SYNC FOLDERS HIDDEN', syncFolder: `SYNC SUBFOLDER ${String(r.syncFolder || '').toUpperCase()}`,
          localFolder: r.localFolder ? `LOCAL FOLDER ${r.localFolder}` : 'LOCAL FOLDER · DOCUMENTS',
          autosave: r.autosave ? `AUTOSAVE ALSO TO ${String(locations.get(r.autosave)?.label || r.autosave).toUpperCase()}` : 'AUTOSAVE · SHOW FILE ONLY' }[b.op];
        if (b.op === 'autosave') { autoLoc = null; if (r.autosave) autosaveNow(); }
        return { ...r, message: r.id ? `${what} ${String(r.id).toUpperCase()}` : what, problems: locations.problems };
      });
    },
    'POST /api/locations/test': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      return locCall(() => locations.test(b.loc, b.id != null ? String(b.id).toLowerCase() : null));
    },
    'POST /api/locations/reload': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!locations) return { ok: false, message: 'LOCATIONS OFF' };
      locations.load();
      return { ok: true, problems: locations.problems };
    },
    // ---- demos (examples/), and a new empty show. Opening one replaces the show with a copy; the current show goes
    // to HISTORY first. The Setup PIN is asked as for OPEN SHOW, except on a first start (nothing there to lose).
    'GET /api/demos': () => ({ ok: true, firstStart: firstStart(), kinds: SHOW_KINDS, items: listDemos(opts.examples).map(({ file, ...d }) => d) }),
    'POST /api/show/demo': (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const r0 = readDemo(b.id, opts.examples); if (!r0) return { ok: false, message: 'NO SUCH DEMO' };
      const kept = isEmptyShow(engine.doc) ? null : snapshot(engine.doc, `before demo ${r0.demo.id}`);
      const r = engine.replaceDoc(r0.doc, `OPENED DEMO ${r0.demo.name.toUpperCase()}`);
      if (r.ok) forgetSavedAs();
      return r.ok ? { ...r, kept } : r;
    },
    'POST /api/show/new': (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const space = String(b.space || '').trim().slice(0, 40), name = String(b.name || '').trim().slice(0, 80);
      if (!space) return { ok: false, message: 'NAME THE SPACE FIRST (FOR EXAMPLE STUDIO, CHAPEL, STAGE)' };
      const showKind = String(b.showKind || '').trim().slice(0, 40);
      const venue = String(b.venue || b.location?.venue || '').trim().slice(0, 80);
      const site = String(b.site || b.location?.site || '').trim().slice(0, 80);
      const location = venue || site ? { ...(venue ? { venue } : {}), ...(site ? { site } : {}) } : (typeof b.location === 'string' ? b.location.trim().slice(0, 120) : (b.location && typeof b.location === 'object' ? b.location : null));
      const kept = isEmptyShow(engine.doc) ? null : snapshot(engine.doc, 'before new show');
      const r = engine.replaceDoc(emptyShow({ showName: name || 'New show', spaceName: space, showKind, location }), 'NEW SHOW');
      if (r.ok) forgetSavedAs();
      return r.ok ? { ...r, kept } : r;
    },
    // Show wizard: guided new show (kind, location, universe allocation, optional demo presets).
    'POST /api/show/wizard': (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const name = String(b.name || '').trim().slice(0, 80);
      if (!name) return { ok: false, message: 'NAME THE SHOW' };
      const showKind = String(b.showKind || '').trim().slice(0, 40);
      const venue = String(b.venue || b.location?.venue || '').trim().slice(0, 80);
      const site = String(b.site || b.location?.site || '').trim().slice(0, 80);
      const note = String(b.note || b.location?.note || '').trim().slice(0, 200);
      const location = venue || site || note ? { ...(venue ? { venue } : {}), ...(site ? { site } : {}), ...(note ? { note } : {}) } : null;
      const fromDemo = b.fromDemo ? String(b.fromDemo).trim().slice(0, 80) : null;
      const spaces = Array.isArray(b.spaces) ? b.spaces.map(s => ({
        name: String(s?.name || '').trim().slice(0, 60),
        from: Math.max(1, Math.min(63999, Number(s?.from) || 1)),
        to: Math.max(1, Math.min(63999, Number(s?.to) || Number(s?.from) || 1)),
      })).filter(s => s.name) : null;
      const built = wizardShow({ name, showKind, location, fromDemo, spaces: fromDemo ? null : spaces, dir: opts.examples });
      if (!built.ok) return { ok: false, message: built.message };
      const kept = isEmptyShow(engine.doc) ? null : snapshot(engine.doc, 'before wizard');
      const r = engine.replaceDoc(built.doc, built.message || (fromDemo ? `WIZARD · DEMO ${String(built.fromDemo?.name || fromDemo).toUpperCase()}` : 'WIZARD · NEW SHOW'));
      if (r.ok) forgetSavedAs();
      return r.ok ? { ...r, kept, fromDemo: built.fromDemo?.id || null, message: built.message || r.message } : r;
    },
    'POST /api/show/restore': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const f = histFile(b.file); if (!f) return { ok: false, message: 'NO SUCH COPY' };
      const doc = readJson(path.join(histDir, f)); if (!doc) return { ok: false, message: 'THAT COPY CAN\'T BE READ' };
      const kept = snapshot(engine.doc, 'before restore');
      const r = engine.replaceDoc(doc, 'RESTORED');
      if (r.ok) forgetSavedAs();
      return r.ok ? { ...r, kept } : r;
    },
    'POST /api/import/read': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      // One file (name, data), or several read together (files: [{ name, data }]): an Eos CSV export with its .asc.
      const many = Array.isArray(b.files) ? b.files.slice(0, 4).map(f => ({ name: String(f?.name || 'file').slice(0, 200), buf: Buffer.from(String(f?.data || ''), 'base64') })) : [];
      const name = many.length ? many.map(f => f.name).join(' + ') : String(b.name || 'file').slice(0, 200);
      const buf = many.length ? many[0].buf : Buffer.from(String(b.data || ''), 'base64');
      if (!buf.length || many.some(f => !f.buf.length)) return { ok: false, message: 'EMPTY FILE' };
      // A QLX show file is not an import: OPEN SHOW takes it whole (preview, then take).
      let fmt = null; try { fmt = detect(many.length ? many[0].name : name, buf); } catch { fmt = null; }
      if (fmt === 'qlx' && !many.length) return { ok: false, use: 'open', message: 'QLX SHOW FILE: USE OPEN SHOW' };
      let imp;
      try { imp = readImport({ name: many.length ? many[0].name : name, buf, files: many.slice(1), options: b.options || {}, current: engine.doc }); } catch (e) { return { ok: false, message: String(e.message).toUpperCase() }; }
      // The viewer room from the same Eos ASCII (Augment3d positions). Only with the viewer add-on installed.
      if (rooms && imp.asc) {
        try { imp.room = rooms.roomFromAsc(imp.asc, { spaceId: (imp.spaces || [])[0] || 'space', name: imp.title || null }); } catch (e) { imp.room = { spec: null, placed: 0, notes: [`room: ${e.message}`] }; }
      }
      delete imp.asc;
      for (const [k, v] of imports) if (Date.now() - v.at > 30 * 60_000) imports.delete(k);
      while (imports.size >= 5) imports.delete(imports.keys().next().value);
      const id = crypto.randomUUID();
      imports.set(id, { ...imp, name, at: Date.now() });
      const mode = imp.whole ? 'replace' : 'merge';
      const sections = SECTIONS.filter(s => imp.show[s] && typeof imp.show[s] === 'object' && Object.keys(imp.show[s]).length);
      const room = imp.room ? { placed: imp.room.placed, notes: imp.room.notes.slice(0, 8), replaces: packDir ? (readRoom(packDir) ? 'room' : 'pack') : null } : null;
      return { ok: true, id, name, format: imp.format, label: imp.label, report: imp.report, options: imp.options || {}, whole: !!imp.whole, spaces: imp.spaces || [], sections, mode, room,
        review: review(engine.doc, mergeShow(engine.doc, imp, { mode, sections, spaces: imp.spaces || [] })) };
    },
    'POST /api/import/review': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const imp = imports.get(b.id); if (!imp) return { ok: false, message: 'IMPORT EXPIRED: READ THE FILE AGAIN' };
      return { ok: true, review: review(engine.doc, mergeShow(engine.doc, imp, importOpts(imp, b))) };
    },
    'POST /api/import/apply': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const imp = imports.get(b.id); if (!imp) return { ok: false, message: 'IMPORT EXPIRED: READ THE FILE AGAIN' };
      const o = importOpts(imp, b);
      // A new show is named by the person: installs don't all call the room STUDIO.
      if (o.mode === 'new' && !o.spaceName) return { ok: false, message: 'NAME THE SPACE FIRST (FOR EXAMPLE STUDIO, CHAPEL, STAGE)' };
      const kept = snapshot(engine.doc, `before import ${imp.name}`);
      const r = engine.replaceDoc(mergeShow(engine.doc, imp, o), `IMPORTED ${imp.label.toUpperCase()}`, { keepUndo: o.mode === 'merge' || o.mode === 'sync' });
      if (!r.ok) return r;
      if (o.mode === 'replace' || o.mode === 'new') forgetSavedAs();
      imports.delete(b.id);
      // The viewer room built from the same files: saved as the show's viewer pack (<show>.viewer) unless unticked.
      let viewer = null;
      if (rooms && imp.room?.spec && b.room !== false) {
        try { viewer = savePack(imp.room.spec); } catch (e) { viewer = { ok: false, message: `ROOM: ${String(e.message).toUpperCase()}` }; }
      }
      return { ...r, kept, viewer };
    },
    // ---- OPEN SHOW: a QLX show file (.qlx.json) becomes the live show. Two steps, as IMPORT: read (checked, nothing
    // changes; the panel shows what it is) then take. The show file on disk (with --data, <data>/show.qlx.json, which
    // the store uploads) is replaced; the show it replaces is copied to HISTORY first. Anything else is refused and
    // pointed at IMPORT: console exports are converted there, not opened.
    'POST /api/show/open/read': async (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      // From the shows folder (b.file, a name listed by /api/show/library), a location (b.loc + b.file, listed by
      // /api/locations/files), or a file from this computer (name, data).
      let buf, name, lib = null;
      if (b.loc != null) {
        if (!locations) return { ok: false, message: 'LOCATIONS OFF' };
        try { buf = await locations.read(String(b.loc), String(b.file || '')); }
        catch (e) { return { ok: false, code: e.code || null, message: String(e.message || e).toUpperCase().slice(0, 160) }; }
        name = String(b.file);
      } else {
        lib = b.file != null ? libFile(b.file) : null;
        if (b.file != null && (!lib || !fs.existsSync(lib))) return { ok: false, message: 'NOT IN THE SHOWS FOLDER' };
        name = lib ? path.basename(lib) : String(b.name || 'file').slice(0, 200);
        buf = lib ? fs.readFileSync(lib) : Buffer.from(String(b.data || ''), 'base64');
      }
      if (!buf.length) return { ok: false, message: 'EMPTY FILE' };
      let fmt = null; try { fmt = detect(name, buf); } catch (e) { fmt = null; }
      if (fmt !== 'qlx') {
        const what = fmt ? FORMATS[fmt] : null;
        return { ok: false, use: 'import', format: fmt, message: what ? `NOT A QLX SHOW (${what.toUpperCase()}): USE IMPORT` : 'NOT A QLX SHOW FILE (.QLX.JSON): USE IMPORT FOR CONSOLE EXPORTS' };
      }
      let doc; try { doc = JSON.parse(buf.toString('utf8')); } catch { return { ok: false, message: 'NOT VALID JSON' }; }
      const loaded = loadShow(doc);
      if (loaded.errors.length) return { ok: false, errors: loaded.errors.slice(0, 20), message: `SHOW FILE HAS ERRORS (${loaded.errors.length}): ${String(loaded.errors[0]).toUpperCase()}` };
      for (const [k, v] of opens) if (Date.now() - v.at > 30 * 60_000) opens.delete(k);
      while (opens.size >= 3) opens.delete(opens.keys().next().value);
      const id = crypto.randomUUID();
      opens.set(id, { name, doc, at: Date.now(), lib: lib ? libSlug(b.file) : null });
      const n = o => Object.keys(o || {}).filter(k => !k.startsWith('_')).length;
      return { ok: true, id, name, show: { name: doc.name || '', showKind: doc.showKind || null, spaces: n(doc.spaces), fixtures: n(doc.fixtures), looks: n(doc.looks), presets: n(doc.presets) },
        current: { name: engine.doc?.name || '', fixtures: n(engine.doc?.fixtures), looks: n(engine.doc?.looks) },
        warnings: loaded.warnings.slice(0, 20), warningCount: loaded.warnings.length, file: showPath };
    },
    'POST /api/show/open': (q, b, req) => {
      if (!firstStart() && !isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const o = opens.get(b.id); if (!o) return { ok: false, message: 'OPEN EXPIRED: PICK THE FILE AGAIN' };
      const kept = isEmptyShow(engine.doc) ? null : snapshot(engine.doc, `before open ${o.name}`);
      const r = engine.replaceDoc(o.doc, `OPENED ${String(o.doc.name || o.name).toUpperCase()}`);
      if (!r.ok) return r;
      opens.delete(b.id);
      // The file on disk is now the opened show: nothing pending since a save.
      // Opened from the shows folder: SAVE writes back there. From this computer: SAVE AS names it.
      revInfo.saved = revInfo.rev; revInfo.name = o.lib; revInfo.savedAt = new Date().toISOString(); writeRev();
      saveInfo = { ...saveInfo, ...revFields() };
      lastState = -1;
      return { ...r, kept, file: showPath, ...saveInfo };
    },
    // ---- kiosks: keys (Setup PIN) ----
    'GET /api/kiosk/keys': (q, b, req) => (isSetup(req) ? { ok: true, keys: Object.fromEntries(Object.keys(access?.kiosks || {}).map(id => [id, true])) } : { ok: false, setup: false, message: 'SETUP LOCKED' }),
    'POST /api/kiosk/key': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!engine.show.kiosks?.[b.id]) return { ok: false, message: `NO KIOSK ${String(b.id).toUpperCase()}` };
      const key = crypto.randomBytes(18).toString('base64url');
      access = { ...(access || {}), kiosks: { ...(access?.kiosks || {}), [b.id]: { hash: kioskHash(key) } } };
      writeJsonAtomic(accessFile, access);
      return { ok: true, key, path: `/kiosk/${b.id}?key=${key}`, message: `NEW KEY FOR KIOSK ${String(b.id).toUpperCase()}: THE OLD LINK STOPS WORKING` };
    },
    'POST /api/kiosk/revoke': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!access?.kiosks?.[b.id]) return { ok: false, message: 'NO KEY TO REVOKE' };
      const k = { ...access.kiosks }; delete k[b.id];
      access = { ...access, kiosks: k }; writeJsonAtomic(accessFile, access);
      return { ok: true, message: `KIOSK ${String(b.id).toUpperCase()} LOCKED OUT` };
    },
    'GET /api/help': q => { const t = q.get('topic') || ''; const text = helpFor(t); return text == null ? { ok: false, message: `NO HELP FOR ${t.toUpperCase()}` } : { ok: true, text, topics: TOPICS, keys: KEYS, short: SHORT, catalog: commandCatalog() }; },
    // ABOUT: which build is running, where, and whether a newer release is on the git remote. Read-only, no PIN.
    'GET /api/about': () => ({ ok: true, ...about() }),
    // Native qlx-profile (read-only fixture-mode inspection). No show mutation, no Patch apply, no sACN write.
    'GET /api/native/profile': (q) => {
      const bin = resolveQlxProfileBin({ bin: opts.qlxProfile });
      const profiles = profileCatalog(engine.doc);
      return {
        ok: true,
        available: !!bin,
        bin,
        showFile: showPath ? path.relative(ROOT, path.resolve(showPath)) : null,
        profiles,
        readOnly: true,
      };
    },
    'GET /api/native/profile/inspect': async (q) => {
      const profile = q.get('profile'), mode = q.get('mode');
      if (!profile || !mode) return { ok: false, message: 'PROFILE AND MODE REQUIRED' };
      const catalog = profileCatalog(engine.doc);
      const entry = catalog.find(p => p.id === profile);
      if (!entry) return { ok: false, message: `NO PROFILE ${String(profile).toUpperCase()}` };
      if (!entry.modes.includes(mode)) return { ok: false, message: `NO MODE ${String(profile).toUpperCase()}/${String(mode).toUpperCase()}` };
      return inspectShowMode({ showPath, profileId: profile, modeId: mode, bin: opts.qlxProfile });
    },
    // Native qlx-patch (Setup PIN): Design Book impact table → review → confirm → atomic apply. No sACN write.
    'GET /api/native/patch': (q, b, req) => {
      if (!isSetup(req)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      const bin = resolveQlxPatchBin({ bin: opts.qlxPatch });
      return {
        ok: true,
        available: !!bin,
        bin,
        showFile: showPath ? path.relative(ROOT, path.resolve(showPath)) : null,
        profiles: profileCatalog(engine.doc),
        confirmRequired: true,
      };
    },
    'POST /api/native/patch/review': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!showPath) return { ok: false, message: 'NO SHOW FILE' };
      const profile = String(b.profile || '').trim();
      const mode = String(b.mode || '').trim();
      if (!profile || !mode) return { ok: false, message: 'PROFILE AND MODE REQUIRED' };
      const draft = b.draft_mode ?? b.draftMode;
      if (draft == null || typeof draft !== 'object' || Array.isArray(draft)) {
        return { ok: false, message: 'DRAFT_MODE REQUIRED' };
      }
      // Disk must match the live document so qlx-patch fingerprints the same show the panel is editing.
      try { writeJsonAtomic(showPath, engine.doc); }
      catch (e) { return { ok: false, message: `SHOW NOT WRITABLE: ${String(e.message || e).toUpperCase()}` }; }
      const request = {
        profile,
        mode,
        draft_mode: draft,
        ...(b.revision != null ? { revision: String(b.revision) } : {}),
        ...(b.mode_base != null || b.modeBase != null ? { mode_base: String(b.mode_base ?? b.modeBase) } : {}),
        ...(b.candidate && typeof b.candidate === 'object' ? { candidate: b.candidate } : {}),
        moves: Array.isArray(b.moves) ? b.moves : [],
      };
      return reviewPatch({
        showPath,
        request,
        session: String(b.session || 'setup'),
        bin: opts.qlxPatch,
      });
    },
    'POST /api/native/patch/apply': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!showPath) return { ok: false, message: 'NO SHOW FILE' };
      if (!b.confirm) return { ok: false, message: 'CONFIRMATION REQUIRED', problems: [{ code: 'confirmation-required', message: 'Apply needs confirm: true' }] };
      const token = String(b.token || '').trim();
      if (!token) return { ok: false, message: 'TOKEN REQUIRED' };
      const applied = await applyPatch({
        showPath,
        token,
        confirm: true,
        session: String(b.session || 'setup'),
        bin: opts.qlxPatch,
      });
      if (!applied.ok) return applied;
      // CLI wrote the show atomically; load it into the engine like IMPORT / RESTORE.
      let next;
      try { next = loadShowFile(showPath); }
      catch (e) { return { ok: false, message: `APPLIED ON DISK BUT RELOAD FAILED: ${String(e.message || e).toUpperCase()}` }; }
      if (next.errors?.length) {
        return { ok: false, message: `APPLIED ON DISK BUT RELOAD REFUSED: ${String(next.errors[0]).toUpperCase()}` };
      }
      const r = engine.replaceDoc(next.doc, 'NATIVE PATCH APPLY', { keepUndo: true });
      if (!r.ok) return r;
      return {
        ok: true,
        message: r.message || 'NATIVE PATCH APPLIED',
        fingerprint: applied.fingerprint,
        problems: applied.problems || [],
        showFile: path.relative(ROOT, path.resolve(showPath)),
      };
    },
    // sACN monitor: sources, universes, sync, and one universe's merged slots (?universe=n). Read-only, no PIN.
    'GET /api/sacn': q => (mon ? { ok: true, ...mon.snapshot({ universe: q.get('universe') ? +q.get('universe') : null, mini: q.get('mini') === '1' }) } : { ok: false, message: 'SACN MONITOR OFF' }),
    'POST /api/sacn/watch': (q, b) => {
      if (!mon) return { ok: false, message: 'SACN MONITOR OFF' };
      const u = +b.universe;
      if (b.off) { if (showUniverses().includes(u)) return { ok: false, message: `UNIVERSE ${u} IS IN THE SHOW` }; mon.unwatch(u); return { ok: true }; }
      if (mon.watched.size >= 64 && !mon.watched.has(u)) return { ok: false, message: 'WATCH LIMIT 64 UNIVERSES' };
      return mon.watch(u) ? { ok: true } : { ok: false, message: 'UNIVERSE 1-63999' };
    },
    'GET /api/viewer': () => {
      if (!viewerOn) return { ok: false, message: 'VIEWER OFF' };
      packDir = resolvePackDir();
      return { ok: true, pack: viewerPackInfo(packDir), station: station != null ? String(station) : null, plain: true,
        room: !!rooms, roomFile: !!readRoom(roomDir()), glbOnly: !!packDir && !readRoom(packDir) };
    },
    // STAGE plan placement on the show file: map { x, y } plus optional trim (ft, head height) and aim (degrees).
    // Setup PIN required. 3D drag in the viewer is deferred; this is the supported edit path.
    'POST /api/viewer/map': (q, b, req) => {
      if (!viewerOn) return { ok: false, message: 'VIEWER OFF' };
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const maps = b?.fixtures && typeof b.fixtures === 'object' && !Array.isArray(b.fixtures) ? b.fixtures
        : (b?.id != null && b.map ? { [b.id]: b.map } : null);
      if (!maps || !Object.keys(maps).length) return { ok: false, message: 'fixtures: { <id>: { x, y, trim?, aim? } }' };
      const doc = structuredClone(engine.doc);
      for (const [id, raw] of Object.entries(maps)) {
        if (!doc.fixtures?.[id]) return { ok: false, message: `NO FIXTURE ${String(id).toUpperCase()}` };
        if (raw == null) { delete doc.fixtures[id].map; continue; }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, message: `FIXTURE ${String(id).toUpperCase()}: map must be { x, y, trim?, aim? }` };
        const cur = doc.fixtures[id].map || {};
        doc.fixtures[id].map = {
          x: raw.x != null ? raw.x : cur.x,
          y: raw.y != null ? raw.y : cur.y,
          ...(raw.trim != null || cur.trim != null ? { trim: raw.trim != null ? raw.trim : cur.trim } : {}),
          ...(raw.aim != null || cur.aim != null ? { aim: raw.aim != null ? raw.aim : cur.aim } : {}),
        };
        if (raw.trim === null) delete doc.fixtures[id].map.trim;
        if (raw.aim === null) delete doc.fixtures[id].map.aim;
      }
      const r = engine.replaceDoc(doc, 'VIEWER MAP', { keepUndo: true });
      if (!r.ok) return r;
      return { ok: true, message: r.message || 'MAP SAVED', fixtures: Object.fromEntries(Object.keys(maps).map(id => [id, engine.show.fixtures[id]?.map || null])) };
    },
    // The room the plan editor opens (/viewer/room/editor/), and its SAVE: rebuilds rig.json + model.glb in place.
    'GET /api/viewer/room': () => (rooms ? { ok: true, room: readRoom(roomDir()), show: engine.show.name || '' } : { ok: false, message: 'ROOM EDITOR NOT INSTALLED' }),
    'POST /api/viewer/room': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP LOCKED' };
      if (!rooms) return { ok: false, message: 'ROOM EDITOR NOT INSTALLED' };
      if (!b.room || typeof b.room !== 'object') return { ok: false, message: 'NO ROOM' };
      try { return savePack(b.room); } catch (e) { return { ok: false, message: `ROOM: ${String(e.message).toUpperCase()}` }; }
    },
    'POST /api/about/check': async () => { await updates.check(); return { ok: true, ...about() }; },
    'GET /api/setup/whoami': (q, b, req) => ({ setup: isSetup(req), pinSet: pinSet() }),
    'POST /api/setup/unlock': (q, b, req) => {
      const addr = req.socket.remoteAddress, now = Date.now();
      const tries = (badPins.get(addr) || []).filter(t => now - t < 60000);
      if (tries.length >= 5) return { ok: false, message: 'TOO MANY TRIES, WAIT A MINUTE' };
      if (!pinSet()) {
        if (!(typeof b.pin === 'string' && /^\S{4,12}$/.test(b.pin))) return { ok: false, needPin: true, message: 'SET A SETUP PIN: 4 TO 12 CHARACTERS' };
        const salt = crypto.randomBytes(16).toString('hex');
        access = { ...(access || {}), salt, iter: PIN_ITER, hash: pinHash(b.pin, salt, PIN_ITER) };   // kiosk keys stay
        writeJsonAtomic(accessFile, access);
      } else if (!pinOk(b.pin)) { tries.push(now); badPins.set(addr, tries); return { ok: false, message: 'WRONG PIN' }; }
      const key = crypto.randomBytes(24).toString('hex');
      sessions.set(key, now + timeoutMs);
      return { ok: true, key, message: 'SETUP UNLOCKED' };
    },
    'POST /api/setup/lock': (q, b, req) => { sessions.delete(req.headers['x-qlx-setup']); return { ok: true, message: 'LOCKED' }; },
    // SETUP > SYSTEM > MACHINE > TABLET DEFAULTS: anyone reads them (every tablet uses them), only Setup changes them.
    // SETUP > OUTPUTS. Reading is open (status); changes need the Setup PIN.
    'GET /api/outputs': (q) => { if (q.get('refresh') === '1') outputs.refresh(true); return { ok: true, ...outputs.view({ showKind: engine.show.showKind || engine.doc?.showKind || '' }), protocols: PROTOCOLS, profiles: PROFILES, plan: plan(), pairOffset: pairedOffset(), backupOffset: out?.backupOffset ?? 10, output: outputState() }; },
    // KILL: { how: 'stop' | 'terminate' }; RELEASE. Setup PIN. Pair-wide (see setKill).
    'POST /api/outputs/kill': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const how = String(b?.how ?? 'stop').toLowerCase();
      if (!KILL_HOW.includes(how)) return { ok: false, message: 'KILL IS STOP OR TERMINATE' };
      return setKill({ how }, `panel ${whoFor(req).operator || req.socket.remoteAddress || ''}`.trim());
    },
    'POST /api/outputs/release': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      if (!outputs.kill) return { ok: true, message: 'NOT KILLED' };
      return setKill(null, `panel ${whoFor(req).operator || req.socket.remoteAddress || ''}`.trim());
    },
    'GET /api/outputs/devices': () => { outputs.refresh(true); return { ok: true, adapters: outputs.nics }; },
    'GET /api/outputs/live': (q) => outputs.live(q.get('id') || ''),
    'POST /api/outputs': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const op = b?.set || {};
      if (op.kill !== undefined || op.release !== undefined) return { ok: false, message: 'USE /api/outputs/kill OR /release' };
      const r = outputs.edit(op.applyProfile === true ? { applyProfile: engine.show.showKind || engine.doc?.showKind || '' } : op);
      if (r.ok) engine._log({ at: engine.now(), input: 'SETUP OUTPUTS', by: 'panel', cmd: null, ok: true, message: r.message });
      outputCache = null;
      return { ...r, ...outputs.view({ showKind: engine.show.showKind || engine.doc?.showKind || '' }), plan: plan(), pairOffset: pairedOffset(), backupOffset: out?.backupOffset ?? 10 };
    },
    'GET /api/settings': () => ({ ok: true, settings: appSettings, defs: APP_SETTINGS }),
    'POST /api/settings': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const r = appSettingsEdit(appSettings, b?.set);
      if (!r.ok) return r;
      try { writeJsonAtomic(settingsFile, r.settings); }
      catch (e) { return { ok: false, message: `NOT SAVED: ${e.code || e.message}` }; }
      appSettings = r.settings;
      hub?.broadcast({ type: 'settings', settings: appSettings });
      return { ok: true, settings: appSettings, message: r.message };
    },
    // SETUP > PAIR. Reading the status is open (the chrome shows LEAD / FOLLOW); everything else needs the Setup PIN.
    'GET /api/pair': (q, b, req) => pairView(q, req),
    'POST /api/pair': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      if (pairFromCli) return { ok: false, message: 'SET BY --peer ON THE COMMAND LINE' };
      const r = pairEdit(pairCfg, b?.set);
      if (!r.ok) return r;
      // A peer address that reaches this copy would hold it in SYNC for good: refused.
      if (r.cfg.enabled && r.cfg.peer && pointsAtSelf(r.cfg.peer, ownPort)) return { ok: false, message: 'PEER IS THIS COPY' };
      if (r.cfg.enabled && r.cfg.peer && (await helloPeer(r.cfg.peer, r.cfg.key, { from: r.cfg.node, self: instanceId })).self) return { ok: false, message: 'PEER IS THIS COPY' };
      try { writeJsonAtomic(pairFile, r.cfg); } catch (e) { return { ok: false, message: `NOT SAVED: ${e.code || e.message}` }; }
      const following = pair && !pair.leading;
      pairCfg = r.cfg;
      startPair(following ? undefined : 'leader');
      engine._log({ at: engine.now(), input: 'SETUP PAIR', by: 'panel', cmd: null, ok: true, message: pairCfg.enabled ? `PAIR ON · ${pairCfg.node} · PEER ${pairCfg.peer}` : 'PAIR OFF' });
      return { ...pairView(q, req), message: pairCfg.enabled ? `PAIRED AS ${pairCfg.node}` : 'UNPAIRED' };
    },
    'POST /api/pair/newkey': (q, b, req) => (isSetup(req, true) ? { ok: true, key: newPairKey() } : { ok: false, setup: false, message: 'SETUP PIN' }),
    'POST /api/pair/test': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const url = peerUrl(b?.peer ?? pairCfg.peer);
      if (!url) return { ok: false, message: 'PEER: HOST OR HOST:PORT' };
      const key = typeof b?.key === 'string' && b.key ? b.key : pairCfg.key;
      const node = typeof b?.node === 'string' ? b.node.toUpperCase() : pairCfg.node;
      if (pointsAtSelf(url, ownPort)) return { ok: false, self: true, reachable: true, message: 'PEER IS THIS COPY', url, notes: ['THIS MACHINE AND PORT'] };
      const r = await helloPeer(url, key, { from: node, self: instanceId });
      if (r.self) return { ...r, url, notes: [] };
      const notes = [];
      if (r.ok && r.node === node) notes.push(`BOTH COPIES ARE NODE ${node}`);
      if (r.version && r.version !== VERSION) notes.push(`VERSION ${r.version} THERE, ${VERSION} HERE`);
      if (r.ok && r.show && r.show !== engine.show.name) notes.push(`SHOW THERE: ${String(r.show).toUpperCase()}`);
      return { ...r, url, ok: r.ok && r.node !== node, notes };
    },
    // SIMULATE FAILOVER: two in-memory copies of this show and state as a pair; A stops, B should take over.
    // Touches nothing live (no output, no pair file, no peer). src/look/failover-sim.js.
    'POST /api/pair/simulate': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      if (simBusy) return { ok: false, message: 'SIMULATION RUNNING' };
      simBusy = true;
      try {
        const r = await simulateFailover({ show: engine.show, doc: engine.doc, state: engine.state(), cfg: pairCfg });
        engine._log({ at: engine.now(), input: 'SETUP PAIR', by: 'panel', cmd: null, ok: r.ok,
          message: `SIMULATE FAILOVER · ${r.ok ? 'PASS' : 'FAIL'}${r.takeoverMs != null ? ` · TAKEOVER ${r.takeoverMs} MS` : ''}` });
        return { ...r, message: r.ok ? 'FAILOVER OK' : (r.steps.find(x => !x.ok)?.label || 'FAILED') };
      } catch (e) { return { ok: false, message: `SIMULATION FAILED: ${String(e.message).toUpperCase()}` }; }
      finally { simBusy = false; }
    },
    // TEST FAILOVER: the confirm is the panel's; this starts it. Progress and results come back in the pair status.
    'POST /api/pair/failtest': (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      const r = failTestCmd({ op: 'pairtest', holdMs: b?.holdMs, confirm: true },
        { input: 'SETUP PAIR', by: `panel ${whoFor(req).operator || req.socket.remoteAddress || ''}`.trim(), setup: true });
      return { ...r, ...pairStatus() };
    },
    'POST /api/pair/handover': async (q, b, req) => {
      if (!isSetup(req, true)) return { ok: false, setup: false, message: 'SETUP PIN' };
      if (!pair) return { ok: false, message: 'NOT PAIRED' };
      const r = await pair.handover(`panel ${whoFor(req).operator || req.socket.remoteAddress || ''}`.trim());
      return { ...r, ...pairStatus() };
    },
    // The other copy's calls (pair key).
    'POST /api/peer/hello': (q, b, req) => {
      if (!pairCfg.enabled || !pairCfg.key) return { __status: 403, ok: false, paired: false, version: VERSION, instance: instanceId };
      if (!keyMatches(req.headers['x-qlx-pair'], pairCfg.key)) return { __status: 403, ok: false, paired: true, version: VERSION, instance: instanceId };
      return { ok: true, node: pairCfg.node, role: pair?.role ?? null, version: VERSION, show: engine.show.name, peer: pairCfg.peer, instance: instanceId, host: os.hostname() };
    },
    'POST /api/peer/sync': (q, b, req) => peerCall(req, () => pair.node.handleSync(b)),
    'POST /api/peer/kill': (q, b, req) => peerCall(req, () => {
      if (!pair.leading) return { ok: false, message: 'NOT LEADING' };
      const k = b?.kill;
      if (k && !KILL_HOW.includes(k.how)) return { ok: false, message: 'KILL IS STOP OR TERMINATE' };
      const r = outputs.edit(k ? { kill: { how: k.how, by: `peer ${pair.status().peer?.node || ''} ${k.by || ''}`.trim() } } : { release: true });
      if (r.ok) { killLogged(outputs.kill, `peer ${pair.status().peer?.node || ''}`.trim()); outputCache = null; }
      return r;
    }),
    'POST /api/peer/apply': (q, b, req) => peerCall(req, () => pair.node.handleApply(b)),
    'POST /api/peer/promote': (q, b, req) => peerCall(req, () => pair.node.handlePromote(b)),
    // TEST FAILOVER on the other copy: this copy's output levels at that moment.
    'POST /api/peer/frames': (q, b, req) => peerCall(req, () => {
      const at = Number.isFinite(Number(b?.at)) ? Number(b.at) : engine.now();
      return { ok: true, at, frames: encFrames(framesAt(at)) };
    }),
    'POST /api/peer/handover': (q, b, req) => peerCall(req, async () => {
      if (!pair.leading) return { ok: false, message: 'NOT LEADING' };
      const r = await pair.node.handover(`peer ${b?.by || ''}`.trim());
      return r.ok ? { ok: true, leader: r.leader } : { ok: false, message: r.message };
    }),
  };

  // The socket's address, not X-Forwarded-For: a header anyone can write would let a tablet sign as another.
  // Operator and mode are what the panel says about itself (x-qlx-operator, x-qlx-mode); a label, not a login.
  const MODES = new Set(['run', 'edit', 'setup']);
  const headerText = (req, name, max) => {
    const raw = req.headers[name];
    if (typeof raw !== 'string' || !raw) return null;
    let s = raw;
    try { s = decodeURIComponent(raw); } catch {}
    return s.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max) || null;
  };
  const whoFor = req => ({
    ip: String(req.socket?.remoteAddress || '').replace(/^::ffff:/, '') || null,
    operator: headerText(req, 'x-qlx-operator', 40),
    device: headerText(req, 'user-agent', 200),
    mode: MODES.has(req.headers['x-qlx-mode']) ? req.headers['x-qlx-mode'] : null,
    setup: isSetup(req),
  });
  const handler = (req, res) => requestWho.run(whoFor(req), () => handle(req, res));
  const handle = async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const key = `${req.method} ${url.pathname}`;
    try {
      if (routes[key]) {
        // An import upload (a whole show, an MVR with its models) may be tens of MB as base64.
        // A pair's sync and handover carry the whole show (the KGO show is ~4 MB).
        const body = req.method === 'POST' ? await readBody(req, url.pathname === '/api/import/read' || url.pathname === '/api/show/open/read' || url.pathname.startsWith('/api/peer/') ? 80e6 : 2e6) : {};
        const r = await routes[key](url.searchParams, body, req);
        if (r?.download) {
          res.writeHead(200, { 'content-type': r.download.type || 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${r.download.name.replace(/[^\w.-]/g, '_')}"`, 'cache-control': 'no-store' });
          return res.end(r.download.body);
        }
        const status = r?.__status || (r && r.setup === false ? 403 : 200);
        if (r?.__status) delete r.__status;
        return send(res, status, r);
      }
      // A kiosk's own two calls: its state (GET) and a fire (POST .../fire), each with the kiosk's key.
      const km = url.pathname.match(/^\/api\/k\/([a-z0-9_-]+)(\/fire)?$/i);
      if (km) {
        const body = req.method === 'POST' ? await readBody(req) : {};
        const K = kioskFor(km[1], body.key ?? url.searchParams.get('key') ?? req.headers['x-qlx-kiosk']);
        // SETUP > KIOSKS previews a kiosk with the Setup session: what it shows, never a fire.
        const pv = url.searchParams.get('preview'), pvExp = pv && sessions.get(pv);
        if (!K && pvExp && pvExp > Date.now() && engine.show.kiosks?.[km[1]] && !km[2]) return send(res, 200, { ...kioskState(engine.show.kiosks[km[1]]), preview: true });
        if (!K && pv) return send(res, 403, { ok: false, message: 'PREVIEW: UNLOCK SETUP AGAIN (THE SETUP SESSION ENDED)' });
        if (!K) return send(res, 403, { ok: false, message: 'THIS KIOSK IS NOT SET UP: ASK FOR A NEW LINK' });
        if (km[2]) return req.method === 'POST' ? send(res, 200, kioskFire(K, body)) : send(res, 405, { ok: false, message: 'POST' });
        return send(res, 200, kioskState(K));
      }
      if (req.method !== 'GET') return send(res, 404, { ok: false, message: 'NOT FOUND' });
      if (url.pathname === '/' || url.pathname === '/setup' || url.pathname === '/setup/') return serveFile(res, 'look/index.html');
      if (url.pathname === '/status') return serveFile(res, 'look/status.html');
      if (url.pathname === '/sacn' || url.pathname === '/sacn/') return serveFile(res, 'sacn/index.html');
      if (!viewerOn && /^\/viewer(\/|$)/.test(url.pathname)) return send(res, 404, 'not found', 'text/plain');
      if (url.pathname === '/viewer' || url.pathname === '/viewer/') return serveFile(res, 'viewer/index.html');
      // The plan editor (tools/room) under /viewer/room/: a fixed list of its files, only when it is installed.
      const rm = url.pathname.match(/^\/viewer\/room(?:\/(.*))?$/);
      if (rm) {
        if (!rm[1] || rm[1] === 'editor') { res.writeHead(302, { location: '/viewer/room/editor/' }); return res.end(); }
        const rel = rm[1] === 'editor/' ? 'editor/index.html' : rm[1];
        if (!rooms || !ROOM_FILES.test(rel)) return send(res, 404, 'not found', 'text/plain');
        return fs.readFile(path.join(ROOT, 'tools', 'room', rel), (e, data) => {
          if (e) return send(res, 404, 'not found', 'text/plain');
          res.writeHead(200, { 'content-type': MIME[path.extname(rel)] || 'application/octet-stream', 'cache-control': 'no-cache' }); res.end(data);
        });
      }
      // The viewer pack: two fixed file names from the pack folder, nothing else from it.
      const pk = url.pathname.match(/^\/viewer\/pack\/([a-z.]+)$/);
      if (pk) {
        const f = packDir && VIEWER_PACK_FILES[pk[1]];
        if (!f) return send(res, 404, 'not found', 'text/plain');
        return fs.readFile(path.join(packDir, pk[1]), (e, data) => {
          if (e) return send(res, 404, 'not found', 'text/plain');
          res.writeHead(200, { 'content-type': f, 'cache-control': 'no-cache' }); res.end(data);
        });
      }
      // Installable panel (PWA): the manifest, and a service worker that keeps the app files for a reload with
      // the engine away. Live state, the API and the WebSocket are never cached.
      if (url.pathname === '/manifest.webmanifest') return send(res, 200, JSON.stringify(manifest(url.searchParams)), 'application/manifest+json; charset=utf-8');
      if (url.pathname === '/sw.js') return fs.readFile(path.join(PUBLIC, 'look/sw.js'), 'utf8', (e, data) => {
        if (e) return send(res, 404, 'not found', 'text/plain');
        res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-cache', 'service-worker-allowed': '/' });
        res.end(data.replace('__QLX_VERSION__', `${VERSION}-${build.commit || ''}`));
      });
      // This box's CA certificate, for a tablet to trust once (docs/INSTALL.md). Served on HTTP too, since that's
      // how a tablet gets it before it trusts HTTPS. The public certificate only: the key never leaves the box.
      if (url.pathname === '/qlx-ca.crt') {
        if (!tlsInfo?.caDer) return send(res, 404, 'not found', 'text/plain');
        res.writeHead(200, { 'content-type': 'application/x-x509-ca-cert', 'content-disposition': 'attachment; filename="qlx-ca.crt"', 'cache-control': 'no-store' });
        return res.end(tlsInfo.caDer);
      }
      if (/^\/kiosk\/[a-z0-9_-]+\/?$/i.test(url.pathname)) return serveFile(res, 'look/kiosk.html');
      if (/^\/(look|v2|viewer|sacn)\//.test(url.pathname)) return serveFile(res, decodeURIComponent(url.pathname.slice(1)));
      if (url.pathname === '/help') return send(res, 200, cheatSheetHtml({ title: `QLX command line · ${engine.show.name || 'show'}` }), 'text/html; charset=utf-8');
      if (url.pathname === '/help.csv') {
        res.writeHead(200, { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="qlx-commands.csv"', 'cache-control': 'no-cache' });
        return res.end(commandCatalogCsv());
      }
      // The panel runs the same parser and show compiler as the server (live check of the command line), so the
      // pure modules they need are served as ES modules. Nothing that touches Node, files or the network.
      if (url.pathname.startsWith('/qlx-src/')) {
        const rel = url.pathname.slice('/qlx-src/'.length);
        if (!BROWSER_MODULES.has(rel)) return send(res, 404, 'not found', 'text/plain');
        return fs.readFile(path.join(HERE, rel), (e, data) => {
          if (e) return send(res, 404, 'not found', 'text/plain');
          res.writeHead(200, { 'content-type': MIME['.js'], 'cache-control': 'no-cache' }); res.end(data);
        });
      }
      return send(res, 404, 'not found', 'text/plain');
    } catch (e) { send(res, 400, { ok: false, message: String(e.message).toUpperCase() }); }
  };
  const server = http.createServer(handler);
  // WebSocket: state on every change, the show on every edit, the trigger log, and levels for the spaces a page
  // asks for ({ type: 'levels', spaces: [...], stage: true } to subscribe; stage = the stage map's view).
  hub = new WsHub({
    path: '/ws',
    onOpen: c => { c.opts = { events: true, levels: null }; hub.send(c, { type: 'hello', version: VERSION }); },
    onMessage: (c, m) => {
      if (m?.type === 'levels') c.opts.levels = Array.isArray(m.spaces) && m.spaces.length
        ? { spaces: m.spaces.map(String).slice(0, 50), stage: !!m.stage, programmer: m.programmer === true } : null;
      // { type: 'sacn', on: true, universe: n|null } to get the monitor's snapshot four times a second.
      if (m?.type === 'sacn') c.opts.sacn = m.on === false || !mon ? null : { universe: Number.isInteger(+m.universe) && +m.universe > 0 ? +m.universe : null, mini: m.mini === true };
      // { type: 'show' }: the show summary and state now, for a client that cannot fetch /api/look (another origin).
      if (m?.type === 'show') { hub.send(c, { type: 'show', show: summary() }); hub.send(c, { type: 'state', state: runtimeState() }); }
      // { type: 'render', space, look }: a look's swatches without taking it (/api/preview over the socket). Read only.
      if (m?.type === 'render') {
        const sp = String(m.space ?? ''), look = m.look == null ? null : String(m.look);
        const r = engine.show.spaces[sp] ? engine.preview(sp, look) : null;
        hub.send(c, r ? { type: 'render', space: sp, look, label: look ? (engine.show.looks[look]?.name ?? look) : 'HOME', ...spaceSwatches(engine.show.spaces[sp].fixtures, r) }
          : { type: 'render', space: sp, look, error: 'NO SUCH SPACE OR LOOK' });
      }
    },
  });
  hub.attach(server);
  let lastState = -1, lastStateAt = 0, lastLevels = 0, lastSacn = 0;
  const pump = setInterval(() => {
    const now = Date.now();
    if (!out) engine.tick();
    if (engine.runtime.seq !== lastState || now - lastStateAt >= 500) {
      lastState = engine.runtime.seq; lastStateAt = now;
      hub.broadcast({ type: 'state', state: runtimeState() });
    }
    if (mon && now - lastSacn >= 250) {
      lastSacn = now;
      const subs = [...hub.clients].filter(c => c.opts?.sacn);
      const snaps = new Map();
      for (const c of subs) {
        const { universe: u, mini } = c.opts.sacn, key = `${u}|${mini ? 1 : 0}`;
        if (!snaps.has(key)) snaps.set(key, { type: 'sacn', ...mon.snapshot({ universe: u, mini }) });
        hub.send(c, snaps.get(key));
      }
    }
    if (now - lastLevels >= 100) {
      lastLevels = now;
      const previews = new Map();
      for (const c of hub.clients) {
        const sub = c.opts?.levels;
        if (!sub) continue;
        if (sub.programmer) {
          const key = JSON.stringify(sub.spaces);
          if (!previews.has(key)) previews.set(key, programmerLevels(sub.spaces));
          hub.send(c, { type: 'programmerLevels', seq: showSeq, spaces: previews.get(key) });
        } else hub.send(c, { type: 'levels', stage: sub.stage, spaces: levels(sub.spaces, sub.stage) });
      }
    }
    if (tsl && (!pair || pair.leading)) { const force = now - tslForce > 2000; if (force) tslForce = now; try { tsl.send(tslTargets(), { force }); } catch (e) { health.tsl = { error: e.message }; } }
  }, 100);
  const housekeeping = setInterval(saveState, 500);

  const reload = () => {
    try {
      const r = loadShowFile(showPath);
      warnings = r.warnings;
      engine.setShow(r.show); engine.doc = r.doc;
      showChanged();
      log(`Reloaded ${showPath}`);
      return true;
    } catch (e) { warn(`Reload refused, still running the old show:\n${e.message}`); return false; }
  };

  await new Promise((ok, bad) => { server.once('error', bad); server.listen(opts.port ?? 8080, opts.host || undefined, ok); });
  const port = server.address().port;
  ownPort = port;
  // HTTPS beside HTTP (opts.https): this box's own CA and engine certificate, or --cert/--key. A failure here
  // (port taken, bad files) is logged and shown on ABOUT; plain HTTP keeps running.
  if (opts.https) {
    try {
      tlsInfo = opts.cert && opts.key ? fileTls(opts.cert, opts.key) : boxTls(opts.tlsDir || path.join(opts.data || path.join(os.homedir(), 'QLX'), 'tls'), { log });
      if (tlsInfo.outside.length) warn(`HTTPS: the CA can't vouch for ${tlsInfo.outside.join(', ')}. Delete ${tlsInfo.dir} to make a new CA, then trust it on each tablet again.`);
      secure = https.createServer({ key: tlsInfo.key, cert: tlsInfo.cert }, handler);
      hub.attach(secure);
      await new Promise((ok, bad) => { secure.once('error', bad); secure.listen(opts.httpsPort ?? 8443, opts.host || undefined, ok); });
    } catch (e) { tlsError = e.message; secure = null; warn(`HTTPS off: ${e.message}`); }
  }
  const close = () => new Promise(ok => {
    clearInterval(pump); clearInterval(housekeeping); clearTimeout(autoTimer); updates.stop(); saveState(); locations?.stop(); if (pair) { pair.close(); pair = null; }
    const stored = store ? store.flush() : Promise.resolve();
    rt?.close(); cc?.close(); osc?.close(); outputs.stop(); out?.close(); mon?.close(); tsl?.close();
    for (const c of hub.clients) c.socket.destroy();
    secure?.closeAllConnections?.(); secure?.close();
    server.close(() => stored.then(ok, ok));
  });
  startPair();
  store?.start();
  if (pair) log(`  Pair: copy ${pairCfg.node}, peer ${pairCfg.peer}, failover ${pairCfg.failoverMs} ms`);
  log(`QLX look server ${VERSION}: ${engine.show.name} on http://localhost:${port}/${secure ? ` and https://localhost:${secure.address().port}/` : ''}`);
  log(`  RossTalk TCP ${rtPort || 'off'}, closures UDP ${ccPort || 'off'}, OSC UDP ${oscPort || 'off'}, sACN ${out ? 'on' : 'off'}, sACN monitor ${mon ? 'on' : 'off'}, TSL ${tsl ? 'on' : 'off'}`);
  log(viewerOn ? `  Viewer /viewer (pack: ${packDir || 'none, rig from show map · plain toggle in HUD'}), sACN view /sacn` : '  Viewer off, sACN view /sacn');
  return { locations, server, secure, httpsPort: secure?.address()?.port ?? null, engine, port, close, store, reload, handleOsc, remoteLine, pairStatus, get pair() { return pair; } };
}

// ---- command line entry (also the Windows / Mac single-file build: tools/sea/) ----
export function main(argv) {
  const a = parseArgs(argv);
  if (a.version) { console.log(`QLX ${VERSION}`); return null; }
  const num = v => (v === undefined ? undefined : +v);
  // QLX_STORE (hosted deploy): the data folder kept in that S3 store. Unset: no store, nothing changes.
  const store = a.data && typeof a.data === 'string' ? storeFromEnv(process.env, a.data) : (process.env.QLX_STORE ? (console.warn('QLX_STORE needs --data. Store off.'), null) : null);
  return startLookServer({
    show: a.show, station: a.station, data: a.data, store, shows: a.shows ?? process.env.QLX_SHOWS, port: num(a.port), host: a.host, rosstalk: num(a.rosstalk), closures: num(a.closures), osc: num(a.osc),
    sacn: a['no-sacn'] ? false : undefined, sacnMonitor: a['no-sacn-monitor'] ? false : a['sacn-monitor'] ? true : undefined, viewer: a['no-viewer'] ? false : undefined, viewerPack: a['viewer-pack'] ?? process.env.QLX_VIEWER_PACK, tsl: a['no-tsl'] ? false : undefined, unicast: a.unicast, iface: a.iface, outputs: typeof a.outputs === 'string' ? a.outputs : undefined, state: a.state, log: a.log,
    node: a.node, peer: a.peer, pairKey: a['pair-key'] ?? process.env.QLX_PAIR_KEY,
    setupPin: a['setup-pin'] ?? process.env.QLX_SETUP_PIN, setupTimeout: a['setup-timeout'], updateCheck: !a['no-update-check'],
    // HTTPS on by default beside HTTP: --no-https, --https-port=8443, --cert=… --key=… (own certificate), --tls-dir=…
    https: !a['no-https'] && process.env.QLX_HTTPS !== '0', httpsPort: num(a['https-port']), cert: a.cert, key: a.key, tlsDir: a['tls-dir'] ?? process.env.QLX_TLS_DIR,
  }).then(s => {
    process.on('SIGHUP', () => s.reload());
    const stop = () => s.close().then(() => process.exit(0));
    process.on('SIGINT', stop); process.on('SIGTERM', stop);
    return s;
  }).catch(e => { console.error(e.message); process.exit(2); });
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
