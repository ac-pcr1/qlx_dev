# Agent handoff — Tauri windowing, RUN PLAYBACK UI

**Audience:** next acting agent  
**Project store:** `/cursor/stores/bc-eac11ff6-dc27-4b46-9130-87db65e5db53/`  
**Date:** 2026-12-13 (America/Los_Angeles)  
**Status tags:** `designed-not-built` · `needs-device-check` · `ruling`

---

## Part 1 — User symptoms and code facts (`needs-device-check` / `ruling`)

Operators report small desktop UI, weak web resize, and small overlay/FX tiles on RUN **PLAYBACK**.

| Item | Fact | Tag |
| --- | --- | --- |
| Desktop type size | Look chrome and PLAYBACK secondary controls use **9–13px** mono; not a separate control-room scale | ruling |
| Base document font | `public/v2/core.css` line 6: **`14px/1.3` sans** | ruling |
| Chrome height | `public/look/look.css` line 13: **`--chrome-top: 40px`** | ruling |
| RUN / EDIT / SETUP | `look.css` line 18: **`700 11px`**, `min-height: 26px` | ruling |
| Page tabs | `look.css` line 78: **`600 12px`** | ruling |
| Status chips | `look.css` line 29: **`700 9px/1.25`** | ruling |
| Overlay / FX tiles | `look.css` line 317: **`600 11px`**, `padding: 6px 9px` (~28px tall) | ruling |
| Look shot buttons | `look.css` line 298: **`clamp(14px, 1.5cqi, 20px)`**, `min-height: 56px` | ruling |
| TAKE row | `look.css` line 309: **`700 13px`**, `padding: 12px` | ruling |
| Command bar | `look.css` lines 13, 105: **`--cmd-h: 86px`** | ruling |
| Touch enlargement | `public/look/touch.css` lines 15–49: 44px targets apply only when **`(pointer: coarse)`** | ruling |
| Desktop not resizable (report) | `desktop/src-tauri/tauri.conf.json` line 19: **`resizable: true`**; `main.rs` does not call `set_resizable(false)` | needs-device-check |
| Test machine | Confirm **QLX.exe 0.5.6**, **DESKTOP SHELL** in ABOUT (`app.js` ~1675), resize handles, `devicePixelRatio` | needs-device-check |

**Design / tracker**

- Design: `docs/handoff/qlx-tauri-ui-design.md` (full RCA, phases, acceptance)
- Project store mirror: `/cursor/stores/bc-eac11ff6-dc27-4b46-9130-87db65e5db53/docs/qlx-tauri-ui-design.md`
- Tracker: Tauri UI and PLAYBACK scaling (**KD-1**)

**Code today (do not change behavior in docs-only PR):** PLAYBACK is `public/look/run.js` page id **`playback`**. Board order: header → PROGRAM/NEXT → look grid → TAKE → channel preview → GM → overlays → FX → FX BUS. Overlay/FX use **flex-wrap** `.sub` rows (`run.js` lines 388–420). **FULL SCREEN** (`Q.setFull`, `qlx.full`) hides chrome and scales looks more than overlays (`look.css` lines 461–479).

---

## Part 2 — Tauri window guardrails (`designed-not-built`)

| Item | Fact | Tag |
| --- | --- | --- |
| Default size | `tauri.conf.json` lines 17–18: **1440 × 900** logical; not maximized | designed-not-built |
| Window create | `create: false`; `main.rs` lines 218–250 **`WebviewWindowBuilder::from_config`** | ruling |
| Min size | **No** `minWidth` / `minHeight` in config today | designed-not-built |
| Window state | **No** `tauri-plugin-window-state` | designed-not-built |
| WebView zoom | **No** `scale_factor` log or `set_webview_zoom` in `main.rs` | designed-not-built |
| **Target** | `minWidth` **1280**, `minHeight` **720**; first-run maximize or restore; optional zoom probe | designed-not-built |
| **Files** | `desktop/src-tauri/tauri.conf.json`, `src/main.rs`, `Cargo.toml`, `capabilities/default.json` | designed-not-built |

