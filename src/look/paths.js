// SETTINGS > SYSTEM > PATHS: every file QLX writes, where it is, and the few that can move (AC, Dec 13).
// Moves are kept in <show>.paths.json (beside the show file, so it is always found). Start options win over it.
// OPEN FOLDER runs the desktop's file browser on the QLX machine, so only for a browser on that same machine.
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

// The rows that can move, and how a new path is checked. kind: file (with the extension it must have) or folder.
export const MOVABLE = {
  state: { kind: 'file', ext: '.json', label: 'STATE' },
  log: { kind: 'file', ext: '.jsonl', label: 'TRIGGER LOG' },
  history: { kind: 'folder', label: 'SHOW HISTORY' },
  shows: { kind: 'folder', label: 'SHOWS FOLDER' },
};

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

// The browser is on the QLX machine itself: a loopback connection, not forwarded by a proxy, not inside a container.
export function sameMachine(req, { env = process.env, docker = fs.existsSync('/.dockerenv') } = {}) {
  const ip = req?.socket?.remoteAddress || '';
  if (!LOOPBACK.has(ip)) return false;
  const hd = req?.headers || {};
  if (hd['x-forwarded-for'] || hd.forwarded || hd['x-real-ip']) return false;
  if (docker || env.QLX_IN_CONTAINER) return false;
  return true;
}

// There is a desktop to open a folder on (Windows, macOS, or Linux with a display).
export function hasDesktop({ platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32' || platform === 'darwin') return true;
  return !!(env.DISPLAY || env.WAYLAND_DISPLAY);
}

export function openFolder(dir, { platform = process.platform, run = execFile } = {}) {
  const [cmd, args] = platform === 'win32' ? ['explorer.exe', [dir]] : platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
  const child = run(cmd, args, { windowsHide: true }, () => {});
  child?.unref?.();
}

// A new path for one row: resolved against the show's folder, checked, its folder made and written to once.
// Returns { ok, path } or { ok: false, message }.
export function checkNewPath(id, raw, { base, others = [], forbid = [] } = {}) {
  const spec = MOVABLE[id];
  if (!spec) return { ok: false, message: 'THIS PATH CAN\'T MOVE' };
  const s = String(raw ?? '').trim();
  if (!s) return { ok: false, message: 'PATH REQUIRED' };
  if (s.length > 1024 || /[\0]/.test(s)) return { ok: false, message: 'BAD PATH' };
  const p = path.resolve(base, s);
  if (spec.kind === 'file' && !p.toLowerCase().endsWith(spec.ext)) return { ok: false, message: `MUST END ${spec.ext.toUpperCase()}` };
  const norm = x => path.resolve(x).toLowerCase();
  if (others.some(o => o && norm(o) === norm(p))) return { ok: false, message: 'ANOTHER QLX FILE USES THAT PATH' };
  if (forbid.some(f => f && (norm(p) === norm(f) || norm(p).startsWith(norm(f) + path.sep.toLowerCase())))) return { ok: false, message: 'NOT INSIDE THE QLX PROGRAM FOLDER' };
  const dir = spec.kind === 'folder' ? p : path.dirname(p);
  try {
    if (spec.kind === 'file' && fs.existsSync(p) && fs.statSync(p).isDirectory()) return { ok: false, message: 'THAT IS A FOLDER' };
    if (spec.kind === 'folder' && fs.existsSync(p) && !fs.statSync(p).isDirectory()) return { ok: false, message: 'THAT IS A FILE' };
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.qlx-write-test-${process.pid}`);
    fs.writeFileSync(probe, 'ok'); fs.unlinkSync(probe);
  } catch (e) { return { ok: false, message: `CAN'T WRITE THERE: ${e.code || e.message}` }; }
  return { ok: true, path: p };
}

export function readPaths(file) {
  try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); return j && typeof j === 'object' && !Array.isArray(j) ? j : {}; } catch { return {}; }
}
