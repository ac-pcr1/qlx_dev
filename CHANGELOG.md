# QLX changes

Numbering: `0.<milestone>.<patch>` until the first on-air use, which is 1.0.0. A release is a tag `vX.Y.Z`. See docs/RELEASES.md.

## Unreleased
- Page jump from the command line. `TAB n` opens a numbered page (TAB 43 = SETTINGS > SYSTEM > FAILOVER; TAB 4 = the
  SYSTEM group); `TAB` alone goes back to the last page; `PAGE name` takes a start of a name or the full path
  (`PAGE FAIL`, `PAGE SETTINGS SYSTEM SETUP`); a whole page name alone (`GROUPS`, `OUTPUTS`) also jumps. The numbers show on
  the header tabs: 1 RUN, 2 EDIT, 3 SHOW, 4 SYSTEM, 5 USER, then 11-12, 21-27, 31-37, 41-45, 51. On an empty line the
  Tab key types `TAB `. A jump keeps the selection and the open look. See HELP TAB. Table: src/look/cli/pages.js.

## 0.6.0 (2026-12-14)
- sACN UNIVERSES list: the selected universe shows a 32 x 16 level grid (square cells, one per address); others keep a 64 x 8 strip.
- SETTINGS > SHOW has a SHOW FILE tab (the same page as TOOLS > SHOW FILE, same Setup PIN). TOOLS > SHOW FILE stays.
- SHOW INFO (show name, show type, venue, site, note, notes) moves into the save: SAVE AS shows it under SHOW INFO
  and writes changed fields to the show before the copy is made; EDIT INFO… on the SHOW FILE overview and in the show
  chip opens it alone. The SHOW INFO tab is gone. Editing needs the Setup PIN (read only without it). SAVE AS's name
  field reads FILE NAME.
- PROFILE REPORT (read-only qlx-profile report for a fixture mode) moves from DIAGNOSTICS > PROFILE to PATCH: PROFILE
  REPORT… in NATIVE PATCH REVIEW opens it with that profile and mode picked. DIAGNOSTICS keeps OVERVIEW, sACN, TRIGGER LOG.
- sACN page (and DIAGNOSTICS > sACN): each universe in the list shows a mini level map (all 512 addresses, merged as
  the full grid shows them). Click the row for the full grid. `GET /api/sacn?mini=1` carries the same levels.
- TEST FAILOVER (SETUP > PAIR, or CLI `TEST FAILOVER [seconds]`): with a paired copy answering, hands the lead to the
  other copy with real output for a set time (default 10 s), then hands it back. Shows and logs both handover times and
  whether output levels matched. Setup PIN, confirm, refused while ON AIR. SIMULATE FAILOVER stays as it is.
- STORAGE: LOCAL FOLDER sets where SAVE AS > THIS COMPUTER > FOLDER starts on this machine (default Documents;
  machine config, `localFolder` / `QLX_LOCAL_FOLDER`). AUTOSAVE ALSO TO writes every change to one chosen location
  too (sync folder, network folder, S3, Google Drive, OneDrive, Dropbox) as `<show> (autosave)`; TOOLS > SHOW FILE
  shows the last write or the error.
- PATCH map: each fixture's footprint is one block in its type's colour. The first cell shows the channel, the others
  the parameter on that address (I, R G B W A L, K = CCT, + = 16-bit fine half), so multi-parameter LEDs read at a
  glance. A legend under the map lists each type and mode on the universe with count and footprint; list rows carry
  the same colour.
- PATCH right-click (map cells and list rows): SELECT CHANNEL, NEW FIXTURE AT the next free address, PATCH A CHANNEL
  HERE…, PROFILE REPORT…, DELETE…; a clash lists the fixtures on that address. Each is also a click or a button.
- Settings in one place: SETTINGS (was SETUP) with SHOW / SYSTEM / USER. SHOW is saved in the show file, SYSTEM is
  this machine (SETUP, OUTPUTS, FAILOVER, STORAGE, PATHS), USER is this browser (12H/24H clock in PREFERENCES).
  TOOLS > LABS holds unfinished pages. Top bar reads MODE › SCOPE › TAB; show name in the status bar.
