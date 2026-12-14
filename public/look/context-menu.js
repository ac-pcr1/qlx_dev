// Context menus (AC, Dec 13): right-click, the keyboard's menu key (or Shift+F10), or a long press on touch opens
// an object's menu. A shortcut only: every item must also be on a visible button or the command line, because
// operators also work over a KVM, where right-click and hover are not dependable.
// Off: <body data-context-menu="off"> or Q.contextMenuOff = true. The kiosk page (kiosk.html) does not load this
// file and keeps the browser menu disabled on its own.
//
// Use: h('button', { onclick, ...Q.contextMenu(() => [{ label, run, danger?, title? }, ...]) }, ...).
// The list is built when the menu opens; an empty list (or null) opens nothing and leaves the browser menu alone.
(() => {
  const Q = window.QLX;
  const LONG_PRESS_MS = 550, SLOP = 10;
  let swallowClick = false;
  const off = () => !!Q.contextMenuOff || document.body?.dataset.contextMenu === 'off';
  // The click that ends a long press is not a tap. Any new press clears the flag, so a menu pick still lands.
  document.addEventListener('pointerdown', () => { swallowClick = false; }, true);
  document.addEventListener('click', e => {
    if (!swallowClick) return;
    swallowClick = false;
    e.stopPropagation(); e.preventDefault();
  }, true);
  const openMenu = (el, items) => {
    const list = (typeof items === 'function' ? items() : items)?.filter(Boolean) || [];
    if (!list.length) return false;
    Q.menu(el, list);
    const menu = [...document.querySelectorAll('.rowmenu')].pop();
    // Up/Down/Home/End move through the items; Escape (in Q.menu) closes.
    menu?.addEventListener('keydown', e => {
      const btns = [...menu.querySelectorAll('button')], i = btns.indexOf(document.activeElement);
      const to = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: btns.length - 1 }[e.key];
      if (to === undefined) return;
      e.preventDefault();
      btns[(to + btns.length) % btns.length]?.focus();
    });
    return true;
  };
  Q.contextMenu = items => {
    let timer = null, x = 0, y = 0;
    const stop = () => { clearTimeout(timer); timer = null; };
    return {
      oncontextmenu: e => {
        if (off()) return;
        if (swallowClick) { e.preventDefault(); return; } // the long press already opened it
        if (openMenu(e.currentTarget, items)) { e.preventDefault(); e.stopPropagation(); }
      },
      onpointerdown: e => {
        stop();
        if (off() || e.pointerType === 'mouse' || !e.isPrimary) return;
        x = e.clientX; y = e.clientY;
        const el = e.currentTarget;
        timer = setTimeout(() => { timer = null; if (openMenu(el, items)) swallowClick = true; }, LONG_PRESS_MS);
      },
      onpointermove: e => { if (timer && Math.hypot(e.clientX - x, e.clientY - y) > SLOP) stop(); },
      onpointerup: stop, onpointercancel: stop, onpointerleave: stop,
    };
  };
  Q.contextMenu.open = openMenu;
  Q.contextMenu.LONG_PRESS_MS = LONG_PRESS_MS;
})();
