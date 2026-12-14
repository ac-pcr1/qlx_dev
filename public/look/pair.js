// SETUP > PAIR: two QLX copies as primary and backup (src/look/pair.js). Behind the Setup PIN like the rest of
// Setup. Status (live from the state feed), then a four-step setup: NODE, PEER (address, pair key, TEST),
// TIMING, APPLY. Settings are this machine's own (<show>.pair.json), never the show file.
(() => {
  const Q = window.QLX, { h } = Q;
  const U = s => String(s ?? '').toUpperCase();
  const STEPS = [['node', 'NODE'], ['peer', 'PEER'], ['timing', 'TIMING'], ['apply', 'APPLY']];
  let rootEl = null, statEl = null, info = null, draft = null, step = 0, test = null, busy = false, sim = null;
  const shortId = v => (v ? String(v).slice(0, 8).toUpperCase() : '—');

  const roleText = r => ({ leader: 'LEADING', follower: 'FOLLOWING', syncing: 'SYNCING' }[r] || '—');
  const roleTone = r => (r === 'leader' ? 'on' : r === 'follower' ? '' : 'warn');
  const ms = v => (v == null ? '—' : `${Math.round(v)} MS`);

  async function load() {
    info = await Q.call('GET', '/api/pair?reveal=1');
    const c = info.config || {};
    draft = { node: c.node || 'A', peer: c.peer ? c.peer.replace(/^http:\/\//, '').replace(/:8080$/, '') : '', key: c.key || '',
      failoverMs: c.failoverMs, pollMs: c.pollMs, priorityOffset: c.priorityOffset };
    test = null;
  }

  // ---------- status ----------
  function status() {
    const p = Q.state?.pair || info || {};
    const me = info?.self;
    const meLine = me ? h('span', { class: 'dim m' }, `${U(me.host)} · PORT ${me.port} · ID ${shortId(me.instance)}`) : null;
    if (!p.paired) {
      return h('div', { class: 'pairstat' },
        h('div', { class: 'row', style: { gap: '8px' } }, h('span', { class: 'hd' }, 'THIS COPY'), h('b', { class: 'm' }, 'SINGLE'),
          p.ignored ? h('span', { class: 'warn m' }, p.ignored) : h('span', { class: 'dim m' }, info?.config?.enabled ? 'PAIR SAVED · NOT RUNNING' : 'NOT PAIRED'), meLine));
    }
    const peer = p.peer || {};
    const peerLine = peer.ok
      ? `${peer.node || '?'} · ${roleText(peer.role)} · ${ms(peer.rttMs)}`
      : `${peer.node || 'PEER'} · ${peer.error || 'NO ANSWER'}${peer.lastOkMsAgo != null ? ` · ${(peer.lastOkMsAgo / 1000).toFixed(1)} S` : ''}`;
    return h('div', { class: 'pairstat' },
      h('table', { class: 't' },
        h('tr', {}, h('th', {}, 'THIS COPY'), h('td', { class: 'm' }, h('b', {}, p.node), ' · ', h('span', { class: roleTone(p.role) }, roleText(p.role))),
          h('th', {}, 'PEER'), h('td', { class: 'm' + (peer.ok ? '' : ' warn') }, peerLine)),
        h('tr', {}, h('th', {}, 'ADDRESS'), h('td', { class: 'm' }, p.peerUrl || '—'), h('th', {}, 'sACN'), h('td', { class: 'm' },
          p.role === 'leader' ? 'SHOW PRIORITY' : p.role === 'follower' ? `SHOW PRIORITY −${p.priorityOffset}` : 'HELD')),
        h('tr', {}, h('th', {}, 'FAILOVER'), h('td', { class: 'm' }, `${p.failoverMs} MS · POLL ${p.pollMs} MS`), h('th', {}, 'TERM'), h('td', { class: 'm' }, `${p.term} · TAKEOVERS ${p.takeovers} · PENDING ${p.pending}`)),
        p.copyError ? h('tr', {}, h('th', {}, 'SHOW COPY'), h('td', { class: 'm warn', colspan: 3 }, U(p.copyError))) : null),
      h('div', { class: 'row', style: { gap: '8px', marginTop: '8px' } },
        h('button', { class: 'on', disabled: busy || !peer.ok, onclick: handover }, p.role === 'leader' ? `HAND OVER TO ${peer.node || 'PEER'}` : `TAKE LEAD FROM ${peer.node || 'PEER'}`),
        h('button', { class: 'danger', disabled: busy || info?.fromCli, onclick: unpair }, 'UNPAIR'),
        info?.fromCli ? h('span', { class: 'dim m' }, 'SET BY --peer') : null));
  }

  async function handover() {
    const p = Q.state?.pair || {};
    const to = p.role === 'leader' ? p.peer?.node : p.node;
    if (!await Q.confirm(`HAND OVER: ${to} LEADS. CONTINUE?`, 'HAND OVER', true)) return;
    busy = true; draw();
    const r = await Q.call('POST', '/api/pair/handover', {});
    busy = false; Q.toast(r.message || (r.ok ? 'HANDED OVER' : 'REFUSED'), !r.ok); draw();
  }

  async function unpair() {
    const p = Q.state?.pair || {};
    const warn = p.role === 'follower' ? 'UNPAIR: THIS COPY SENDS AT FULL SHOW PRIORITY. CONTINUE?' : 'UNPAIR THIS COPY?';
    if (!await Q.confirm(warn, 'UNPAIR', true)) return;
    const r = await Q.call('POST', '/api/pair', { set: { enabled: false } });
    Q.toast(r.message || (r.ok ? 'UNPAIRED' : 'REFUSED'), !r.ok);
    if (r.ok) { await load(); draw(); }
  }

  // ---------- setup steps ----------
  const field = (label, input, note) => h('div', { class: 'row', style: { gap: '8px', alignItems: 'center', margin: '6px 0' } },
    h('span', { class: 'hd', style: { minWidth: '14ch' } }, label), input, note ? h('span', { class: 'dim m' }, note) : null);
  const numIn = (k, lim) => {
    const i = h('input', { class: 'm', type: 'number', min: lim?.[0], max: lim?.[1], value: draft[k] ?? '', style: { width: '9ch' } });
    i.oninput = () => { draft[k] = i.value === '' ? null : Number(i.value); };
    Q.dragNum?.(i, { min: lim?.[0], max: lim?.[1], step: k === 'priorityOffset' ? 1 : 50 });
    return i;
  };

  function stepNode() {
    return [
      h('div', { class: 'seg' }, [['A', 'A · PRIMARY'], ['B', 'B · BACKUP']].map(([v, l]) =>
        h('button', { class: draft.node === v ? 'sel' : '', onclick: () => { draft.node = v; draw(); } }, l))),
      h('p', { class: 'dim m' }, 'A LEADS WHEN BOTH START. OTHER COPY: THE OTHER LETTER.'),
    ];
  }

  function stepPeer() {
    const peer = h('input', { class: 'm', value: draft.peer, placeholder: 'HOST[:PORT]', style: { width: '28ch' } });
    peer.oninput = () => { draft.peer = peer.value.trim(); test = null; };
    const key = h('input', { class: 'm', value: draft.key, placeholder: 'PAIR KEY', autocomplete: 'off', spellcheck: false, style: { width: '30ch' } });
    key.oninput = () => { draft.key = key.value.trim(); test = null; };
    const newKey = async () => {
      if (draft.key && !await Q.confirm('REPLACE PAIR KEY? THE OTHER COPY NEEDS THE NEW ONE.', 'NEW KEY', true)) return;
      const r = await Q.call('POST', '/api/pair/newkey', {});
      if (r.ok) { draft.key = r.key; test = null; draw(); }
    };
    const copy = async () => { try { await navigator.clipboard.writeText(draft.key); Q.toast('KEY COPIED'); } catch { key.select(); Q.toast('SELECT AND COPY', true); } };
    const run = async () => {
      busy = true; test = { pending: true }; draw();
      test = await Q.call('POST', '/api/pair/test', { peer: draft.peer, key: draft.key, node: draft.node });
      busy = false; draw();
    };
    const res = !test ? null : test.pending ? h('span', { class: 'dim m' }, 'TESTING…')
      : h('div', { class: 'm', style: { marginTop: '6px' } },
        h('div', { class: test.ok ? 'on' : 'warn' }, test.ok ? `OK · ${test.node} · ${roleText(test.role)} · ${ms(test.rttMs)} · v${test.version}` : U(test.message || 'FAILED')),
        (test.notes || []).map(n => h('div', { class: 'warn' }, n)),
        test.ok ? h('div', { class: 'dim' }, `PEER ${test.node} · ${U(test.host || '?')} · ID ${shortId(test.instance)} · SHOW ${U(test.show || '—')}`) : null,
        test.ok && test.peer ? h('div', { class: 'dim' }, `${test.node} POINTS AT ${test.peer}`) : null);
    return [
      field('PEER ADDRESS', peer, `PORT ${8080} IF BLANK`),
      field('PAIR KEY', key, null),
      h('div', { class: 'row', style: { gap: '8px' } },
        h('button', { onclick: newKey }, 'NEW KEY'),
        h('button', { disabled: !draft.key, onclick: copy }, 'COPY KEY'),
        h('button', { class: 'on', disabled: busy || !draft.peer || !draft.key, onclick: run }, 'TEST LINK')),
      res,
      h('p', { class: 'dim m' }, 'SAME KEY ON BOTH COPIES. TEST PASSES ONCE THE OTHER COPY IS SAVED.'),
    ];
  }

  function stepTiming() {
    const L = info?.limits || {};
    return [
      field('FAILOVER', numIn('failoverMs', L.failoverMs), `MS · ${L.failoverMs?.join('–') || ''} · DEFAULT ${info?.defaults?.failoverMs}`),
      field('POLL', numIn('pollMs', L.pollMs), `MS · UNDER ⅓ FAILOVER · DEFAULT ${info?.defaults?.pollMs}`),
      field('BACKUP sACN', numIn('priorityOffset', L.priorityOffset), `PRIORITY BELOW SHOW · DEFAULT ${info?.defaults?.priorityOffset}`),
    ];
  }

  function stepApply() {
    const other = draft.node === 'A' ? 'B' : 'A';
    const rows = [['THIS COPY', draft.node], ['PEER', `${other} · ${draft.peer || '—'}`], ['PAIR KEY', draft.key ? `…${draft.key.slice(-4)}` : '—'],
      ['FAILOVER', `${draft.failoverMs} MS`], ['POLL', `${draft.pollMs} MS`], ['BACKUP sACN', `−${draft.priorityOffset}`],
      ['TEST', test?.ok ? 'OK' : test ? U(test.message || 'FAILED') : 'NOT RUN'],
      ['PEER HOST', test?.ok ? U(test.host || '?') : '— · RUN TEST'], ['PEER ID', test?.ok ? shortId(test.instance) : '—'],
      ['PEER SHOW', test?.ok ? U(test.show || '—') : '—'],
      ['THIS HOST', U(info?.self?.host || '?')], ['THIS ID', shortId(info?.self?.instance)]];
    const save = async () => {
      if (!test?.ok && !await Q.confirm('LINK NOT TESTED OK. SAVE ANYWAY?', 'SAVE', true)) return;
      busy = true; draw();
      const r = await Q.call('POST', '/api/pair', { set: { enabled: true, node: draft.node, peer: draft.peer, key: draft.key,
        failoverMs: draft.failoverMs, pollMs: draft.pollMs, priorityOffset: draft.priorityOffset } });
      busy = false;
      Q.toast(r.message || (r.ok ? 'SAVED' : 'REFUSED'), !r.ok);
      if (r.ok) { await load(); step = 0; }
      draw();
    };
    return [
      h('table', { class: 't' }, rows.map(([k, v]) => h('tr', {}, h('th', {}, k), h('td', { class: 'm' }, v)))),
      h('p', { class: 'dim m' }, 'A FOLLOWER TAKES THE LEADER’S SHOW. ITS OWN SHOW GOES TO HISTORY.'),
      h('button', { class: 'on', disabled: busy || info?.fromCli || !draft.peer || !draft.key, onclick: save }, 'SAVE · START PAIR'),
    ];
  }

  // SIMULATE FAILOVER: an in-memory pair of this show and state; the leader stops and the backup takes over.
  // No output, no pair file, no second copy.
  function simBlock() {
    const run = async () => {
      busy = true; sim = { pending: true }; draw();
      sim = await Q.call('POST', '/api/pair/simulate', {});
      busy = false; Q.toast(sim.message || (sim.ok ? 'FAILOVER OK' : 'FAILED'), !sim.ok); draw();
    };
    const res = !sim ? null : sim.pending ? h('span', { class: 'dim m' }, 'RUNNING…')
      : sim.steps ? h('table', { class: 't', style: { marginTop: '6px' } }, sim.steps.map(x =>
        h('tr', {}, h('th', {}, x.label), h('td', { class: 'm ' + (x.ok ? 'on' : 'warn') }, `${x.ok ? 'PASS' : 'FAIL'} · ${x.detail}`))))
      : h('div', { class: 'warn m' }, U(sim.message || 'FAILED'));
    return h('div', {},
      h('div', { class: 'row', style: { gap: '8px', alignItems: 'center' } },
        h('button', { class: 'on', disabled: busy, onclick: run }, 'SIMULATE FAILOVER'),
        h('span', { class: 'dim m' }, 'IN-MEMORY PAIR OF THIS SHOW AND STATE. NO OUTPUT, NO PAIR FILE.')),
      res);
  }

  function draw() {
    if (!rootEl || !draft) return;
    statEl = h('div', {}, status());
    const body = [stepNode, stepPeer, stepTiming, stepApply][step]();
    rootEl.replaceChildren(h('div', { class: 'pad' },
      h('div', { class: 'hd', style: { marginBottom: '6px' } }, 'PAIR STATUS'),
      statEl,
      h('div', { class: 'hd', style: { margin: '16px 0 6px' } }, 'FAILOVER TEST'),
      simBlock(),
      h('div', { class: 'hd', style: { margin: '16px 0 6px' } }, 'PAIR SETUP'),
      info?.fromCli ? h('p', { class: 'warn m' }, 'SET BY --node / --peer ON THE COMMAND LINE: READ ONLY') : null,
      h('ol', { class: 'rd-steps', style: { gridTemplateColumns: `repeat(${STEPS.length},minmax(0,1fr))` } }, STEPS.map(([, l], i) =>
        h('li', {}, h('button', { type: 'button', 'aria-current': i === step ? 'step' : null, onclick: () => { step = i; draw(); } }, h('b', {}, String(i + 1)), h('span', {}, l))))),
      h('div', { class: 'pairstep' }, body),
      h('div', { class: 'row', style: { gap: '8px', marginTop: '12px' } },
        h('button', { disabled: step === 0, onclick: () => { step--; draw(); } }, 'BACK'),
        step < STEPS.length - 1 ? h('button', { class: 'on', onclick: () => { step++; draw(); } }, 'NEXT') : null)));
  }

  Q.addPage('pair', {
    async mount(root) { rootEl = root; root.replaceChildren(h('div', { class: 'pad dim m' }, 'LOADING')); await load(); draw(); },
    leave() { rootEl = null; },
    // State ticks redraw the status block only, never the form being typed into.
    render() { if (statEl && rootEl?.contains(statEl)) statEl.replaceChildren(status()); },
  });
})();
