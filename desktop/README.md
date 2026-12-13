# QLX desktop shell

Native window around the local look server so end users get an **application**, not “Chrome on localhost.”

Uses **Tauri 2** (WKWebView on Mac, WebView2 on Windows) — lighter than Electron, native webviews.

## What it does

1. Starts the SEA look-server binary (`qlx-engine` next to the app, or `QLX_ENGINE`)
2. Waits until `http://127.0.0.1:8080/api/look` answers
3. Shows the panel **inside this window**
4. On quit, stops the engine it started

If an engine is already running on the port, the shell attaches without spawning another.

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
