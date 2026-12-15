// Tauri window guardrails (docs/handoff/qlx-tauri-ui-design.md §2.1). The Rust unit tests cover the helpers
// (cargo test in desktop/src-tauri); this checks the config and wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const conf = JSON.parse(fs.readFileSync('desktop/src-tauri/tauri.conf.json', 'utf8'));
const main = fs.readFileSync('desktop/src-tauri/src/main.rs', 'utf8');
const cargo = fs.readFileSync('desktop/src-tauri/Cargo.toml', 'utf8');

test('main window: resizable, 1280 x 720 minimum', () => {
  const w = conf.app.windows.find(x => x.label === 'main');
  assert.equal(w.resizable, true);
  assert.equal(w.maximizable, true);
  assert.equal(w.minWidth, 1280);
  assert.equal(w.minHeight, 720);
  assert.match(main, /const MIN_W: f64 = 1280\.0;/);
  assert.match(main, /const MIN_H: f64 = 720\.0;/);
});

test('window state is saved and restored; first run opens maximized', () => {
  assert.match(cargo, /^tauri-plugin-window-state = "2"$/m);
  assert.match(main, /StateFlags::SIZE \| StateFlags::POSITION \| StateFlags::MAXIMIZED/);
  assert.match(main, /!dir\.join\(app\.handle\(\)\.filename\(\)\)\.exists\(\)/);
  assert.match(main, /if first_run \{\s*if let Err\(e\) = win\.maximize\(\)/);
  assert.match(main, /apply_window_guardrails\(&win, first_run\);\s*if !connect_page \{\s*win\.navigate\(url\)\?;/);
});

test('optional zoom: QLX_ZOOM, 0.5 to 3.0, and the scale factor is logged', () => {
  assert.match(main, /std::env::var\("QLX_ZOOM"\)/);
  assert.match(main, /const ZOOM_RANGE: \(f64, f64\) = \(0\.5, 3\.0\);/);
  assert.match(main, /win\.set_zoom\(z\)/);
  assert.match(main, /window scale factor/);
});

test('network server: --server / QLX_SERVER / kept server.json; the CONNECT page; no engine for a remote server', () => {
  const main = fs.readFileSync('desktop/src-tauri/src/main.rs', 'utf8');
  assert.match(main, /arg_value\(&args, "--server"\)/);
  assert.match(main, /std::env::var\("QLX_SERVER"\)/);
  assert.match(main, /let attached = remote\.is_some\(\) \|\| connect_page \|\| attach_or_reject_existing\(port\)\?;/);
  assert.match(main, /generate_handler!\[server_info, connect_server, test_server\]/);
  const page = fs.readFileSync('desktop/ui/server.html', 'utf8');
  assert.match(page, /invoke\('connect_server', \{ server \}\)/);
  assert.match(page, /invoke\('server_info'\)/);
  assert.match(fs.readFileSync('tools/installer/windows/qlx.iss', 'utf8'), /Parameters: "--choose-server"/);
});
