# QLX windowing, scaling, and Default (RUN / Playback) UI — design review

> **Status (2026-12-13):** Phases 1 to 6 are built; see **§7 As built**. Density steps were raised after a first try on the desktop app: COMPACT 1, STANDARD 1.5, CONTROL ROOM 2 (AC: CONTROL ROOM "maybe it needs to be actually 2"). Phase 0 and the optional 82 px chrome-wrap change in Phase 5 are not built. Resize and DPI behaviour still needs a check on the Windows machine.

Read-only review (2026-12-12). This file is versioned in the QLX repo at `docs/handoff/qlx-tauri-ui-design.md`. Tracker: **KD-1**. Primary handoff: `docs/handoff/agent-handoff-tauri-ui-playback.md`. No product code changed in this review.

**Scope:** Tauri desktop shell, shared look UI (`public/look/`), and the RUN → **PLAYBACK** surface (default operator view), including menu chrome, playback boards, overlay/FX tiles, and resize behavior in browser vs desktop.

---

## Executive summary

| Symptom (user report) | Primary drivers in current code |
|----------------------|----------------------------------|
| Desktop opens with very small fonts/layout | **Intentional compact desktop typography** (9–13px across chrome and playback secondary controls), not a separate “control room” scale. Base `html` is **14px sans** (`core.css`) but look chrome overrides to **mono at 9–12px**. |
| Desktop not resizable | **Source config sets `resizable: true`**; there is **no** `minWidth`/`maxWidth` and **no** window-state plugin. Non-resizable behavior on a test machine should be verified against the installed build (see §1.3). |
| Web degrades when resized freely | **No minimum viewport guardrails**; playback uses **fluid grids** and **flex-wrapped overlay rows** that shrink targets and hide chrome items without blocking undersized layouts. |

The codebase already contains a **FULL SCREEN** playback mode (`body.full`) with **container-query scaling** for look buttons — but it is **opt-in**, hides chrome, and **does not scale overlay/FX tiles** to the same degree. The gap is a **first-class “Control room” density** for normal windowed desktop and guarded minimum sizes for web.

---

## 1. Root cause analysis

### 1.1 Why the Windows Tauri app can look “tiny”

#### A. Default window geometry and DPI handling

**File:** `desktop/src-tauri/tauri.conf.json`

| Setting | Lines | Value | Effect |
|---------|-------|-------|--------|
| `width` / `height` | 17–18 | **1440 × 900** (logical) | First-run window size; not maximized. |
| `resizable` | 19 | **true** | Window edges should resize. |
| `create` | 20 | **false** | Window is created in Rust (see below), not auto-created from config alone. |

**File:** `desktop/src-tauri/src/main.rs`

| Behavior | Lines | Notes |
|----------|-------|-------|
| Window build | 218–250 | `WebviewWindowBuilder::from_config` then `.build()`; navigates to `http://127.0.0.1:{port}/`. |
| Post-create sizing | — | **No** `set_size`, `set_min_size`, `maximize`, `center`, or **webview zoom** calls. |
| DPI / scale | — | **No** `scale_factor` read or compensation; relies on Tauri/WebView2 defaults. |

There is **no** `tauri-plugin-window-state`, **no** persisted geometry, and **no** `devtools` / zoom tuning in the shell.

**Implication:** On a large / high-DPI monitor, a **non-maximized 1440×900** window is a modest fraction of the screen. If the OS or WebView2 applies an unexpected scale (e.g. browser zoom ≠ 100%, or a mismatched per-monitor DPI story), content can look **physically small** even though CSS pixels are “correct.” The repo does not detect or correct that.

#### B. Compact “console” typography (main legibility issue)

The look panel **overrides** the v2 base font stack with **small mono** sizes tuned for dense engineering UIs, not 2–3 m viewing distance.

**File:** `public/v2/core.css`

| Rule | Line | Value |
|------|------|-------|
| `html, body` font | 6 | **`14px/1.3` sans** (base document) |

**File:** `public/look/look.css` — chrome (applies to **every** page, including PLAYBACK)

