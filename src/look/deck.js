// QLX Stream Deck layouts: the models, what each key does, how it reads and when it is lit. One module for the
// server (Companion presses, the Companion map), SETUP > DECKS (the editor) and RUN > DECK (the live deck), so the
// three never disagree. Pure JavaScript, no Node imports (served to the panel).
//
// Show file: "decks": { "<id>": { "name", "model", "pages": [{ "name", "keys": { "<index>": <key> } }] } }
//   key: { "do": "look" | "overlay" | "fx" | "fxstop" | "release" | "onair" | "blackout" | "safe" | "page" | "line",
//          "space", "id" (look/overlay/fx), "page" (index, for "page"), "line" (a command line), "label", "color" }
// Keys count left to right, top to bottom, from 0. Dials (Studio, Plus) are listed by model; they step through a
// space's looks (turn) and take the one shown (push), as on the Dec 5 deck.

export const MODELS = {
  studio: { name: 'Stream Deck Studio', cols: 16, rows: 2, dials: 2 },
  xl: { name: 'Stream Deck XL', cols: 8, rows: 4, dials: 0 },
  mk2: { name: 'Stream Deck MK.2', cols: 5, rows: 3, dials: 0 },
  plus: { name: 'Stream Deck +', cols: 4, rows: 2, dials: 4 },
  neo: { name: 'Stream Deck Neo', cols: 4, rows: 2, dials: 0 },
  mini: { name: 'Stream Deck Mini', cols: 3, rows: 2, dials: 0 },
};
export const ACTIONS = { look: 'TAKE LOOK', overlay: 'OVERLAY ON/OFF', fx: 'FX ON/OFF', fxstop: 'STOP ALL FX', release: 'ALL OFF (HOME)', onair: 'ON AIR ON/OFF', blackout: 'BLACKOUT ON/OFF', safe: 'SAFE ON/OFF', page: 'GO TO PAGE', line: 'COMMAND LINE' };
const SECT = { look: 'looks', overlay: 'overlays', fx: 'fx' };
const isObj = v => v && typeof v === 'object' && !Array.isArray(v);
export const keyCount = model => (MODELS[model] ? MODELS[model].cols * MODELS[model].rows : 0);

