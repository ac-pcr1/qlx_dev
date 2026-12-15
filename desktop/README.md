# QLX desktop shell

Native window around the local look server so end users get an **application**, not “Chrome on localhost.”

Uses **Tauri 2** (WKWebView on Mac, WebView2 on Windows) — lighter than Electron, native webviews.

## What it does

1. Starts the SEA look-server binary (`qlx-engine` next to the app, or `QLX_ENGINE`), unless a network server is
   set (see Network server below)
2. Waits until `http://127.0.0.1:8080/api/look` answers
3. Shows the panel **inside this window**
4. On quit, stops the engine it started

If an engine is already running on the port, the shell attaches without spawning another.

## Network server

The app can open a QLX on the network (the failover pair) instead of starting one on this PC. No engine runs here
then; the window is just the panel of that server.

| How | What it does |
|---|---|
| `QLX.exe --server=10.0.0.140:8080` | Opens that server, and keeps it for every later start |
| `QLX.exe --server=local` | Back to this PC's own engine (kept) |
| `QLX.exe --choose-server` (Start menu: **QLX - Choose server**) | The CONNECT page: type an address, CONNECT or THIS PC |
| `QLX_SERVER=http://10.0.0.140:8080` | That server for this run only, nothing kept |

From inside the app: SETUP > SYSTEM > SETUP > **SERVER** shows the server in use, and takes an address with CONNECT (keeps it and restarts the app), TEST (checks the server answers and shows its version, keeps nothing) or THIS PC. It works from the network server's own panel too; only the app's `server_info`, `connect_server` and `test_server` commands are open to it (`capabilities/network-server.json`).

The choice is kept in `server.json` in the app config folder (Windows: `%APPDATA%\io.wds.qlx.desktop`). If the kept
server doesn't answer within 3 s at start, the CONNECT page opens with the error, so CONNECT (again, or to another address) or THIS PC is one click.
Use the server's `http://` address (port 8080): its HTTPS port has a certificate the webview doesn't trust until the
QLX CA is installed on this PC (docs/INSTALL.md). A paired server: point at the address that leads, or at either
copy (a follower passes commands to the leader).

## Window

- Minimum 1280 × 720 (logical px), lowered to the monitor's work area on a smaller screen.
- Size, position and maximized state are saved on close and restored at start (`tauri-plugin-window-state`).
  First run (no saved state) opens maximized. To start fresh, delete `.window-state.json` in the app config folder
  (Windows: `%APPDATA%\io.wds.qlx.desktop`).
- Text size: TOOLS > SETTINGS > USER > DENSITY (COMPACT 1×, STANDARD 1.5×, CONTROL ROOM 2×), or Ctrl+Alt+= and Ctrl+Alt+- . The shell defaults to STANDARD.
- `QLX_ZOOM` (0.5 to 3.0) sets the WebView zoom when Windows display scaling leaves the panel too small:

```bat
set QLX_ZOOM=1.25
QLX.exe
```

PowerShell:

```powershell
$env:QLX_ZOOM = "1.25"
.\QLX.exe
```

ABOUT > HTTPS AND APP shows the viewport and pixel ratio the panel sees.

## Dev

```sh
# from repo root — need a SEA binary for the shell to spawn
node tools/sea/build.mjs
copy dist\qlx-*-windows-x64.exe desktop\src-tauri\target\debug\qlx-engine.exe   # after first build, or set QLX_ENGINE

cd desktop
npm install
npm run tauri dev
```

Or point at an existing binary:

```bat
set QLX_ENGINE=C:\path\to\qlx-0.5.2-windows-x64.exe
npm run tauri dev
```

## Build

```sh
cd desktop
npm run tauri build
```

Artifacts under `desktop/src-tauri/target/release/bundle/` (NSIS/MSI on Windows, `.app` / DMG on Mac).

## Windows Setup.exe (Inno)

`tools/installer/windows/` can install:

- `QLX.exe` — this shell  
- `qlx-engine.exe` — SEA look server  

Shortcuts launch `QLX.exe` (shell starts the engine and opens the window).