| Element | Lines | Font / size | Approx. target |
|---------|-------|-------------|----------------|
| `--chrome-top` | 13 | **40px** row height | Menu bar |
| `.modes button` | 18 | **700 11px** mono, `min-height: 26px` | RUN / EDIT / SETUP |
| `#nav.view-links button` | 19 | padding `0 8px`, bottom border tab | PLAYBACK, STAGE, … |
| `#nav button` (tabs) | 78 | **600 12px** mono | Page tabs |
| `.stat-slot` | 29 | **700 9px/1.25** mono | ON AIR / PROG chips |
| `.chrome-tool` | 43 | **700 11px**, `min-height: 28px` | TOOLS / VIEWS |
| `.showchip b` | 50 | **700 11px** mono | Show name |

**File:** `public/look/look.css` — PLAYBACK board (default RUN page)

| Element | Lines | Font / size | Min touch / click |
|---------|-------|-------------|-------------------|
| `.board .bh` | 219 | **600 13px** mono | Space title row |
| `.board .airbtn`, `.safebtn` | 224 | **700 10px**, pad `4px 9px` | ~22–26px tall |
| `.shot-status` | 231 | **`clamp(14px, 1.3cqi, 18px)`** | PROGRAM / NEXT (best on board) |
| `.board .lk button` (looks) | 298 | **`clamp(14px, 1.5cqi, 20px)`**, `min-height: 56px` | Primary shots |
| `.board .go button` (TAKE) | 309 | **700 13px**, `padding: 12px` | Primary transport |
| `.board .sub button` (overlays/FX) | 317 | **600 11px**, `padding: 6px 9px` | **~28px tall** |
| `.board .sub .k` (OVERLAYS label) | 315 | **78px** wide label column | — |
| `.mini` | 456 | **600 10px** | STOP ALL FX, BPM, etc. |
| LIVE suffix on FX | 330 | **700 9px** | “· LIVE” |
| `.board .fxb` | 334–335 | `max-width: 272px` / **224px** on name btn | Wrap + narrow cap |
| Channel map dots | 239 | **8×8px** | Preview only |

**File:** `public/look/run.js` — structure

| Area | Lines | Behavior |
|------|-------|----------|
| Board layout | 366–467 | Header → status → **look grid** → TAKE row → preview → **secondary** (GM, overlays, FX, bus, footer) |
| Overlay/FX DOM | 388–420 | **Flex-wrap row** of `.sub` buttons, not a fixed grid |

On a **1920×1080** or **2560×1080 (19:9)** display with one or two spaces visible, **many overlay/FX names sit in 11px buttons** in wrapped rows — readable at the keyboard, not at director distance.

#### C. FULL SCREEN mode exists but is not the default

**Files:** `public/look/app.js` 902–914; `public/look/look.css` 461–479; `public/look/run.js` 547–553

- Toggle: PLAYBACK → **FULL SCREEN** (`Q.setFull`, storage key `qlx.full`).
- Effect: hides `#chrome` and `#cmd`; scales **look** buttons with `cqi`; sets multi-column board grid from `innerWidth / 560`.
- **Gap:** `body.full` rules **do not** raise overlay/FX font sizes or impose a tile grid; only `.sub button` / `.mini` get `min-height: clamp(34px, 3cqi, 44px)`.

Operators who do not discover FULL SCREEN stay on the **dense windowed** layout.

---

### 1.2 Why the web app degrades under arbitrary resizing

#### No minimum usable viewport

- **`public/look/index.html` line 5:** `viewport` allows any width; no `minimum-scale` lock.
- **`public/look/look.css` line 168:** `#page` height is calc’d from chrome + **86px** command bar; **no `min-width`** on `body`, `#chrome`, or `.playpage`.
- Browser window can be narrowed until grids collapse and chrome **overflow-hidden** clips tabs (`look.css` 45–46, `app.js` `layoutNavTabs` ~1068+).

#### Playback grid behavior

**`look.css` 212–213:**

```css
.boards { grid-template-columns: repeat(auto-fit, minmax(min(420px, 100%), 1fr)); }
```

Below ~420px per column, boards stack; overlay rows still **flex-wrap** with **11px** controls.

#### Chrome reflow breakpoints (web)

**`public/look/touch.css`:**

| Breakpoint | Lines | Effect |
|------------|-------|--------|
| `max-width: 1100px` | 63–66 | Hide parts of status clock |
| `max-width: 900px` | 67–75 | **Chrome wraps to 82px** (two rows); `#page` height recalculated |
| `pointer: coarse` | 15–49 | 44px min controls (tablets); **desktop mouse users do not get this** |

