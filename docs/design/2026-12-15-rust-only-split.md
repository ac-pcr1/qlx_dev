# Rust-only split: readiness audit and migration plan

Status: audit only, Dec 15 2026, against main at 0fec169. No code changed. AC does the repo rename (to `qlx_dev`) and the new repo.

## Verdict

AC's three steps point the right way, but two of them rest on a wrong picture of where the gap is.

1. **Keep the frontend pure static web: yes**, with one catch. The look panel is not self-contained. It imports 20 modules from `src/look/` at runtime (`/qlx-src/...`: the command parser, show compiler, resolve, colour, gels and others). Those must move into `public/` in the new repo, or the panel breaks.
2. **Rust serves `public/`: yes, easy.** The Rust Director server already does. The Rust *look* server does not serve any static file yet.
3. **Port the remaining glue (`stations.js`, `peer.js`): these are already ported** (`rust/src/stations.rs`, `rust/src/peer.rs`). The real gap is the **look server**, which is what the panel, the Docker deploy and the desktop app run. Rust has about 10 of its ~97 API routes. That is the project, not glue.

What I would change:

- Treat it as "port the look server", not "port the glue".
- Decide up front whether the old **Director** (src/server.js, public/index.html, public/v2, 2.2k-line engine.js) comes along. It is the older generation, the look panel is the live one, and Rust already carries a Director copy. My recommendation is to **leave it in `qlx_dev`** and not carry it into the new repo. That removes about 224 Node tests and the whole parity tool with it.
- Do not ship the new repo until the Rust look server passes the existing look tests, including the browser-side ones. Until then `qlx_dev` stays the thing that runs on air.

## What actually runs today

| Surface | Runs on | Source |
|---|---|---|
| Deploy (qlx.launch.wds.io), `Dockerfile` | Node look server (`node src/look/server.js`) plus two small Rust CLIs from `native/` | `Dockerfile` (the Rust-built 18 MB image of Dec 5 is `Dockerfile.dec5`, the older Director) |
| Release zips, Windows installer | Node SEA single-file of the look server (`tools/sea`) | `release.yml` |
| Desktop app | Tauri shell that spawns that Node/SEA server, or opens a remote server | `desktop/src-tauri` |
| Rust `studio-lx` | the old Director only, plus a look-engine slice | `rust/` |

So nothing user-facing runs the Rust look code today. The Rust look slice (7.8k lines) has the engine, FX, bus, colour, resolve, profile rendering and a small HTTP surface.

## Inventory: src/ vs rust/

Sizes are Node lines. "Rust" says what exists today.

**Already in Rust (Director side, near parity):** engine.js (cue lists, layers, park), peer.js, stations.js, station.js, rig.js, sacn.js, tsl.js, triggers.js, inputs, commands.js, ws.js, http, Art-Net, USB DMX, programmer PIN (`access.rs`). `tools/parity.js` proves this.

**Already in Rust (look side):** params, colour/gamut, profile, show compile, fx, bus, resolve, engine, output frames, RossTalk/OSC parsers, programmer edit (`edit.rs`, `place` only), a 10-route HTTP server.

**Not in Rust (look side), by size and risk:**

| Area | Node file(s) | Lines | Notes |
|---|---|---|---|
| **Command parser, print, help, aliases, preview, pages, commandline** | `look/cli/*`, `look/commands.js`, `targets.js`, `library-numbers.js` | ~3.0k | Runs in the **browser and the server**. Biggest item. See "Shared code" below. |
| Look server: 87 other routes, setup lock/PIN, kiosk keys and pages, SSE/WS hub for the look feed, PWA manifest and service worker, `/help`, `/qlx-ca.crt` | `look/server.js` | 2.1k | Rust server is 824 lines, no WebSocket, no static files |
| Show editing (record, update, undo, delete, library numbers, palettes, groups), programmer | `look/program.js`, `show.js` (edit parts), `showfile.js` | ~1.1k | Rust has `place` only |
| Pair / failover for the look server | `look/pair.js`, `failover-sim.js`, `peer` routes | ~380 | Rust has the Director's PeerNode, not LookPair. New port, same protocol so A/B can mix during transition |
| Outputs host: sACN per NIC, ON/BACKUP/OFF, Art-Net, kill/release, device list, output state | `look/outputs.js`, `output.js`, `output-state.js`, `sacn-monitor.js` | ~1.1k | Rust `sacn.rs` and `artnet.rs` exist for the Director path; the look host (per-NIC modes, priority plan) is not ported |
| Triggers on the look side (RossTalk TCP, closures UDP, OSC UDP listeners, log) | `look/triggers.js`, `log-file.js`, `osc.js` | ~250 | Parsers exist in Rust, listeners do not |
| Importers: Eos ASCII/CSV, MA2/MA3 XML, zipxml, station import, Eos to QLX | `eos-ascii.js`, `look/importers.js`, `ma-xml.js`, `zipxml.js`, `import-station.js`, `tools/eos-import.js`, `eos-to-qlx.js` | ~2.5k | Zip needs inflate (a crate or hand-rolled). Pure functions, easy to test against fixtures |
| Gels, swatches, colour libraries | `look/gels.js`, `swatch.js` | ~1.4k | Mostly data tables; also imported by the browser |
| Locations (folder, S3, Google Drive OAuth), remote S3 store | `look/locations.js`, `store.js`, `paths.js` | ~1.4k | Needs HTTPS client and SigV4. Biggest dependency decision |
| HTTPS for the box (own CA, name constraints, hand-built DER) | `tls.js` | 165 | Needs a TLS crate (rustls) and cert generation (rcgen or hand DER again) |
| Companion and deck export, key map | `look/deck.js`, `companion-export.js`, `tools/companion-map.js` | ~700 | Pure text builders. `deck.js` is also browser-side |
| App settings, demos/wizard, talent, viewer pack and room tools, diagnostics export, version/update watcher, about | various | ~1.2k | Small each |
| TSL out for the look server | uses `src/tsl.js` | | Rust `tsl.rs` exists |

