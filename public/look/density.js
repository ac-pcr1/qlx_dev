// QLX UI density (TOOLS > SETTINGS > USER > DENSITY). One --ui-scale on <html> scales the chrome and the
// PLAYBACK boards; other pages keep their compact sizes. Kept per browser in localStorage qlx.ui.density.
// Default: STANDARD in the desktop shell, COMPACT in a browser. Loaded before app.js; node tests read it too.
(root => {
  const KEY = 'qlx.ui.density';
  const PRESETS = {
    compact: { label: 'COMPACT', scale: 1 },
    standard: { label: 'STANDARD', scale: 1.12 },
    'control-room': { label: 'CONTROL ROOM', scale: 1.3 },
  };
  const ORDER = Object.keys(PRESETS);
  const valid = id => Object.prototype.hasOwnProperty.call(PRESETS, id);
  const fallback = desktopShell => (desktopShell ? 'standard' : 'compact');
  // Stored value if valid, else the default for this shell.
  const resolve = (stored, desktopShell) => (valid(stored) ? stored : fallback(desktopShell));
  const scaleOf = id => PRESETS[valid(id) ? id : 'compact'].scale;
  // <html data-density="…" style="--ui-scale:…">
  const apply = (el, id) => {
    const d = valid(id) ? id : 'compact';
    el.dataset.density = d;
    el.style.setProperty('--ui-scale', String(PRESETS[d].scale));
    return d;
  };
  root.QLXDensity = Object.freeze({ KEY, PRESETS, ORDER, valid, fallback, resolve, scaleOf, apply });
})(typeof window !== 'undefined' ? window : globalThis);