#### Nav tab packing

**`public/look/app.js`:** `LINK_BAR_HIDE_TOP` / `LINK_BAR_SHOW_TOP` (1080px), `layoutNavTabs` hides overflow tabs → **VIEWS ▾** menu. Shrinking width **removes visible page tabs** without preventing the layout from becoming unusably narrow.

#### Command bar

**`look.css` 105, 174:** Fixed **86px** bottom bar; input `min-width: 120px`. On very short viewports, playback vertical space shrinks; no “minimum operator height” warning.

---

### 1.3 Why the desktop app might appear “not resizable”

**Current repository facts:**

1. **`tauri.conf.json` line 19:** `"resizable": true` (unchanged since initial ship in `9fb4004`).
2. **`main.rs`:** Does not call `set_resizable(false)`.
3. **`capabilities/default.json`:** Does not include permissions to change resizable at runtime (irrelevant if creation uses `true`).
4. **No `minWidth` / `minHeight` / `maximized: true`** in config.

**Plausible explanations on a test machine (verify on device):**

| Hypothesis | Check |
|------------|--------|
| **Older installer** built before `resizable: true` or with a broken window create path | Compare **About** shell version to `0.5.6`; rebuild from current `main`. |
| **Window not actually “main”** / failed setup (engine version mismatch historically exited before show — see `main.rs` 147–163, commit `7540d38`) | Confirm window opens and `QLX.desktopShell` is true in ABOUT (`app.js` 1675, 1711). |
| **User expectation** (fixed aspect “kiosk”) vs OS maximize handle | Confirm OS resize handles; try maximize. |
| **Very small fixed client area** if outer window is small and user interprets as “can’t make UI bigger” | Resize vs **UI scale** (zoom / density preset) — resizing window does not enlarge fonts without `cqi` or `rem` scaling. |

**Gap:** Even when resizable, there is **no minimum size**, so users can reproduce “unusable” layouts identical to web.

---

## 2. Windowing and resize guardrails (Tauri + web)

### 2.1 Tauri desktop — recommended defaults

| Recommendation | Suggested value | Rationale |
|----------------|-----------------|-----------|
| Initial size | **maximized** on first launch (or 1600×1000 centered) | Fills control-room monitors; avoids “postage stamp” 1440×900. |
| `minWidth` × `minHeight` | **1280 × 720** (logical) | Matches minimum playback layout below; prevents accidental micro-window. |
| `resizable` / `maximizable` | **true** (explicit in config) | Document in release notes; add runtime assert in dev. |
| Window state | **`tauri-plugin-window-state`** | Remember size/position/maximized across sessions. |
| WebView zoom | On `setup`, read `window.scale_factor()`; if content &lt; 100% zoom, **`set_webview_zoom`** to compensate (requires capability `core:webview:allow-set-webview-zoom`) | Mitigates “everything tiny” on mis-scaled WebView2 profiles. |
| Optional menu | **View → Zoom / UI density** (shell-only or web feature flag via `Q.desktopShell`) | User correction without OS display settings. |

**Files to touch (implementation phase):**

- `desktop/src-tauri/tauri.conf.json` — `minWidth`, `minHeight`, `maximized` (first run only if not using plugin).
- `desktop/src-tauri/Cargo.toml` — window-state plugin dependency.
- `desktop/src-tauri/src/main.rs` — after `build()`, `set_min_size`, optional `maximize()`, zoom probe, plugin init.
- `desktop/src-tauri/capabilities/default.json` — zoom + window-state permissions.

### 2.2 Web — recommended guardrails

| Recommendation | Mechanism |
|----------------|-----------|
| **Minimum operator viewport** | When `Q.mode === 'run'` && `Q.page === 'playback'`, apply `body` or `#page` **`min-width: 1024px`** and **`min-height: 600px`** (tune after user test). |
| **Undersize banner** | If `innerWidth` or `innerHeight` below threshold, show **non-blocking** fixed banner: “Window too small for playback — widen or use FULL SCREEN.” |
| **Do not block** SETUP/EDIT | Guardrails scoped to RUN playback only (preserve admin on small laptops). |
| **Safe breakpoints** | Treat **1280**, **1440**, **1920** as layout QA widths; document in QA checklist. |
| **Prevent horizontal “mystery clip”** | Keep `layoutNavTabs` overflow menu, but at `min-width` trigger prefer **VIEWS** over zero-width tabs. |

