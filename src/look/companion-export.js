// Bitfocus Companion import files for QLX Stream Deck layouts (SETUP > DECKS > EXPORT COMPANION).
//
// Checked against Companion v5.1.4 (github.com/bitfocus/companion, tag v5.1.4):
// - companion/lib/ImportExport/ParseImport.ts: an import must be a JSON (or YAML) object, plain or gzipped.
// - shared-lib/lib/Model/ExportModel.ts: ExportPageModelv6 { version, type: 'page', companionBuild, page: { name,
//   controls[row][column], gridSize }, instances, connectionCollections, oldPageNumber } and ExportTriggersListv6.
// - companion/lib/Data/Upgrade.ts: every import runs through upgradeImport() from its `version` to the current one
//   (17 in 5.1.4). These files are written at version 12, the Companion 4.3 page format (legacy `button` controls
//   with a flat style), so Companion's own v12->v13 upgrade builds the 5.x layered style and feedback overrides.
//   A page exported from Companion 4.3 takes the same path.
// - Controls sit at [row][column] as the Elgato surface plugin lays the deck out (@elgato-stream-deck/core):
//   Studio keys at columns 1-16 with its dials at row 0, columns 0 and 17; Stream Deck + dials at row 3.
//
// Keys and dials are Generic HTTP (module generic-http, v3.1/v3.2) GET actions on a connection labelled "qlx" whose
// Base URL is the controller, so the paths in the actions are relative. Keys light from a custom variable `qlx`
// that holds the JSON of /api/companion: the poll trigger file (one GET a second, the shortest Companion interval)
// fills it, and each key re-reads it on release (after the press has landed) so it lights at once.
//
// Launch (MyID behind OPA): `key` puts {"x-qlx-companion-key":"$(custom:qlx_key)"} in every GET header. The key
// itself goes in that Companion custom variable on the Companion machine, never in a show file or this repo.

import { MODELS, keyLabel } from './deck.js';

export const COMPANION_FILE_VERSION = 12; // Companion 4.3 page format; 5.1.4 upgrades it on import (to 17)
export const COMPANION_TARGET = 'v5.1.4';
export const HTTP_MODULE = 'generic-http';
export const HTTP_UPGRADE_INDEX = 2; // generic-http upgrade scripts run so far: v1_1_4, v1_1_6, v3_1_0 (3.2.0 adds v3_2_0)
export const CONNECTION = 'qlx';
export const STATE_VAR = 'qlx';
export const KEY_VAR = 'qlx_key';
export const KEY_HEADER = 'x-qlx-companion-key';

const ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict';
export const randomId = () => Array.from({ length: 21 }, () => ALPHABET[Math.floor(Math.random() * 64)]).join('');

