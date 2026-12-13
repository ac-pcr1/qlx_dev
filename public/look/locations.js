// Remote locations for SAVE AS / OPEN (src/look/locations.js): calls only, no UI. SETUP uses Q.locations.
//   list()                      -> { items: [{ id, kind, label, sync, store, where, available, reason, signin, auth }] }
//   files(loc)                  -> { items: [{ name, size, modified }] }
//   save(loc, name, replace)    -> { file, label } or { ok: false, code: 'EXISTS' }
//   open(loc, file)             -> replaces the show (Setup PIN); the current show goes to HISTORY first
//   connect(loc)                -> { auth: { signin: { mode: 'device', url, code } | { mode: 'paste', url } } } (Setup PIN)
//   finish(loc, code)           -> Dropbox: the pasted code (Setup PIN)
//   disconnect(loc)             -> forgets the sign-in (Setup PIN)
(() => {
  const Q = window.QLX;
  if (!Q) return;
  Q.locations = {
    list: () => Q.call('GET', '/api/locations'),
    files: loc => Q.call('GET', `/api/locations/files?loc=${encodeURIComponent(loc)}`),
    save: (loc, name, replace = false) => Q.call('POST', '/api/locations/save', { loc, name, replace }),
    open: (loc, file) => Q.call('POST', '/api/locations/open', { loc, file }),
    connect: loc => Q.call('POST', '/api/locations/connect', { loc }),
    finish: (loc, code) => Q.call('POST', '/api/locations/finish', { loc, code }),
    disconnect: loc => Q.call('POST', '/api/locations/disconnect', { loc }),
  };
})();