### 2.3 UI scale / density presets (Tauri + web)

Introduce a single scaling variable, e.g. **`--ui-scale`** on `html`, with presets:

| Preset | `--ui-scale` | Audience |
|--------|--------------|----------|
| **Compact** | `1` (current) | Programmer at desk, multi-monitor |
| **Standard** | `1.5` (as built; design said 1.12) | Default laptop |
| **Control room** | `1.28`–`1.35` | 2–3 m viewing, 1080p–1440p |

**Implementation pattern:**

```css
html { font-size: calc(14px * var(--ui-scale, 1)); }
```

Scope **density rules** in `look.css` so chrome and `.board .sub` buttons use **`rem`** or multiply existing clamps by `var(--ui-scale)`.

**Persistence:**

- User: `localStorage` `qlx.ui.density` (`app.js` pattern like `qlx.full`).
- App default (optional): `/api/settings` for kiosk tablets.

**Desktop default:** If `Q.desktopShell`, default preset **Standard** or **Control room** (product decision).

**Relation to FULL SCREEN:** Keep `body.full` as “immersive multi-space wall”; density preset improves **windowed** daily use.

---

## 3. Control surface redesign — Default page (RUN / PLAYBACK)

Design goals: preserve theme (dark console, blue RUN accent, overlay gold, FX purple), preserve all actions and command-line parity, improve **hierarchy**, **legibility**, and **stable layout** per project rule (fixed chrome + pane; no reflow on segment clicks).

### 3.1 Information architecture (one board per space)

**Current order** (`run.js` 466–467):  
`header → PROGRAM/NEXT → look grid → TAKE/BACK/RELEASE → channel preview → GM → overlays → FX → bus → footer`.

**Proposed zones** (same data, clearer groups):

```
┌─────────────────────────────────────────────────────────────┐
│ ZONE A — Space identity + tally (ON AIR, PROG, MANUAL)      │  ← enlarge to 16–18px title
├─────────────────────────────────────────────────────────────┤
│ ZONE B — PROGRAM / NEXT (hero readout)                      │  ← 20–24px on 1080p+ desktop
├─────────────────────────────────────────────────────────────┤
│ ZONE C — Look shots (primary grid) + TAKE / BACK / RELEASE  │  ← min 64px row height CR preset
├─────────────────────────────────────────────────────────────┤
│ ZONE D — Live layers: OVERLAYS | FX | FX BUS (tabbed pane)   │  ← grid tiles, not wrap-only
├─────────────────────────────────────────────────────────────┤
│ ZONE E — Masters: GM / FXGM / BLACKOUT / WORK LIGHTS        │  ← single row, larger sliders
├─────────────────────────────────────────────────────────────┤
│ ZONE F — Channel preview (collapsible, default collapsed CR)│
└─────────────────────────────────────────────────────────────┘
```

**Separation of concerns:**

- **Primary live triggers:** looks, TAKE, overlays, FX on/off (zone C–D).
- **Secondary / risk:** RELEASE, BLACKOUT, STOP ALL FX, CLEAR MANUAL, WORK LIGHTS (zone E–F footer).
- **Tertiary:** BPM/KILL mini buttons → overflow “more” menu or secondary row on tile (reduces 10px clutter).

### 3.2 Menu bar (chrome)

| Change | Current | Proposed (Control room preset) |
|--------|---------|--------------------------------|
| Bar height | 40px (`--chrome-top`) | **48px** |
| RUN/EDIT/SETUP | 11px, 26px min-height | **13px**, **36px** min-height |
| Page tabs | 12px | **13–14px**; increase horizontal padding to **12px** |
| Stat chips | **9px** | **11px**, min-height **22px** |
| TOOLS / VIEWS | 11px, 28px | **12px**, **36px** |

Keep **single-row chrome** on ≥1280px; use existing **VIEWS ▾** overflow (`app.js`) rather than wrapping to 82px until &lt;900px.