- RUN holds ways to operate the show and opens on PLAYBACK. STAGE is one page: RUN > STAGE is a read-only LIVE
  monitor, EDIT > STAGE is hands-on (EDITING); tile text readable; PLACE on the CLI.
- Looks: ARCHIVED (no PLAYBACK button, still callable by command, deck, Companion, triggers); AS OVERLAY / AS LOOK
  switches a look's type in place, references follow.
- Right-click, the menu key or a long press opens an object's menu across the panel. Every item is also a button
  or a command.
- Storage locations for SAVE AS and OPEN SHOW: folders and sync folders, S3, Google Drive, OneDrive, Dropbox, with
  SETTINGS > SYSTEM > STORAGE (list, test, edit, connect, remove). docs/LOCATIONS.md.
- Phone: RUN only, view-only STATUS with an optional CONTROL tab. Tablet: KEYPAD in the command bar.
- SETTINGS > SHOW: ROOM EDITOR button (viewer add-on builds only).
- Google Drive: a build can carry QLX's own sign-in client (`QLX_GDRIVE_CLIENT_ID` / `_SECRET` or
  `config/oauth-clients.json`, never in git), so ADD LOCATION > GOOGLE DRIVE is one CONNECT. Own client and service
  account fields are under ADVANCED. docs/LOCATIONS.md.
- SAVE AS: the status line says where the copy went (SAVE AS · SAVED TO GOOGLE DRIVE) or why not
  (NOT SAVED · <reason>). A name already there with REPLACE not pressed reads NOT SAVED · NAME ALREADY IN <place>,
  not REFUSED. Panel status lines no longer start with "UI · ". SAVE and SAVE AS to the shows folder answer
  SAVED: <NAME> again (the message came back empty).
- Locations: an API error says the service's reason and, for common ones, what to do (FOLDER: 403 SERVICE_DISABLED:
  TURN ON THE GOOGLE DRIVE API IN THE CLOUD PROJECT) instead of 403 403.
- SETTINGS: the status line and ADD LOCATION no longer show "null" or "[object HTMLLabelElement]" in place of a part
  that is off or a list of fields (Q.put flattens and skips them, as h() does). SETTINGS > USER rows wrap instead of
  overlapping at NORMAL and LARGE size. SYSTEM > MACHINE and LABS lay their panels in columns, without gaps under the
  short ones. Right-click and long press open the menu at the pointer, not at the right end of a wide row.
- Locations: `syncFolder` (or `QLX_SYNC_FOLDER`, or SETUP > LOCATIONS > CHANGE…) names the folder QLX uses inside each
  sync folder found, default `QLX`; it stays inside the sync client's folder.
- Google Drive: a service account location (`keyFile` + `folderId` of a Shared Drive folder), no sign-in. docs/LOCATIONS.md.
- FX bus recipes with no targets (the six starters a new show gets) no longer log "touches no fixtures" at load.
  Starting one answers BUS <NAME> ON · NO TARGETS. A recipe given targets that land on no fixture still warns, as
  does any show FX.
- Pair: a peer address that reaches this copy is refused in SETUP > PAIR (SAVE and TEST: PEER IS THIS COPY). A copy
  already paired with itself, or with a copy that has the same letter, no longer waits on it in SYNC: it leads after
  the startup grace and shows the error. Before, every command was reported SENT TO LEADER and never ran, so CLEAR and
  RELEASE did nothing and the programmer came back after a restart.
- Pair: with no leader answering, a command from this copy is refused (NO LEADER · NOT RUN) instead of SENT TO LEADER.
- sACN out holds until the pair has started, so a copy that starts paired puts nothing on the wire while it syncs.
- CLEAR [PROGRAMMER | MANUAL] ALL empties the layer in every space. CLEAR in one space names what is left in others.
  The PROG chip x sends CLEAR PROGRAMMER ALL; the PROGRAMMER page's CLEAR PROG sends CLEAR PROGRAMMER in every mode and
  offers CLEAR ALL SPACES when other spaces hold programmer channels. The PROG chip says LIVE only while this copy sends.