// Problems with one deck in a compiled show (for the show checker), as text.
export function deckProblems(show, id, d) {
  const out = [];
  if (!isObj(d)) return [`Deck ${id}: must be an object`];
  const M = MODELS[d.model];
  if (!M) return [`Deck ${id}: model must be one of ${Object.keys(MODELS).join(', ')}`];
  const pages = Array.isArray(d.pages) ? d.pages : [];
  if (pages.length > 30) out.push(`Deck ${id}: 30 pages at most`);
  pages.forEach((p, n) => {
    for (const [k, key] of Object.entries(isObj(p?.keys) ? p.keys : {})) {
      const at = `Deck ${id} page ${n + 1} key ${Number(k) + 1}`;
      if (!/^\d+$/.test(k) || Number(k) >= M.cols * M.rows) { out.push(`${at}: no such key on a ${M.name}`); continue; }
      if (!isObj(key) || !ACTIONS[key.do]) { out.push(`${at}: "do" must be one of ${Object.keys(ACTIONS).join(', ')}`); continue; }
      if (key.color != null && !/^#[0-9a-f]{6}$/i.test(key.color)) out.push(`${at}: color must be like #2fd17c`);
      if (SECT[key.do]) {
        const o = show[SECT[key.do]]?.[key.id];
        if (!o) out.push(`${at}: no ${key.do} "${key.id}"`);
      } else if (['fxstop', 'release', 'onair', 'blackout', 'safe'].includes(key.do)) {
        if (!show.spaces[key.space]) out.push(`${at}: no space "${key.space}"`);
      } else if (key.do === 'page') {
        if (!Number.isInteger(key.page) || key.page < 0 || key.page >= pages.length) out.push(`${at}: no page ${Number(key.page) + 1}`);
      } else if (key.do === 'line' && !(typeof key.line === 'string' && key.line.trim())) out.push(`${at}: the command line is empty`);
    }
  });
  if (d.dials != null && !Array.isArray(d.dials)) out.push(`Deck ${id}: dials must be a list of spaces`);
  for (const sp of d.dials || []) if (sp && !show.spaces[sp]) out.push(`Deck ${id}: dial space "${sp}" doesn't exist`);
  return out;
}

// The space a key works in.
export const keySpace = (show, key) => (SECT[key?.do] ? show[SECT[key.do]]?.[key.id]?.space : key?.space) || null;

// What a key says: its own label, else the object's name, else the action.
export function keyLabel(show, key) {
  if (!key) return '';
  if (key.label) return key.label;
  if (SECT[key.do]) return show[SECT[key.do]]?.[key.id]?.name || key.id || '';
  if (key.do === 'page') return `PAGE ${Number(key.page) + 1}`;
  if (key.do === 'line') return key.line;
  const sp = show.spaces[key.space]?.name || key.space || '';
  return { fxstop: 'STOP ALL FX', release: `${sp} OFF`, onair: 'ON AIR', blackout: 'BLACKOUT', safe: 'SAFE' }[key.do] || '';
}
export const keySub = (show, key) => (!key ? '' : key.do === 'line' ? 'COMMAND' : key.do === 'page' ? 'PAGE' : key.do === 'look' ? 'LOOK' : key.do === 'overlay' ? 'OVERLAY' : key.do === 'fx' ? 'FX' : String(show.spaces[key.space]?.name || key.space || '').toUpperCase());

// Lit: from what is live on the controller (whoever fired it), so a look from the switcher lights its key too.
// status: engine.status() (per space: look, overlays [{overlay}], fx [{fx}], onAir, blackout, safe).
export function keyLive(show, status, key) {
  if (!key) return false;
  const st = status?.[keySpace(show, key)];
  if (!st) return false;
  switch (key.do) {
    case 'look': return st.look === key.id;
    case 'overlay': return !!st.overlays?.some(o => o.overlay === key.id);
    case 'fx': return !!st.fx?.some(o => o.fx === key.id);
    case 'fxstop': return !!st.fx?.length; // armed: any FX running in the space
    case 'onair': return !!st.onAir;
    case 'blackout': return !!st.blackout;
    case 'safe': return !!st.safe;
    default: return false;
  }
}

// The command a press sends (null for "page" and "line", which the caller handles). Toggles read what is live now.
export function keyCommand(show, status, key) {
  const sp = keySpace(show, key), st = status?.[sp] || {}, live = keyLive(show, status, key);
  switch (key?.do) {
    case 'look': return { op: 'fire', space: sp, look: key.id };
    case 'overlay': return { op: 'overlay', space: sp, overlay: key.id, on: !live };
    case 'fx': return { op: 'fx', space: sp, fx: key.id, on: !live };
    case 'fxstop': return { op: 'fx', space: sp, fx: 'all', on: false }; // STOP ALL FX (OUT fade)
    case 'release': return { op: 'release', space: sp };
    case 'onair': return { op: 'onair', space: sp, on: !st.onAir };
    case 'blackout': return { op: 'blackout', space: sp, on: !st.blackout };
    case 'safe': return { op: 'panic', space: sp, on: !st.safe };
    default: return null;
  }
}

// A first layout for a space, as on the Dec 5 deck: its looks, then overlays and FX, with ALL OFF, ON AIR and
// BLACKOUT at the end of the last row. More than fits goes onto more pages, each with a NEXT/BACK key. A page that
// holds FX keys also gets STOP ALL FX, just before the paging key (or before ALL OFF when there is no paging).
export function autoFill(show, space, model) {
  const M = MODELS[model]; if (!M) return [];
  const n = M.cols * M.rows;
  const of = (sect, kind) => Object.entries(show[sect] || {}).filter(([, o]) => o.space === space).map(([id]) => ({ do: kind, id }));
  const items = [...of('looks', 'look'), ...of('overlays', 'overlay'), ...of('fx', 'fx')];
  const fixed = [{ do: 'release', space }, { do: 'onair', space }, { do: 'blackout', space }].slice(0, n >= 8 ? 3 : 1);
  const split = paging => {
    const out = [];
    for (let i = 0; i < items.length || !out.length;) {
      const base = n - fixed.length - (paging ? 1 : 0);
      let take = items.slice(i, i + base);
      if (take.some(k => k.do === 'fx')) take = items.slice(i, i + base - 1);
      out.push(take); i += take.length;
      if (!take.length) break;
    }
    return out;
  };
  let groups = split(false);
  const paging = groups.length > 1;
  if (paging) groups = split(true);
  const name = String(show.spaces[space]?.name || space).toUpperCase();
  const stopAt = n - fixed.length - (paging ? 1 : 0) - 1;
  const pages = groups.map((g, p) => {
    const keys = {};
    g.forEach((k, i) => (keys[i] = k));
    if (g.some(k => k.do === 'fx')) keys[stopAt] = { do: 'fxstop', space };
    fixed.forEach((k, i) => (keys[n - fixed.length + i] = k));
    return { name: p ? `${name} ${p + 1}` : name, keys };
  });
  if (paging) pages.forEach((pg, p) => { pg.keys[n - fixed.length - 1] = { do: 'page', page: (p + 1) % pages.length, label: p + 1 < pages.length ? 'MORE ▶' : '◀ BACK' }; });
  return pages;
}

// AUTO FILL into one page of an existing deck (SETUP > DECKS): page `at` is replaced by the space's layout; every
// other page is kept. Overflow pages go in right after `at`, and "page" keys on the kept pages are moved to follow
// the pages they pointed at. Returns { pages, added, left } (added = pages inserted after `at`; left = looks left out
// by ONE PAGE).
// ONE PAGE (opts.onePage): the space's looks with ALL OFF, ON AIR and BLACKOUT, no overlays or FX, never more than
// page `at`; looks that don't fit are left out and counted in `left`.
export function autoFillOne(show, space, model) {
  const M = MODELS[model]; if (!M) return { page: null, left: 0 };
  const n = M.cols * M.rows;
  const looks = Object.entries(show.looks || {}).filter(([, o]) => o.space === space).map(([id]) => ({ do: 'look', id }));
  const fixed = [{ do: 'release', space }, { do: 'onair', space }, { do: 'blackout', space }].slice(0, n >= 8 ? 3 : 1);
  const room = n - fixed.length, keys = {};
  looks.slice(0, room).forEach((k, i) => (keys[i] = k));
  fixed.forEach((k, i) => (keys[n - fixed.length + i] = k));
  return { page: { name: String(show.spaces[space]?.name || space).toUpperCase(), keys }, left: Math.max(0, looks.length - room) };
}

export function autoFillPage(pages, at, show, space, model, opts = {}) {
  const out = JSON.parse(JSON.stringify(Array.isArray(pages) && pages.length ? pages : [{ name: 'PAGE 1', keys: {} }]));
  if (!Number.isInteger(at) || at < 0 || at >= out.length) at = 0;
  let fill, left = 0;
  if (opts.onePage) { const one = autoFillOne(show, space, model); fill = one.page ? [one.page] : []; left = one.left; }
  else fill = autoFill(show, space, model);
  if (!fill.length) return { pages: out, added: 0, left };
  const added = fill.length - 1;
  for (const p of out) for (const k of Object.values(p.keys || {})) if (k?.do === 'page' && Number.isInteger(k.page) && k.page > at) k.page += added;
  for (const p of fill) for (const k of Object.values(p.keys)) if (k.do === 'page') k.page += at;
  const old = out[at]?.name;
  if (old && !/^PAGE \d+$/i.test(old)) fill[0].name = old;
  out.splice(at, 1, ...fill);
  return { pages: out, added, left };
}

// The Companion build sheet for one deck: per page and key, the GET to send and the variable that lights it.
export function companionSheet(show, id, d, base) {
  const M = MODELS[d.model];
  const L = [`# Companion: ${d.name || id} (${M.name}, ${M.rows} × ${M.cols}${M.dials ? `, ${M.dials} dials` : ''})`, '',
    `Each key is a Generic HTTP GET. Keys light from what is live on the controller (whoever fired it): poll \`${base}/api/companion\` (JSON into custom variables, every 250 to 500 ms) and add a "Variable: check value = 1" feedback per key.`, ''];
  (d.pages || []).forEach((p, n) => {
    L.push(`## Page ${n + 1}: ${p.name || ''}`, '', '| Row | Key | Label | Press (GET) | Lit when |', '|---|---|---|---|---|');
    for (let k = 0; k < M.cols * M.rows; k++) {
      const key = p.keys?.[k]; if (!key) continue;
      const press = key.do === 'page' ? `Companion: go to page ${key.page + 1}` : `\`${base}/api/deck/press?deck=${id}&page=${n}&key=${k}\``;
      const lit = key.do === 'look' ? `look_${key.id}` : key.do === 'overlay' ? `overlay_${key.id}` : key.do === 'fx' ? `fx_${key.id}`
        : ['onair', 'blackout', 'safe'].includes(key.do) ? `${key.space}_${key.do}` : key.do === 'fxstop' ? `${key.space}_fx_running` : '';
      L.push(`| ${Math.floor(k / M.cols) + 1} | ${(k % M.cols) + 1} | ${keyLabel(show, key).toUpperCase()} | ${press} | ${lit ? `\`$(generic:${lit})\` = 1` : ''} |`);
    }
    L.push('');
  });
  if (M.dials) {
    L.push('## Dials', '', '| Dial | Space | Turn left | Turn right | Push | Text |', '|---|---|---|---|---|---|');
    for (let i = 0; i < M.dials; i++) {
      const sp = d.dials?.[i]; if (!sp) continue;
      L.push(`| ${i + 1} | ${String(show.spaces[sp]?.name || sp).toUpperCase()} | \`${base}/api/deck/dial?deck=${id}&dial=${i}&step=-1\` | \`${base}/api/deck/dial?deck=${id}&dial=${i}&step=1\` | \`${base}/api/deck/dial?deck=${id}&dial=${i}&push=1\` | \`${base}/api/deck/dial?deck=${id}&dial=${i}\` (text) |`);
    }
    L.push('');
  }
  return L.join('\n');
}