### 3.3 Overlay / FX tiles (16:9 and 19:9)

**Problems today:**

- Flex-wrap + **11px** text + **max-width 224px** on FX name (`look.css` 334–335).
- Label column fixed **78px** (`.sub .k`) wastes horizontal space on ultrawide boards.
- Many tiles on one row → **tiny slivers** when `auto-fit` shrinks look grid but overlays share the row.

**Proposed grid rules** (inside `.play-secondary` or new `.layer-pane`):

| Container width (board) | Overlay/FX grid columns |
|-------------------------|-------------------------|
| &lt; 480px | 2 columns |
| 480–900px | 3 columns |
| &gt; 900px | **4–6 columns** (`auto-fill`, **`minmax(140px, 1fr)`** Control room; **`minmax(112px, 1fr)`** Standard) |

**Tile spec (Control room):**

- Min height **48px** (56px for FX with level line).
- Font **13px** semibold name; level **11px** secondary.
- **LIVE / ON** state: keep inset rail; add **12px** badge pill (replace 9px `::after` LIVE).
- **HIT** overlays: dashed border + icon, not only border-style.

**CSS sketch location:** extend `look.css` block 313–342 with `@container` queries (boards already have `container-type: inline-size` line 213).

### 3.4 Primary buttons (TAKE / looks)

Windowed desktop should move **closer to `body.full` clamps** without hiding chrome:

| Control | Current windowed | Proposed windowed (CR) |
|---------|------------------|-------------------------|
| Look buttons | clamp 14–20px, 56px min | clamp **16–22px**, **64px** min |
| TAKE | 13px | **15px**, min-height **48px** |
| PROGRAM/NEXT | clamp 14–18px | clamp **18–22px** |

Reuse **existing** `cqi` pattern from lines 231, 298 — increase multipliers for `body[data-density="control-room"]` or `[data-ui-scale]`.

### 3.5 Stable layout (AC ground rule)

When adding **OVERLAYS | FX | FX BUS** segment inside a board:

- Put segments in a **fixed sub-header** on the board (zone D).
- Swap panes with **`[hidden]`** or a single full-width grid slot — **do not** reorder GM above/below overlays on mode change.
- Continue **paint-in-place** for LIVE levels (`run.js` `paintBoard`) for tiles that stay in the DOM.

### 3.6 Command bar (86px)

Optional Control room tweaks:

- Raise `--cmd-h` to **96px** when density ≠ compact.
- `cmdline` font **13px** (from 11px selects / 15px cmdmark at line 176).

Keep command bar **fixed**; chips already `position: fixed` above bar (`look.css` 148–152).

---

## 4. Prioritized implementation plan

Phases are ordered for maximum operator impact with contained risk. Each item names files only — **no edits were made** in this review.

### Phase 0 — Verify on test machine (0 code)

- [ ] Confirm QLX.exe version **0.5.6** matches engine (`main.rs` `SHELL_VERSION` check).
- [ ] On desktop ABOUT, confirm **DESKTOP SHELL** (`app.js` 1675).
- [ ] Drag window edges; record **innerWidth/innerHeight** vs physical size; check `window.devicePixelRatio`.
- [ ] Compare same URL in **Edge** at 100% zoom vs Tauri.

### Phase 1 — Tauri window guardrails (high)

| Task | Files |
|------|--------|
| Add `minWidth` **1280**, `minHeight` **720** | `desktop/src-tauri/tauri.conf.json` |
| First-run **maximize** or larger default | `tauri.conf.json` +/or `main.rs` |
| Add **window-state** plugin (save geometry) | `Cargo.toml`, `main.rs`, `tauri.conf.json` plugins block |
| Log scale factor at startup; optional zoom fix | `main.rs`, `capabilities/default.json` |
| Document Windows **Display scale** expectation | `docs/` (user-facing install) |

### Phase 2 — UI density preset (high)

| Task | Files |
|------|--------|
| `--ui-scale` + `html` font-size | `public/look/look.css`, `public/v2/core.css` (careful cascade) |
| `Q.UI_DENSITY` + SETTINGS UI | `public/look/app.js`, `public/look/settings.js` |
| `body[data-density="compact|standard|control-room"]` rules for chrome + boards | `public/look/look.css` |
| Default **Standard** on `Q.desktopShell` | `public/look/app.js` (~1711) |

