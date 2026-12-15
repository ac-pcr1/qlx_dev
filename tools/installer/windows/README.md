# QLX Windows installer (path A)

Wraps the SEA single-file look server in an Inno Setup 6 installer so end users get:

- License (TOS) page — edit `license.txt` before a public cut (legal review)
- “What you are installing” page — `info-before.txt`
- Choose install folder (default `Program Files\QLX`)
- Start Menu shortcut; optional Desktop shortcut; optional “start when I sign in”
- Launch QLX after setup
- **Add QLX to the PATH** (checked by default) so `QLX.exe --server=<addr>:8080`, `--server=local` and `--choose-server` work from any command prompt

## Install and update

Setup and update are the same installer (one AppId). Run it over an existing install and it replaces `QLX.exe`, `qlx-engine.exe` and the shortcuts in place; a running QLX is closed first.

- PATH: per-user install edits the user PATH, an all-users (admin) install edits the system PATH. The folder is added only if it is not already listed (case and trailing `\\` ignored), so repeated updates never duplicate it.
- Update into a different folder: the old folder is removed from the PATH.
- Update with the PATH box cleared: the folder is removed.
- Uninstall removes the PATH entry and the program files.
- Kept through update and uninstall: the remembered server (`server.json`), window state, and all show data. They live in `%APPDATA%\\io.wds.qlx.desktop` and the data folder, not in the install folder.
- Open a new command prompt after install; an already-open one keeps the old PATH.

## Build

```bat
node tools/sea/build.mjs
node tools/installer/windows/build.mjs
```

Output: `dist/QLX-<version>-windows-x64-tauri-setup.exe`

Needs [Inno Setup 6](https://jrsoftware.org/isinfo.php). `ISCC` is found under `%LOCALAPPDATA%\Programs\Inno Setup 6\` or set `ISCC`.

## CI

The Release workflow installs Inno on the Windows runner and attaches the Setup.exe next to the SEA zip.

## Path B

A native window (Tauri) lives under `desktop/`. This installer stays the engine + shortcuts until that shell ships.