Rough total to port: **~12 to 13k Node lines** of look-side server code, on top of the 7.8k Rust that exists. Expect the Rust to come out a bit smaller than the Node, not larger, once the parser is shared (below).

**Tools:**

- `tools/parity.js` (Director parity): retire with the Director.
- `tools/eos-import.js`, `eos-to-qlx.js`, `compare-shows.js`, `show-from-station.js`, `build-demo.js`, `gels-build.mjs`, `pwa-icons.mjs`, `release.js`: one-off or build tools. Keep in `qlx_dev`; rewrite the importer as a Rust subcommand or library function (`qlx import ...`) since the server needs it anyway.
- `tools/sea` (Node single-file): delete. The Rust binary is the single file.
- `tools/installer/windows`: keep, point at the Rust binary.
- `tools/room`, `public/viewer`: the 3D viewer is static and carries over. The room editor is static plus a tiny API.

**Packaging:** `native/` (qlx-profile, qlx-patch, qlx-native crate) is already Rust and should become a workspace member of the new repo, so the profile and patch code is shared with the server instead of called as subprocesses. `desktop/` (Tauri) carries over; it currently spawns a Node server and must spawn the Rust binary instead (or embed it). The local A/B Windows service patch (`service-packaging/`, local only by AC's choice) targets the Director and the Node/Rust Director binary. It needs a redo against the look server after the port, so do not port it now.

## Shared code: the browser needs the parser too

This is the part AC's three steps do not cover. `public/look/check.js` and `app.js` import:

`show.js params.js profile.js commands.js library-numbers.js targets.js fx.js bus.js resolve.js swatch.js colour.js gels.js deck.js talent.js cli/parse.js cli/print.js cli/help.js cli/aliases.js cli/preview.js cli/pages.js`

from `/qlx-src/` (served from `src/look/` by an allowlist, `BROWSER_MODULES` in `look/server.js`). The panel runs the real parser to preview the command line, and the server runs the same parser on `POST /api/cmd`, `/api/parse`, `/api/print` and RossTalk/OSC lines. One implementation, in JS, used on both sides. That is why it works today.

If Node goes away, the server side of that parser has to be Rust, and the browser side stays JS, and you are back to **two implementations that must agree**. Options:

| Option | What it is | Verdict |
|---|---|---|
| A. Compile the Rust parser to WASM, ship it in `public/`, the browser calls it | one implementation, no drift | Best long-term. Needs a rewrite of `parse.js` (1k lines) in Rust first, and a wasm build step. Browser startup loads about 100 to 300 KB wasm |
| B. Keep parser JS in `public/` as the only parser; the **browser parses** and sends structured commands; Rust executes structured commands only | one implementation, no wasm | Simplest. Breaks for anything that sends raw text to the server: RossTalk/OSC lines, `/api/cmd` from Companion, the terminal CLI, tests |
| C. Port to Rust and keep the JS copy for the browser, test both against `test/cli/look-corpus.json` | two copies, shared corpus | The existing corpus makes this tolerable, but it is exactly the parity burden AC wants to leave |

**Recommendation: A**, in this order: port `parse/print/targets/commands/aliases/pages` to Rust as a library crate with the corpus as its test suite, then compile that crate to WASM for the browser. Until then, ship **B as the stopgap**: move the JS modules to `public/lib/` and let the Rust server execute structured `{op: ...}` commands (it already does: `/api/command` takes structured cmds) plus a minimal text path for RossTalk. Choose A or C before the cutover; it is AC's call.

The same applies, smaller, to the other 19 modules (fx, bus, resolve, colour, show compile run in both places so the panel can draw levels and check a line against the show). With A, only parser-adjacent ones need WASM; for the rest, the panel could ask the server for levels instead of computing them, which is a UI change to evaluate, not assume.

## Files the browser gets from Node-served locations

- `/qlx-src/*` (the 20 modules above) from `src/look/`.
- `/help` and `/help.csv` generated from `cli/help.js`.
- `/manifest.webmanifest`, `/sw.js` (version token replaced at serve time), `/qlx-ca.crt`, `/kiosk/<id>`, `/viewer/pack/*`, `/viewer/room/*` from `tools/room`.
- `public/look`, `public/v2`, `public/viewer`, `public/sacn` by prefix.

For the Rust build: serve `public/` from disk when present (dev), otherwise from the binary. **Embed the static files in the binary** (include_dir or a build-time archive) so the Rust binary is the one file to ship, as the Node SEA is now. Dev mode with `--public=<dir>` keeps live edits.

## Tests

Today: 770 Node tests (106 files), plus 159 Rust tests. Breakdown by what they touch (files can count in more than one group):

| Group | Tests | Moves how |
|---|---|---|
| Director engine and server | ~224 | Stay in `qlx_dev` with the Director. The Rust Director tests (`rust/tests/`) are the starting point if AC decides to keep it |
| Look engine and server (look-engine, look-fx, look-bus, look-store, look-pair, look-outputs, ...) | ~490 | Port the intent to Rust integration tests, not line by line. Use the same fixtures (`examples/sample-show.qlx.json`, `test/fixtures`). Each ported route gets a test before the Node route is trusted |
| Parser and browser-shared (look-cli, preview, help) | ~177 | Corpus-driven, so the corpus (`test/cli/look-corpus.json`) becomes the contract for the Rust parser |
| Frontend (load `public/*.js` into `node:vm` with page stubs; about 200 read `public/`) | ~200 | Keep as Node `node --test` files in the new repo under `web/test/`. They test browser code, need no npm packages, and run in CI with one `setup-node` step. If "no Node anywhere" is the goal, the only replacement is a headless-browser run (Playwright) and I would not do that in the first pass |

**What replaces `tools/parity.js`:** nothing, once Node is gone. During the port, run a *look* parity harness: start the Node look server (`qlx_dev`) and the Rust look server on the same show, replay the same request script, diff `GET /api/look`, `/api/state`, `/api/levels` and the saved show file. It is the same idea as `parity.js` but aimed at the look server, and it is deleted when the last route is ported. After cutover, keep **golden frames**: a recorded set of (show, command script, expected DMX frame) captured from the Node build on the day of cutover, checked into the new repo as the regression baseline.

Not verified in this audit: I did not run `npm test` or `cargo test`, and I did not build the Rust binary here. Counts are from reading the test files.

## Dependencies are a decision

The Rust crate today has seven dependencies (serde, serde_json, indexmap, sha1_smol, socket2, if-addrs, serialport) and hand-written HTTP and WebSocket. A full port needs things Node gave for free: TLS and certificate generation, an HTTPS client with SigV4 for S3 and Google Drive OAuth, zip inflate (MA/Eos zip imports), and probably a sturdier HTTP server than the hand-written one (static files, keep-alive, big bodies, many panels at once).

Options: (1) stay near zero-dependency and hand-write the pieces (matches the project's style, costs weeks on TLS/SigV4); (2) accept a small set of well-known crates: `rustls`, `rcgen`, `ureq` or `minreq`, `flate2` or `miniz_oxide`, and either `tiny_http` or `axum`+`tokio`. I recommend (2) but leaving out tokio unless you need it; threads are enough for a lighting controller with tens of clients. This is AC's choice because it changes the offline/vendoring story.

## Recommended order

0. **Freeze `qlx_dev`** (rename done by AC). Keep deploying from it. Nothing in the new repo is live until step 7.
1. **New repo skeleton.** Cargo workspace: `qlx-core` (look engine, parser, show, importers), `qlx-native` (existing), `qlx-server` (binary), `desktop/` (Tauri). `public/` copied in with `/qlx-src` modules moved to `public/lib/`. CI: `cargo test`, `cargo clippy`, plus the Node frontend tests.
2. **Static serving and WebSocket** in the Rust look server; the panel loads against a read-only Rust server. Smoke test that all pages open.
3. **Parser** (Option A or C, AC's call), driven by the corpus.
4. **Routes in value order:** show load/save/history, record/update/undo, command/cmd, setup lock and PIN, outputs host (sACN per NIC, Art-Net), triggers listeners (RossTalk, closures, OSC), Companion and deck, settings, then the rest.
5. **Pair/failover** for the look server. Use the same wire protocol, so a Rust copy can back a Node copy during the transition. This is the highest-risk piece on air; test with `failover-sim` scenarios.
6. **Importers, locations/S3 store, TLS, kiosks, viewer pack.** Independent of each other; any order. S3 store is needed before the hosted deploy can move.
7. **Cutover:** Dockerfile builds from Rust, the desktop shell spawns the Rust binary, installer and release workflow point at it, then retire `tools/sea` and the Node server. Run both servers on the studio network for at least a week as an A/B pair first.

Largest risks, in order: the parser decision (step 3), on-air failover behaviour (5), TLS/S3 dependency choices (6), and the `node:vm` frontend tests masking browser regressions once the server changes. Rust parity has been a standing rule and has been slipping already (the look server is far behind), so do not assume the 7.8k lines of existing look Rust are current: re-check each module's output against Node with the golden frames before building on it.

## What stays out of the new repo

- `stations/*/data/`, `shows/`, live show files, `*.state.json`, trigger logs (already in `.gitignore`).
- `snapshots/2026-12-05-local-data/` (real show data from AC's PC; PIN hash removed, still not source).
- `examples/sample-show.qlx.json` is a 1.3 MB KGO show. Fine as a test fixture, but consider whether it should be public if the repo ever is; `test/fixtures/sample-show.qlx.json` already exists for tests.
- Station configs: `stations/kgo/station.json` (712 KB) and `kfsn` are real facility data. Keep them in `qlx_dev` or a private `qlx-shows` repo; the new repo needs only a small fictional demo station.
- `dist/`, `rust/target/`, `desktop/src-tauri/target/` (ignored already).
- Release or installer binaries, `service-packaging/studio-lx.exe`.
- The Director: `src/server.js`, `src/engine.js`, `public/index.html`, `public/v2`, `public/app.js`, `public/legacy.html`, `public/rundown.html`, `Dockerfile.dec5`, `Dockerfile.node` (decision for AC, see verdict).
- `third_party/` only if nothing in the new tree uses it.
- Anything with credentials: none found in a quick look, but run a secret scan (gitleaks) before pushing the new repo, wherever history goes.

## History: keep or start fresh

The repo is small: 551 commits, a 6.4 MB `.git`, no large binaries in history (a quick look; not a full scan). Options:

- **Start fresh** with one commit and a README line "history lives in `ac-pcr1/qlx_dev`". Cleanest, no risk of dragging station data or old PINs along. Costs `git blame`/`git log` for the Rust and web code.
- **`git filter-repo`** to keep history of only `rust/`, `native/`, `desktop/`, `public/` (minus the Director) and docs. Worth it if you want blame on the engine and panel. Requires a rewrite pass and a secrets scan of the kept history; the show data and PIN hash will not be there if the paths are filtered out, but check `git log --all -- stations snapshots` before assuming.

**Recommendation: start fresh, link to `qlx_dev`.** The Rust code is the part that will be rewritten most, the panel JS history is mostly UX churn, and a pointer keeps the old history one click away. I would use filter-repo only if AC specifically wants blame on `public/`.

## Remotes and deploy

- GitHub is the source of truth (per AC, Dec 6). The new repo is a new GitHub repo; add the GitLab mirror on the new repo only after the first green CI. The GitLab host is blocked from the cloud container, so AC pushes it from the PC (as now).
- **The deploy rebuilds from GitLab main** (qlx.launch.wds.io). That must keep pointing at `qlx_dev` main until cutover; do not flip it to the new repo until step 7. Renaming the GitHub repo redirects, but the GitLab mirror and the deploy's source URL do not follow a GitHub rename: check that the mirror and the deploy still point at the repo you expect after the rename.
- The `origin` URL in AC's local clones (`C:\Users\HAYA009\projects\QLX`, TEdev0) will be the old name; GitHub redirects fetch/push, but update them.
- Tauri installer and the Companion buttons carry server URLs, not repo names, so they are unaffected.
- The version number and `/api/about` show the commit; the new repo should restart at 0.x with its own tags so release assets are not confused with `qlx_dev`'s v0.6.x.

## Questions that are AC's to answer

1. Carry the Director into the new repo or leave it in `qlx_dev`? (Recommend: leave.)
2. Parser: WASM from Rust (A), or two copies with a shared corpus (C)? (Recommend: A, with B as stopgap.)
3. Dependencies: small set of crates, or stay hand-written? (Recommend: small set.)
4. Fresh history or filter-repo? (Recommend: fresh.)
5. Is Node as a dev-only frontend test runner acceptable? (Recommend: yes.)