- A level line, or a RESTORE, that touches more than 50 fixtures asks first (N CH INTO PROGRAMMER?), on the command
  line, the panel and `POST /api/command` (answer: the option's command, `confirmBig: true`). A line ending in ! answers
  yes. Once answered, the same selection takes more level lines (wheel, arrow keys) without asking until 30 s idle.
  Saved deck keys and RossTalk / OSC command lines are set up in advance and do not ask.
- A programmer saved with the state comes back PARKED at start: off stage, shown in the top bar with RESTORE and
  DISCARD. CLI: RESTORE PROGRAMMER [ALL], DISCARD PROGRAMMER [ALL]. Parked entries survive restarts until one of those.
- RESET STATE (CLI, or SETUP > SHOW > RESET STATE…): every space to home as RELEASE ALL takes it (programmer, manual,
  overlays, FX, bus, parked), BACK forgotten; GM, SAFE, BLACKOUT, ON AIR and talent kept. Setup PIN, asks first, and
  writes the old state to `<show>.state-history/` (newest 20) before it changes anything; no copy, no reset.
- Pair (milestone 5): Companion exports from a paired copy reach whichever copy leads. The tally trigger polls A and B
  once a second and sets `qlx_url` (leader that answers, else any copy that answers); key URLs are
  `$(custom:qlx_url)/api/…`; addresses in `qlx_a_url` / `qlx_b_url`. `… · THIS COPY ONLY` (`&pair=0`) writes the
  one-host export. Deck keys PAIR STATUS and HAND OVER (two presses within 3 s). `/api/companion` adds `pair_*`
  variables. `/status` PAIR panel. Two-machine test: docs/PAIR.md.
- Output banner on every page, under the top bar: LIVE / STANDBY / OUTPUT OFF from what the engine last sent,
  PRIMARY and SECONDARY (or `PRIMARY QLX (THIS) · UNPAIRED` and the other console as BACKUP), sACN priority,
  universes, RIG (who wins each universe on the wire) and the first warning. Static. `/status` OUTPUT panel;
  `out_*` variables in `/api/companion`.
- SETUP > PAIR: PRIMARY, SECONDARY, FAILOVER state and FORCE FAILOVER (confirm) on top; node, peer, key, timing,
  TEST LINK and UNPAIR under ADVANCED · PAIR SETUP (open until paired).
- SETUP > OUTPUTS > sACN PRIORITY: show priority per universe, per-target priority, OTHER CONSOLE (e.g. EOS 90),
  LIVE and STANDBY per universe with warnings at or below the other console. KILL OUTPUT / RELEASE (Setup PIN,
  confirm): stop sending or stream terminated; pair-wide, no takeover; kept over a restart. Eos-as-backup test:
  docs/PAIR.md section 7.
- RUN > PLAYBACK: TAKE / BACK / RELEASE framed as one action group, set apart from the looks; TAKE outlined.
- Pair: a peer address that is this machine (loopback, its host name or any of its addresses) on this copy's port is
  refused before any call, as well as by instance id. A pair file or --peer that points at this copy is ignored at
  start: the copy runs alone and the top bar shows PAIR IGNORED · PEER IS THIS COPY (SETUP > PAIR says why). A peer
  that answers with this copy's id later is dropped the same way.
- SETUP > PAIR > SIMULATE FAILOVER (PIN): an in-memory pair of this show and state. Checks the backup follows, output
  matches channel for channel, the backup takes the lead within the failover time with the same output, and the new
  leader runs commands. No output, no pair file, no second copy. `POST /api/pair/simulate`.
- SETUP > PAIR shows this copy's host, port and instance id, and TEST shows the peer's host, instance id and show, so
  the two ends are known before SAVE.

## 0.5.7 (2026-12-13)
- SETUP > OUTPUTS (v1 of docs/handoff/qlx-multi-adapter-output-panel.md): named network targets per machine in
  `outputs.json` (data folder, or beside the show; `--outputs=file`). Default names from the show type: TV studio =
  ETC + PCR plus an optional third network you name; corporate ETC + LOBBY; film ETC + VIDEO VILLAGE; remote ETC.
  The look engine is multi-homed: one socket per target, bound to its adapter's address, sending all universes or a
  list; a target taken off sends stream terminated. REMAP changes the adapter and keeps the name; a missing adapter
  shows DOWN and never takes another. Mode ON / BACKUP (sACN 10 below, Art-Net held) / OFF. Art-Net (ArtDmx) as a
  second network protocol. Per-row LIVE (last frame sent to that target, 512 slots per universe). Per-target RDM
  switch, OFF by default, only on Art-Net; sACN has none; no RDM engine yet (ON = ARMED). First start makes
  `outputs.json` from `sacn-out.json` and keeps that file in step. API: `GET|POST /api/outputs`,
  `GET /api/outputs/devices`, `GET /api/outputs/live?id=`. Not yet: serial (USB Pro / Open DMX) targets, the Rust
  engine's multi-homing, OUTPUT command-line verbs.
- Desktop window: 1280×720 minimum (fits smaller monitors), size/position/maximized restored between runs, first run opens maximized; `QLX_ZOOM` sets WebView zoom (desktop/README.md).
- UI density: TOOLS > SETTINGS > USER > DENSITY, COMPACT / STANDARD / CONTROL ROOM (`--ui-scale` 1 / 1.5 / 2, per browser in `qlx.ui.density`; every chrome and PLAYBACK size, look columns included, is its COMPACT size times the scale). Scales the chrome and PLAYBACK; desktop shell defaults to STANDARD, a browser to COMPACT. ABOUT shows VIEWPORT and DENSITY.
- RUN > PLAYBACK zones: looks + TAKE, then OVERLAYS / FX / FX BUS tabs over one pane (live count per tab, dot on a hidden tab with live layers), then GM / FXGM / BLACKOUT / WORK LIGHTS, then the channel preview (collapsible; collapsed by default in CONTROL ROOM). Overlay and FX tiles are a grid (2 / 3 / auto columns by board width) and grow in FULL SCREEN. Same commands as before. Design: docs/handoff/qlx-tauri-ui-design.md.
- DENSITY steps raised to COMPACT 1 / STANDARD 1.5 / CONTROL ROOM 2; look keys, TAKE row, tabs, tiles and the top chrome all scale (CONTROL ROOM: 5 look columns on a 1920 board). TAKE / BACK / RELEASE stay pinned on screen when the looks scroll. RUN > PLAYBACK keeps a 1024 px minimum width and shows a banner below 1024×600. Focus outline on PLAYBACK controls, high-contrast LIVE / PGM, Ctrl+Alt+F FULL SCREEN and Ctrl+Alt+= / - / 0 DENSITY (HELP > KEYS).
- SETUP > PAIR: primary/backup pair for the look server (NODE, PEER + pair key + TEST LINK, TIMING, APPLY), live without a restart. Leader/follower from the older controller's peer logic (`src/peer.js`): follower copies show and state, sends sACN 10 below, takes over after 1.5 s; HAND OVER, UNPAIR, top-bar LEAD/FOLLOW chip. `--node`/`--peer`/`--pair-key` for headless.
- Decks: EXPORT COMPANION writes a Companion 5.x page import file from a deck page; EXPORT COMPANION · ALL PAGES writes one
  Companion full file per deck. AUTO FILL DECK (MAIN + SPACES template) with a MAIN key on every page of the other
  spaces, AUTO FILL for the selected page only (ONE PAGE), a STOP ALL FX key on pages with FX, drag to rearrange,
  COMPANION MAP fix.
- SETUP > SHOW: OPEN for QLX shows, IMPORT for other consoles' exports, SAVE / SAVE AS on a standard save model;
  KIND is now SHOW TYPE, set on the SHOW WIZARD page. SETUP > OUTPUTS shows NOT SET · <default type> until one is set.
- Viewer: footcandle pins and heat map (MAP key H). Room builder and plan editor: viewer packs for any space, NEW SHOW
  FROM EOS.
- Import: grandMA2 and grandMA3 XML alongside Eos. OPEN replaces the live show in one step.
- Network hosting: `QLX_STORE` keeps the show in an S3 store across redeploys.

## 0.5.6 (2026-12-11)
- Windows/Mac desktop shell: `QLX.exe` now matches `qlx-engine` version at release time (0.5.5’s Setup installer shipped a 0.5.2 shell, which quit immediately with no window).
- `release.js` and CI version test keep Tauri `Cargo.toml` / `tauri.conf.json` aligned with the engine.

## 0.5.5 (2026-12-11)
- FX BUS: wash STEP COLOURS no longer jumps back to DRIFT when dismissing the step colour picker.
- Command line (Eos): `AT / n` scales intensity to *n*% of each channel’s current level; `AT n` and `AT n %` remain absolute; `AT ±n%` proportional syntax is unchanged.
- Native patch: inactive fixture profile catalog (read-only browse of shipped profiles).

## 0.5.4 (2026-12-11)
- FX BUS recipe editor: wash drift/step/hold styles, step colour pickers, motion soft keys, animated preview, starter recipes, and save/fire separation.
- Look engine: bus recipe compile (`satLow`/`satHigh`, rate key merge, wash→chase steps on save); Rust parity for hue wash saturation, random fixture order, recipe `op`, and bus merge defaults.

## Earlier notes (shipped by 0.5.6)

- VIEWER: packs bind to station / showName (`tools/kgo3d-viewer-pack.js --station=<id>` stamps the pack, default
  out `~/QLX/viewer/<id>`). PACK / PLAIN (M) toggles the show-map floor without renaming the pack folder. Plain path
  reads `fixtures.<id>.map.trim` (head ft) and `map.aim` (plan °); click + SAVE (Setup) writes them. 3D drag deferred.
- Release artifact filenames mark package type: `QLX-<ver>-<platform>-sea.zip` for portable SEA,
  `QLX-<ver>-windows-x64-tauri-setup.exe` for the Windows installer, and `QLX-<ver>-mac-*-tauri.app.zip`
  for Mac apps. Published v0.5.2 assets keep their original names.
- PROGRAMMER channel details with several channels selected read the Eos way: `CH 1 THRU 4 + 9 · 5 SELECTED`, then
  each parameter's shared value, or `INTENSITY *` / `CCT *` where the selected channels differ (channels without the
  parameter don't count). Mixed programmer / preview channels say `Mixed sources`.
- Channel search (PROGRAMMER, EDIT > PLAYBACK) also finds a channel by the groups it is in (`key` finds Desk keys),
  fixture type or profile (`astra`), tags, talent position (`chair 1`, `chair 1 key`) and patch (`2/41`). A plain
  number still means a channel number, and `1-20` a range.
- Channel tiles: the channel number is a little larger (15 px) on a small raised badge, and the level a little lighter
  (600, 20 px) in light blue-grey (`--ch-level-ink`) with its % / ° / K smaller (0.625×) at 30 % grey, a few pixels below the number.
- Channel tiles (PROGRAMMER, EDIT > PLAYBACK): a wide window adds columns instead of stretching tiles, so a tile
  stays at most 120 px wide (close to square), and a page holds more channels.
- Command bar: ENTER is the one full-size button. CLEAR LINE / CLEAR SEL is a smaller secondary button, F1 is a
  small ? (Help, F1 in its tooltip), and MORE… / LESS is a slim chevron at the end of the bar (‹ opens the
  SEL · RECENT · DOES · NEXT details, › closes them).
- STAGE: PLACE (and FROM VIEWER / CLEAR PLAN while placing) is sized like the PLAN · GROUPS · TYPES switch and
  hangs off its end with a dashed outline, a tool for the plan rather than a big separate action.
- STAGE: the page always opens on the STAGE view. NEXT (the stage after TAKE, with Manual and the programmer
  cleared) is no longer remembered, since a forgotten NEXT reads as live levels that never move.
- EDIT > PLAYBACK: reloading the panel on that page no longer leaves it stuck at CONNECTING…, and a command line
  that opens a look (LOOK 5) opens it in the editor again. The shared channel grid had dropped two page hooks.
- STAGE GROUPS / TYPES: section boxes keep their size as levels change, so the layout no longer jumps when a
  summary goes from ALL OUT to 12 LIT · AVG 100%.
- Command line: the simple bar is the default again. The SEL / RECENT / DOES / NEXT panel on wide screens is opt-in:
  MORE… on the bar (LESS to hide it), or TOOLS > SETTINGS > COMMAND DETAILS (USER per tablet, APP for every tablet).
- PROGRAMMER: Up/Down change the selected level again (the wheel step, FINE 1 / COARSE 5) after a tile click, even
  though the click puts the selection on the command line. Once you click or type in the command line, Up/Down walk
  its history; leaving the line or clicking another tile hands them back to the level.
- Channel tiles: a click anywhere on a tile selects it (Ctrl / Shift for multi-select); only the value text itself
  (level, CCT and other attributes, a few pixels around it) opens an edit, so fast tile clicks never land in a field.
- Channel tiles show at most two decimals mid-fade (CIE x/y keep four).
- `GROUP keys AT TIME 3` fades the keys out of the layer in 3 seconds (to whatever is underneath, following a TAKE
  during the fade), then they leave it. Before, the time was dropped and they snapped out. Fading fixtures are not
  recorded and don't count in PROG n.
- Command line (panel): a line that takes fixtures out of a layer (`GROUP keys AT`, `GROUP keys AT TIME 3`, the Eos
  AT ENTER) needs Enter twice. The first only arms it: DOES turns amber and says `ENTER AGAIN: TAKE 2 FIXTURES OUT OF
  PROGRAMMER`; changing the line or Escape disarms it. The terminal CLI is unchanged. Help lists the form.
- Desktop shell: links that open a new tab (Help > PRINT CHEAT SHEET) open in the system browser instead of doing
  nothing; downloads (Help CSV, Diagnostics exports) save to Downloads and show the file in Explorer / Finder.

## 0.5.2 (2026-12-10)
- Windows Setup.exe ships a native desktop shell (`QLX.exe`, Tauri/WebView2) plus `qlx-engine.exe`. Setup launches the shell; the shell starts the engine and opens the panel in-app (no browser).
- Mac release builds also produce a `QLX-*.app.zip` (Tauri/WKWebView) with `qlx-engine` inside the app bundle.
- Desktop shell lives under `desktop/`; Inno wiring in `tools/installer/windows/`.

## 0.5.1 (2026-12-10)
- Single-file look-server downloads for Windows x64, Mac arm64, Mac x64 and Linux x64 (GitHub Release zips). Phones and tablets keep using the panel in the browser (Add to Home Screen / install as a web app).
- Look CLI: command chips with realnames, Tools chip prefs, flat Help catalog (+ CSV), studio pending highlight until a command runs.
- FX stop/cut: `STOP ALL FX` fades the home space; trailing `!` cuts that space; `!!` cuts every space. Panel STOP ALL FX cuts the board’s space. Unknown tokens say `UNRECOGNIZED` (not `BAD WORD`).
- BLACKOUT / WORK LIGHTS read live state (one-click toggles); armed labels say `… OFF`. CLI history no longer stolen by empty chip lists.
- Design-system Dec-5 Look UI: design gallery, library selection, Patch/channel soft chrome, and related panel polish landed on this branch.
- GitHub Actions CI runs `npm test` on push and pull request to `main` and `dev`.
- sACN OUT per NIC (controller, Node and Rust): SETUP > CONFIG lists this PC's NICs; mode ON / BACKUP / OFF. Per machine (`sacn-out.json`). CLI `SACN …`, API `/api/sacn/out`.
- VIEWER (`/viewer`): rig in 3D on live levels from the KGO 3D studios viewer pack (or the show).
- SACN (`/sacn`): sACN monitor on the look server (sources, universes, levels, priority, rates).

## 0.4.0 (milestone 4: web UI)
- Web panel on the look server: RUN (PLAYBACK, STAGE, DECK, LOG), EDIT (PROGRAMMER, LIBRARY, GROUPS, PALETTES), SETUP (CONFIG, TRIGGERS, TSL, PATCH, KIOSKS, DECKS, SHOW).
- Command line on every page with live checking, F1 help, cheat sheet. Tablet, phone and full-screen playback layouts.
- Home colour editor, BACK fade, dimmer curves, Companion variables, OSC and RossTalk command lines.
- SHOW: OPEN SHOW and DOWNLOAD A COPY kept apart; downloads named with date and time.
- ABOUT page and release check. One version for the Node servers and the Rust server.

## 0.3.0 (milestone 3: FX)
- Wave, chase and random effects with clock-anchored phase; hits as overlays.

## 0.2.0 (milestone 2: programming and CLI)
- Programmer, typed command grammar shared by CLI, web and OSC; Setup PIN only for config, triggers, TSL, universes and patch.

## 0.1.0 (milestone 1: headless look playback)
- Non-tracking look server: per-space home, base look, overlays, programmer, safe, GM, sACN out.