---

## Part 3 — UI density presets (`designed-not-built`)

| Item | Fact | Tag |
| --- | --- | --- |
| Presets | **Compact** (`--ui-scale: 1`), **Standard** (`1.12`), **Control room** (`1.28`–`1.35`) | designed-not-built |
| Mechanism | `html { font-size: calc(14px * var(--ui-scale, 1)); }`; `body[data-density=…]` rules in `look.css` | designed-not-built |
| Persistence | `localStorage` **`qlx.ui.density`** (`app.js` pattern like `qlx.full`) | designed-not-built |
| SETTINGS UI | `public/look/settings.js` (no scale control today) | designed-not-built |
| Desktop default | When **`Q.desktopShell`**, default **Standard** or **Control room** (product decision) | designed-not-built |

---

## Part 4 — RUN PLAYBACK layout (`designed-not-built`)

| Item | Fact | Tag |
| --- | --- | --- |
| Zone model | A tally, B PROGRAM/NEXT, C looks + TAKE, D **tabbed** OVERLAYS / FX / FX BUS grid, E GM/FXGM, F preview (collapsible in Control room) | designed-not-built |
| Overlay grid | `@container` on `.board` (`look.css` line 213); tiles **≥48px** tall, name **≥13px** at 1920×1080 Control room | designed-not-built |
| Windowed clamps | Raise look/TAKE/`shot-status` clamps toward `body.full` values without hiding chrome | designed-not-built |
| Chrome (Control room) | `--chrome-top` **48px**; modes **13px** / **36px** min-height; tabs **13–14px** | designed-not-built |
| **Files** | `public/look/run.js`, `public/look/look.css`, optional `touch.css` | designed-not-built |

---

## Part 5 — Web resize guardrails (`designed-not-built`)

| Item | Fact | Tag |
| --- | --- | --- |
| Minimum viewport | RUN **PLAYBACK** only: e.g. **`min-width: 1024px`**, **`min-height: 600px`** | designed-not-built |
| Undersize banner | Non-blocking message; suggest widen or FULL SCREEN | designed-not-built |
| Breakpoints | Chrome wraps at **`max-width: 900px`** to **82px** tall (`touch.css` lines 67–75) | ruling |
| Nav overflow | Hidden tabs → **VIEWS ▾** (`app.js` `layoutNavTabs`) | ruling |
| Board grid | `look.css` lines 212–213: **`minmax(min(420px, 100%), 1fr)`** | ruling |

---

## Part 6 — Constraints for implementation (`ruling`)

| Item | Fact | Tag |
| --- | --- | --- |
| Dark console theme | Keep `look.css` `:root` program/preview/live/FX tokens | ruling |
| Command-line parity | Keep all **`data-run`** keys and **`Q.send`** paths on PLAYBACK buttons | ruling |
| Stable layout | Segment click on one board must not move TAKE row or look grid; use `[hidden]` panes (`.cursor/rules/ui-stable-layout.mdc`) | ruling |
| FULL SCREEN | Keep **`body.full`** as immersive mode; density preset improves windowed use | ruling |

---

## Part 7 — Phase 0 on test machine (`needs-device-check`)

| Step | Action | Tag |
| --- | --- | --- |
| 1 | Confirm shell and engine version **0.5.6** | needs-device-check |
| 2 | Confirm **DESKTOP SHELL** on ABOUT | needs-device-check |
| 3 | Drag window edges; record whether resize works | needs-device-check |
| 4 | Record **`innerWidth`**, **`innerHeight`**, **`devicePixelRatio`** | needs-device-check |
| 5 | Compare **Edge** at 100% zoom vs Tauri at same URL | needs-device-check |

---

## Start here

**Acting agent: run Phase 0 on the user test machine.** Then implement **Phase 1 (Tauri guardrails)** and **Phase 2 (UI density)** per `docs/handoff/qlx-tauri-ui-design.md`. Run Phase 3 (PLAYBACK layout) after density lands. Verify acceptance metrics in design doc §6 before merge.