### Phase 3 — PLAYBACK layout & overlay grid (high)

| Task | Files |
|------|--------|
| Zone D tabbed overlay/FX/bus pane | `public/look/run.js` (board template), `look.css` |
| Container-query tile grid | `look.css` (313–342 region) |
| Increase windowed clamps (looks, TAKE, shot-status) | `look.css` 231, 298, 309 |
| Collapsible channel preview default for CR | `run.js`, `look.css` 236–238 |
| Extend `body.full` overlay rules | `look.css` 461–479 |

### Phase 4 — Web resize guardrails (medium)

| Task | Files |
|------|--------|
| `min-width` / `min-height` on playback | `look.css` or `touch.css` with `body[data-mode="run"]` |
| Undersize banner component | `app.js`, small `look.css` block |
| QA breakpoints 1024 / 1280 / 1920 | internal test checklist |

### Phase 5 — Chrome ergonomics (medium)

| Task | Files |
|------|--------|
| Raise `--chrome-top` under density preset | `look.css` 13–18 |
| Stat chip 9px → scaled rem | `look.css` 29–34 |
| Reduce 82px chrome wrap until lower breakpoint | `touch.css` 67–75 (optional) |

### Phase 6 — Polish & accessibility (lower)

| Task | Files |
|------|--------|
| Focus visible on playback tiles | `look.css` |
| `prefers-contrast` for LIVE badges | `look.css` |
| Keyboard shortcuts doc in HELP for density / full screen | help content in `app.js` / help HTML |

---

## 5. Files inspected (reference)

| Path | Role |
|------|------|
| `desktop/src-tauri/tauri.conf.json` | Window size, resizable, create:false |
| `desktop/src-tauri/src/main.rs` | Window builder, engine lifecycle |
| `desktop/src-tauri/capabilities/default.json` | IPC permissions |
| `desktop/src-tauri/Cargo.toml` | Tauri 2 deps |
| `public/look/index.html` | Stylesheet chain, viewport |
| `public/v2/core.css` | Base 14px, `.seg` tabs |
| `public/look/look.css` | Chrome, playback boards, full screen, overlays |
| `public/look/touch.css` | Narrow/coarse breakpoints |
| `public/look/app.js` | Shell, chrome, full screen, nav pack, desktop detection |
| `public/look/run.js` | PLAYBACK page structure and paint |
| `public/look/settings.js` | User/app prefs (no UI scale today) |

---

## 6. Success metrics (acceptance)

- At **1920×1080**, **Control room** preset: overlay tile text **≥13px**, tile height **≥48px**, chrome tab text **≥13px** without enabling FULL SCREEN.
- Tauri: window **resizable**, **≥1280×720**, opens **maximized** or restored from last session.
- Web: below **1024×600**, user sees **guardrail message**; no silent clip of RUN tabs without VIEWS affordance.
- Segment switch **OVERLAYS / FX** inside a board does not move TAKE row or look grid (stable layout rule).

---

*Document prepared for review before implementation. Align preset defaults with stakeholder preference (operators vs programmers).*

---

## 7. As built (2026-12-13)