const rgb = hex => (/^#[0-9a-f]{6}$/i.test(hex || '') ? parseInt(hex.slice(1), 16) : null);
const WHITE = 0xffffff, BLACK = 0x000000, OFF_BG = 0x1b2026;
const LIT = { look: 0x2fd17c, overlay: 0xf2a33a, fx: 0xf2a33a, onair: 0xe5383b, blackout: 0xe5383b, safe: 0xe5383b };

// Where key k (0-based, left to right, top to bottom) and dial i sit on a Companion page for each model.
export function gridPos(model, k) {
  const M = MODELS[model];
  return { row: Math.floor(k / M.cols), column: (k % M.cols) + (model === 'studio' ? 1 : 0) };
}
export function dialPos(model, i) {
  if (model === 'studio') return { row: 0, column: i ? 17 : 0 };
  if (model === 'plus') return { row: 3, column: i };
  return null;
}

// The /api/companion variable that says a key is live, or null for keys that never light.
export function litVar(key) {
  if (!key) return null;
  if (key.do === 'look') return `look_${key.id}`;
  if (key.do === 'overlay') return `overlay_${key.id}`;
  if (key.do === 'fx') return `fx_${key.id}`;
  if (['onair', 'blackout', 'safe'].includes(key.do)) return `${key.space}_${key.do}`;
  return null;
}
export const litExpression = name => `$(custom:${STATE_VAR})[${JSON.stringify(name)}] == 1`;

const q = v => encodeURIComponent(v);
const headerOpt = key => (key ? JSON.stringify({ [KEY_HEADER]: `$(custom:${KEY_VAR})` }) : '');

// One Generic HTTP GET. `store` writes the JSON reply into a custom variable as an object.
function httpGet(id, url, opts, store = '') {
  return {
    id: id(), type: 'action', definitionId: 'get', connectionId: CONNECTION, upgradeIndex: HTTP_UPGRADE_INDEX,
    options: {
      url: { isExpression: false, value: url },
      header: { isExpression: false, value: headerOpt(opts.key) },
      jsonResultDataVariable: { isExpression: false, value: store },
      result_stringify: { isExpression: false, value: !store },
      statusCodeVariable: { isExpression: false, value: '' },
    },
  };
}
const refresh = (id, opts) => httpGet(id, '/api/companion', opts, STATE_VAR);

function setPage(id, offset) {
  return {
    id: id(), type: 'action', definitionId: 'set_page', connectionId: 'internal', upgradeIndex: undefined,
    options: {
      surfaceId: { isExpression: false, value: 'self' },
      page: offset ? { isExpression: true, value: `$(this:page) ${offset > 0 ? '+' : '-'} ${Math.abs(offset)}` } : { isExpression: false, value: '0' },
    },
  };
}

function litFeedback(id, name, bg) {
  return {
    id: id(), type: 'feedback', definitionId: 'check_expression', connectionId: 'internal', upgradeIndex: undefined,
    options: { expression: { isExpression: false, value: litExpression(name) } },
    isInverted: { isExpression: false, value: false },
    style: { bgcolor: bg, color: BLACK },
  };
}

function button(text, bg, steps, feedbacks, rotary = false) {
  return {
    type: 'button',
    options: { stepProgression: 'auto', rotaryActions: rotary },
    style: { text, textExpression: false, size: 'auto', alignment: 'center:center', pngalignment: 'center:center', color: WHITE, bgcolor: bg, show_topbar: false, png64: null },
    feedbacks,
    steps: { 0: { action_sets: { down: steps.down || [], up: steps.up || [], ...(rotary ? { rotate_left: steps.left || [], rotate_right: steps.right || [] } : {}) }, options: { runWhileHeld: [] } } },
    localVariables: [],
  };
}

function connection(base) {
  return {
    [CONNECTION]: {
      label: CONNECTION, moduleId: HTTP_MODULE, enabled: true, sortOrder: 0, isFirstInit: false, lastUpgradeIndex: HTTP_UPGRADE_INDEX,
      config: { prefix: base, proxyAddress: '', rejectUnauthorized: true, insecureHTTPParser: false },
    },
  };
}

function gridSize(model) {
  const M = MODELS[model];
  if (model === 'studio') return { minColumn: 0, maxColumn: 17, minRow: 0, maxRow: M.rows - 1 };
  if (model === 'plus') return { minColumn: 0, maxColumn: M.cols - 1, minRow: 0, maxRow: 3 };
  return { minColumn: 0, maxColumn: M.cols - 1, minRow: 0, maxRow: M.rows - 1 };
}

const baseUrl = opts => String(opts.base || 'http://CONTROLLER:8080').replace(/\/$/, '');

// One deck page's Companion page content { name, controls, gridSize }.
function pageContent(show, deckId, d, n, opts, id) {
  const M = MODELS[d?.model];
  if (!M) throw new Error(`deck ${deckId}: unknown model`);
  const page = d.pages?.[n];
  if (!page) throw new Error(`deck ${deckId}: no page ${Number(n) + 1}`);
  const controls = {};
  const put = (pos, c) => { (controls[pos.row] ||= {})[pos.column] = c; };
  for (let k = 0; k < M.cols * M.rows; k++) {
    const key = page.keys?.[k]; if (!key) continue;
    const text = String(keyLabel(show, key)).toUpperCase();
    const bg = rgb(key.color) ?? OFF_BG;
    if (key.do === 'page') { put(gridPos(d.model, k), button(text, bg, { down: [setPage(id, key.page - n)] }, [])); continue; }
    const press = httpGet(id, `/api/deck/press?deck=${q(deckId)}&page=${n}&key=${k}`, opts);
    const lit = litVar(key);
    put(gridPos(d.model, k), button(text, bg, { down: [press], up: [refresh(id, opts)] }, lit ? [litFeedback(id, lit, LIT[key.do])] : []));
  }
  for (let i = 0; i < (M.dials || 0); i++) {
    const sp = d.dials?.[i], pos = dialPos(d.model, i); if (!sp || !pos) continue;
    const dial = `/api/deck/dial?deck=${q(deckId)}&dial=${i}`;
    put(pos, button(`${String(show.spaces?.[sp]?.name || sp).toUpperCase()}\\nLOOKS`, OFF_BG, {
      down: [httpGet(id, `${dial}&push=1`, opts)], up: [refresh(id, opts)],
      left: [httpGet(id, `${dial}&step=-1`, opts)],
      right: [httpGet(id, `${dial}&step=1`, opts)],
    }, [], true));
  }
  return { name: String(page.name || `${d.name || deckId} ${n + 1}`).toUpperCase(), controls, gridSize: gridSize(d.model) };
}

// One deck page as a Companion page export. opts: { base, key, id, build }.
export function companionPageExport(show, deckId, d, n, opts = {}) {
  const id = opts.id || randomId;
  const page = pageContent(show, deckId, d, n, opts, id);
  return {
    version: COMPANION_FILE_VERSION,
    type: 'page',
    companionBuild: opts.build || 'qlx',
    page,
    instances: connection(baseUrl(opts)),
    connectionCollections: undefined,
    oldPageNumber: n + 1,
  };
}

// The trigger that keeps $(custom:qlx) current, as a Companion trigger list export.
function pollTriggers(opts, id) {
  return {
    [id()]: {
      type: 'trigger',
      options: { name: 'QLX TALLY POLL', enabled: true, sortOrder: 0 },
      actions: [refresh(id, opts)],
      condition: [],
      events: [{ id: id(), type: 'interval', enabled: true, options: { seconds: 1 } }],
      localVariables: [],
    },
  };
}

export function companionPollExport(opts = {}) {
  const id = opts.id || randomId;
  return {
    version: COMPANION_FILE_VERSION,
    type: 'trigger_list',
    companionBuild: opts.build || 'qlx',
    triggers: pollTriggers(opts, id),
    triggerCollections: undefined,
    instances: connection(baseUrl(opts)),
    connectionCollections: undefined,
  };
}

// Every page of a deck in one Companion 'full' export (EXPORT COMPANION · ALL PAGES), with the tally poll trigger
// and the custom variables. Pages are numbered from opts.start (default 1). In Companion 5.1.4 (IMPORT):
// - Buttons tab: import file page -> any Companion page, one at a time, nothing else touched.
// - Full Import, "Import Preserving Unselected" with Buttons (+ Triggers, Custom Variables) ticked: all pages in one
//   go at their numbers here. Ticking Buttons replaces every existing Companion page; Triggers and Custom
//   Variables replace those too. Connections are merged by label, surfaces and settings kept.
// PAGE keys jump relative to the current page, so the pages only need to stay consecutive.
export function companionDeckExport(show, deckId, d, opts = {}) {
  const id = opts.id || randomId;
  if (!MODELS[d?.model]) throw new Error(`deck ${deckId}: unknown model`);
  const start = Math.max(1, Math.floor(Number(opts.start) || 1));
  const pages = {};
  (d.pages || []).forEach((_, n) => { pages[start + n] = pageContent(show, deckId, d, n, opts, id); });
  if (!Object.keys(pages).length) throw new Error(`deck ${deckId}: no pages`);
  const custom_variables = {
    [STATE_VAR]: { description: 'QLX /api/companion (key feedback)', defaultValue: '', persistCurrentValue: false, sortOrder: 0 },
    ...(opts.key ? { [KEY_VAR]: { description: `QLX ${KEY_HEADER} value (set on this machine)`, defaultValue: '', persistCurrentValue: true, sortOrder: 1 } } : {}),
  };
  return {
    version: COMPANION_FILE_VERSION,
    type: 'full',
    companionBuild: opts.build || 'qlx',
    pages,
    triggers: opts.poll === false ? undefined : pollTriggers(opts, id),
    triggerCollections: undefined,
    custom_variables,
    instances: connection(baseUrl(opts)),
    connectionCollections: undefined,
  };
}

// What must exist on the Companion side after import (for the build sheet and the report).
export const companionSetup = base => [
  `Connection "${CONNECTION}" (${HTTP_MODULE}): Base URL ${base}`,
  `Custom variable "${STATE_VAR}" (empty): holds /api/companion for key feedback`,
  `Custom variable "${KEY_VAR}": only where the controller asks for ${KEY_HEADER} (Launch)`,
];

export const fileSlug = s => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'deck';
