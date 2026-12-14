# Settings map (AC, Dec 13)

One settings place: SETUP (the mode button reads SETTINGS), in three scopes. TOOLS holds actions only.

- **SHOW**: saved in the show file. Behind the Setup PIN.
- **SYSTEM**: this machine's files beside the show, never in the show file. Behind the Setup PIN.
- **USER**: this browser (localStorage). No PIN.
- **TOOLS**: ABOUT, HELP, SETTINGS (opens SETUP > USER), SHOW FILE, SAVE, VIEWER, LABS, LOCK.
- **TOOLS > LABS**: test tweaks that may change or go, and the redundancy simulator.

The Setup PIN guards the same things as before: every SHOW and SYSTEM page (config, triggers, TSL, universes and
patch among them), TABLET DEFAULTS and SHOW FILE. USER > PREFERENCES needs no PIN, as TOOLS > SETTINGS > USER
needed none.

## Where each setting was, where it is kept, where it is now

| Setting | Was | Kept in | Now |
|---|---|---|---|
| Show name, show type, location, notes | SETUP > SHOW (overview, SHOW WIZARD) | show file (`name`, `showKind`, `location`, `_about`) | SHOW INFO with the save: SAVE AS, EDIT INFO… on SETTINGS > SHOW > SHOW FILE and in the show chip (the wizard still sets them) |
| Spaces: name, universes and priority, sACN priority, sync, fades, back fade, MANUAL ON TAKE | SETUP > CONFIG | show file `spaces` | SETUP > SHOW > CONFIG |
| sACN output: frame rate, source name, default priority, strobe lock | SETUP > CONFIG | show file `output` | SETUP > SHOW > CONFIG |
| Work lights (SAFE) | SETUP > CONFIG | show file `spaces.<id>.safe` | SETUP > SHOW > CONFIG |
| Triggers (GPI, RossTalk, closures) | SETUP > TRIGGERS | show file `triggers` | SETUP > SHOW > TRIGGERS |
| TSL tally per space | SETUP > TSL | show file `spaces.<id>.tsl` | SETUP > SHOW > TSL |
| Patch, fixtures, universes, dimmer curves | SETUP > PATCH | show file `fixtures`, `profiles` | SETUP > SHOW > PATCH |
| Kiosks | SETUP > KIOSKS | show file `kiosks`; keys in `<show>.access.json` | SETUP > SHOW > KIOSKS |
| Stream Decks | SETUP > DECKS | show file `decks` | SETUP > SHOW > DECKS |
| Output targets, adapters, protocol, RDM | SETUP > OUTPUTS | `outputs.json` (data folder or beside the show) | SETUP > SYSTEM > OUTPUTS |
| Primary / backup pair | SETUP > PAIR | `<show>.pair.json` | SETUP > SYSTEM > PAIR |
| Show file locations (folders, S3, Drive, OneDrive, Dropbox) | SETUP > LOCATIONS | `locations.json`, `QLX_LOCATIONS` | SETUP > SYSTEM > LOCATIONS |
| Where QLX writes its files (show, state, log, history, shows folder, sidecars, machine files) | fixed beside the show, or start options | `<show>.paths.json` for the four that can move | SETUP > SYSTEM > PATHS: full path of every file, COPY PATH, OPEN FOLDER (same machine only), MOVE / DEFAULT (Setup PIN) |
| Setup PIN | set by the first unlock | `<show>.access.json` (hashed) | SETUP > SYSTEM > MACHINE: status and LOCK (no CHANGE PIN yet) |
| Listen address, ports | start options (`--host`, `--port`, `--https-port`) | command line / environment | SETUP > SYSTEM > MACHINE, read only (also ABOUT) |
| HTTPS certificate | start options, `~/QLX/tls` | `--tls-dir` or `--cert`/`--key` | SETUP > SYSTEM > MACHINE, read only, CA download (also ABOUT) |
| Tablet defaults: COMMAND CHIPS, COMMAND DETAILS, LEVEL WHEEL STEP, PANEL OPACITY | TOOLS > SETTINGS > APP | `<show>.settings.json` | SETUP > SYSTEM > MACHINE > TABLET DEFAULTS |
| CHIP PREFIX FADE default | TOOLS > SETTINGS > APP | `<show>.settings.json` | TOOLS > LABS > LABS DEFAULTS |
| COMMAND CHIPS | TOOLS > SETTINGS > USER | `qlx.cmdchips` | SETUP > USER > PREFERENCES |
| COMMAND DETAILS | TOOLS > SETTINGS > USER (and ‹ on the bar) | `qlx.cmdpanel` | SETUP > USER > PREFERENCES (‹ unchanged) |
| LEVEL WHEEL STEP | TOOLS > SETTINGS > USER | `qlx.prog.fine` | SETUP > USER > PREFERENCES |
| POPUP OPACITY | TOOLS > SETTINGS > USER | `qlx.popup.opacity` | SETUP > USER > PREFERENCES as PANEL OPACITY (same key) |
| CHIP PREFIX FADE | TOOLS > SETTINGS > USER | `qlx.cmdchips.prefix` | TOOLS > LABS (drop candidate) |
| DENSITY | TOOLS > SETTINGS > USER (Ctrl+Alt+= / - / 0) | `qlx.ui.density` | SETUP > USER > PREFERENCES as SIZE (same key, same keys) |
| OPERATOR NAME | TOOLS > SETTINGS > USER | `qlx.operator` | SETUP > USER > PREFERENCES |

Actions that left SETUP:

| Action | Was | Now |
|---|---|---|
| OPEN SHOW, IMPORT, EXPORT, SAVE, SAVE AS, SHOW WIZARD, HISTORY | SETUP > SHOW | TOOLS > SHOW FILE (Setup PIN, as before) |
| Redundancy simulator | TOOLS > REDUNDANCY | TOOLS > LABS > SIMULATORS (drop candidate) |

Not settings, left where they are: remembered views and picks such as `qlx.space`, `qlx.deck`, `qlx.full`,
`qlx.lib.tab`, `qlx.stage.layout`, `qlx.play.filter`, `qlx.prog.view`, command history.

## Old links and keys

- `/setup` still opens SETUP. Page ids are unchanged (`config`, `patch`, `outputs`, `pair`, `locations`,
  `settings`, …), so `Q.go(id)` from anywhere still works and switches to SETUP first when needed (the PAIR chip,
  TOOLS > SETTINGS).
- Page id `show` is SHOW FILE: a SETTINGS > SHOW tab and TOOLS > SHOW FILE. The SHOW INFO tab (`showinfo`) is gone
  (AC, Dec 14); a tab that last had it open lands on SHOW > SHOW FILE.
- Every localStorage key is unchanged, so each browser keeps its preferences.
- Shortcuts unchanged: Ctrl+S, Ctrl+Shift+S, Ctrl+Alt+F, Ctrl+Alt+= / - / 0, Ctrl+Z / Ctrl+Y, F1.

## Drop candidates (for AC to confirm; nothing deleted)

- CHIP PREFIX FADE (per-element transparency of the command words in the chip list).
- Redundancy simulator (TOOLS > LABS): a drill with no peer and no DMX; SETUP > SYSTEM > PAIR is the real failover.