| Item | Built | Files |
|------|-------|-------|
| Window floor | `minWidth` 1280, `minHeight` 720 in config; at runtime the floor is clamped to the monitor work area (a 1366×768 screen at 125 % gets 1093×614) | `tauri.conf.json`, `main.rs` `min_size_for` |
| Window state | `tauri-plugin-window-state` 2, SIZE + POSITION + MAXIMIZED, restored on window create, saved on close | `Cargo.toml`, `main.rs` |
| First run | No saved state file: window opens maximized | `main.rs` `apply_window_guardrails` |
| Zoom probe | Scale factor logged at startup; `QLX_ZOOM` (0.5 to 3.0) sets WebView zoom. No automatic zoom correction | `main.rs` `zoom_from` |
| Density | `density.js`: COMPACT 1, STANDARD 1.5, CONTROL ROOM 2; `localStorage` `qlx.ui.density`; `<html data-density>` + `--ui-scale` | `public/look/density.js`, `app.js` |
| Density default | STANDARD in the desktop shell, COMPACT in a browser | `density.js` `fallback` |
| SETTINGS | USER > DENSITY row: three presets, DEFAULT reset | `settings.js` |
| ABOUT | HTTPS AND APP panel shows VIEWPORT (`innerWidth`×`innerHeight` @ `devicePixelRatio`) and DENSITY, for the Phase 0 check | `app.js` |
| Scaled sizes | Every chrome and PLAYBACK size is its COMPACT size × `--ui-scale`: chrome 40 / 60 / 80 px, look keys 56 / 84 / 112 px high and 150 / 225 / 300 px minimum wide (11 / 8 / 5 columns on a 1920 board), TAKE row, tabs, tiles, gaps | `look.css` (UI density block) |
| Chrome in rem (phase 5) | `html` is 14 px × `--ui-scale`; appmark, modes, page tabs, stat chips, LINK chip, clock, tools, show chip and the PLAYBACK filter row are in rem. The LINK chip tucks into VIEWS at 1020 px × (1 + (scale − 1) / 2) | `look.css`, `app.js` `navScale` |
| Minimum viewport (phase 4) | RUN > PLAYBACK keeps 1024 px width and scrolls sideways below it; under 1024×600 a banner names the window size and the fix (WIDEN / FULL SCREEN / LOWER DENSITY). It takes no clicks; SETUP and EDIT are not affected | `density.js` `PLAY_MIN`, `app.js` `Q.paintUndersize`, `look.css` |
| TAKE row | TAKE / BACK / RELEASE stay pinned to the bottom of the page when the looks run past the window (sticky; its place in the board does not change) | `look.css` |
| Focus and contrast (phase 6) | `:focus-visible` outline on looks, TAKE row, tiles, tabs, masters, ON AIR, preview toggle and filter row (outline only, no layout change); `prefers-contrast: more` makes LIVE, PGM, the selected tab and ON AIR read without tint | `look.css` |
| Keys (phase 6) | Ctrl+Alt+F FULL SCREEN; Ctrl+Alt+= / Ctrl+Alt+- DENSITY up / down; Ctrl+Alt+0 DENSITY DEFAULT; listed in HELP > KEYS | `check.js`, `src/look/cli/help.js` |
| QA widths | Rendered at 1024×600, 1280×720 and 1920×1080 in each DENSITY with the KGO show (70 looks): no sideways scroll at 1024 and up, TAKE row on screen, banner at 900×560 | — |
| PLAYBACK zones | A tally, B PROGRAM/NEXT, C looks + TAKE (`.play-shots`), D tabbed layers (`.play-layers`), E masters GM / FXGM / BLACKOUT / CLEAR MANUAL / WORK LIGHTS (`.play-masters`), F channel preview | `run.js` |
| Layer tabs | OVERLAYS / FX / FX BUS, only the kinds the space has; live count on each tab, dot on a hidden tab with live layers; pick kept per space (`qlx.play.layer.<space>`) | `run.js` `layers`, `showLayer` |
| Stable layout | Panes share one grid cell (`grid-area:1/1`), hidden panes `visibility:hidden` + `inert`; a tab click repaints in place, no rebuild | `look.css`, `run.js` |
| Tile grid | Container query on `.board`: 2 columns under 480 px, 3 to 900 px, then auto-fill `minmax(--tile-min)`; tile height 34 / 51 / 68 px, minimum width 128 / 192 / 256 px | `look.css` |
| Channel preview | Caption button collapses the map on every board; default collapsed in CONTROL ROOM (`qlx.play.preview`) | `run.js`, `look.css` |
| FULL SCREEN | Tiles and tabs also grow with the board (`cqi`) | `look.css` |
| Commands | Every `data-run` key and `Q.send` path unchanged | `test/look-playback-zones.test.js` |

Tests: `test/look-density.test.js`, `test/look-density-phases.test.js`, `test/look-playback-zones.test.js`, `test/desktop-window.test.js`, Rust unit tests in `main.rs` (`cargo test` in `desktop/src-tauri`).

Needs a device check (Windows test machine): resize handles and the 1280×720 floor, first-run maximize and restore after restart, multi-monitor restore position, `devicePixelRatio` at 100 / 125 / 150 % display scale, `QLX_ZOOM`, and the §6 acceptance sizes at 1920×1080 in CONTROL ROOM.
