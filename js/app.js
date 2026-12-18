/* Sun-Star Electric — Part Number Portal (single-page app). */
(function () {
  'use strict';
  const api = window.PortalApi.create();
  const can = window.PortalApi.can;
  const R = window.Rules;
  const cfg = window.PORTAL_CONFIG || {};

  // ---------------------------------------------------------------- state
  const st = {
    me: null, codes: null, codesRow: null, parts: [], byId: new Map(), noteCount: new Map(),
    openReq: 0, loaded: false, validCache: new Map(),
    search: { q: '', status: 'All', conv: 'Any', shown: 100 },
    builder: { conv: 'A', A: { variants: ['', '', ''] }, B: { variants: ['', ''], family: 'HW' }, C: { phase: '3', hz: '60' }, ACC: { type: 'VFD', material: 'NONE' }, old_pn: '', desc: '', descTouched: false, why: '' },
    worklist: 'pending', codesTab: 'part_ids', reqTab: 'submitted', adminTab: 'users',
  };

  // ---------------------------------------------------------------- DOM helpers
  function h(tag, attrs, ...kids) {
    const el = document.createElement(tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked' || k === 'disabled' || k === 'selected') el[k] = !!v;
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const kid of kids.flat(Infinity)) {
      if (kid == null || kid === false) continue;
      el.appendChild(kid instanceof Node ? kid : document.createTextNode(String(kid)));
    }
    return el;
  }
  const $ = (sel, root) => (root || document).querySelector(sel);
  const ap = (el, ...kids) => el.append(...kids.flat(Infinity).filter((k) => k != null && k !== false));
  function toast(msg, isErr) {
    const t = h('div', { class: 'toast' + (isErr ? ' err' : '') }, msg);
    document.body.appendChild(t);
    setTimeout(() => t.remove(), isErr ? 7000 : 3500);
  }
  async function guard(fn, okMsg) {
    try { const r = await fn(); if (okMsg) toast(okMsg); return r; } catch (e) { toast(e.message || String(e), true); throw e; }
  }
  const status = (s) => h('span', { class: 'st ' + (s || '') }, s || '');
  const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString([], { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
  const role = () => (st.me ? st.me.role : 'pending');
  const atLeast = (r) => can(role(), r);
  function copyBtn(text) {
    return h('button', { class: 'btn small no-print', title: 'Copy', onclick: (e) => { e.stopPropagation(); navigator.clipboard.writeText(text).then(() => toast('Copied ' + text)); } }, 'Copy');
  }
  function highlight(text, terms) {
    text = text || '';
    if (!terms.length) return [text];
    const low = text.toLowerCase(); const marks = [];
    terms.forEach((t) => { let i = 0; while (t && (i = low.indexOf(t, i)) !== -1) { marks.push([i, i + t.length]); i += t.length; } });
    if (!marks.length) return [text];
    marks.sort((a, b) => a[0] - b[0]);
    const out = []; let pos = 0;
    for (const [a, b] of marks) { if (a < pos) continue; out.push(text.slice(pos, a), h('mark', null, text.slice(a, b))); pos = b; }
    out.push(text.slice(pos));
    return out;
  }

  // ---------------------------------------------------------------- CSV
  function toCSV(rows, cols) {
    const q = (v) => { v = v == null ? '' : String(v); return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; };
    return [cols.map((c) => q(c.label || c)).join(',')].concat(rows.map((r) => cols.map((c) => q(typeof c === 'string' ? r[c] : c.get(r))).join(','))).join('\r\n');
  }
  function download(name, text, type) {
    const blob = new Blob(['\ufeff' + text], { type: type || 'text/csv;charset=utf-8' });
    const a = h('a', { href: URL.createObjectURL(blob), download: name });
    document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }
  function parseCSV(text) {
    text = text.replace(/^\ufeff/, '');
    const rows = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"') q = true;
      else if (c === ',') { row.push(f); f = ''; }
      else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f !== '' || row.length) { row.push(f); rows.push(row); }
    return rows.filter((r) => r.some((x) => x.trim() !== ''));
  }
  const today = () => new Date().toISOString().slice(0, 10);

  // ---------------------------------------------------------------- data
  function indexParts(list) {
    st.parts = list;
    st.byId = new Map(list.map((p) => [p.id, p]));
    st.validCache.clear();
    for (const p of list) {
      p._hay = ((p.old_pn || '') + ' ' + (p.new_pn || '') + ' ' + (p.description || '')).toLowerCase();
      p._hayN = p._hay.replace(/[-\s.]/g, '');
    }
    st.byOld = new Map(); st.byNew = new Map();
    for (const p of list) {
      if (p.old_pn) st.byOld.set(p.old_pn.toUpperCase(), p);
      if (p.new_pn && p.status !== 'Excluded') { const k = p.new_pn.toUpperCase(); if (!st.byNew.has(k)) st.byNew.set(k, []); st.byNew.get(k).push(p); }
    }
  }
  async function loadAll() {
    st.loaded = false;
    const codesRow = await api.loadCodes();
    st.codesRow = codesRow;
    st.codes = codesRow ? codesRow.codes : null;
    if (st.codes) R.load(st.codes);
    const list = await api.loadParts((n) => { const el = $('#loadcount'); if (el) el.textContent = n.toLocaleString() + ' parts loaded…'; });
    indexParts(list);
    try { st.noteCount = new Map(); (await api.noteCounts()).forEach((n) => st.noteCount.set(n.part_id, (st.noteCount.get(n.part_id) || 0) + 1)); } catch (e) { /* notes optional */ }
    await refreshReqCount();
    st.loaded = true;
  }
  async function refreshReqCount() {
    try { st.openReq = (await api.requests('submitted')).length; } catch (e) { st.openReq = 0; }
    const b = $('#reqbadge'); if (b) { b.textContent = st.openReq; b.style.display = st.openReq ? '' : 'none'; }
  }
  async function reloadParts() { indexParts(await api.loadParts()); }
  function nearest(pn, list) {
    const P = pn.toUpperCase();
    const cp = (x) => { const X = x.toUpperCase(); let i = 0; while (i < X.length && X[i] === P[i]) i++; return i; };
    return list.map((p) => [p, cp(p.new_pn)]).sort((a, b) => b[1] - a[1] || a[0].new_pn.localeCompare(b[0].new_pn)).map((x) => x[0]);
  }
  function validation(pn) {
    if (!st.codes || !pn) return null;
    if (!st.validCache.has(pn)) st.validCache.set(pn, R.validate(pn));
    return st.validCache.get(pn);
  }

  // ---------------------------------------------------------------- layout
  const NAV = [
    ['search', 'Search', 'viewer'], ['builder', 'Number Builder', 'viewer'], ['validate', 'Validator', 'viewer'],
    ['bulk', 'Bulk Lookup', 'viewer'], ['requests', 'Requests', 'contributor'], ['worklist', 'Worklist', 'viewer'],
    ['codes', 'Code Reference', 'viewer'], ['exports', 'Exports', 'viewer'], ['admin', 'Admin', 'admin'],
  ];
  function shell(route) {
    const app = $('#app'); app.innerHTML = '';
    app.appendChild(h('div', { class: 'topbar' }, h('div', { class: 'inner' },
      h('div', { class: 'brand' }, 'SUN-STAR ELECTRIC', h('small', null, 'Part Number Portal · ENG-PRT-001')),
      st.me && h('div', { class: 'userbox' },
        h('span', null, st.me.full_name || st.me.email), h('span', { class: 'role' }, st.me.role),
        h('button', { onclick: () => (location.hash = '#/account') }, 'Account'),
        h('button', { onclick: () => api.signOut() }, 'Sign out')))));
    if (api.mode === 'demo') app.appendChild(h('div', { class: 'demo-banner' }, 'Demo mode — data is stored in this browser only. Add your Supabase details to js/config.js to go live.'));
    if (st.me && atLeast('viewer')) {
      app.appendChild(h('nav', { class: 'tabs' }, h('div', { class: 'inner' },
        NAV.filter((n) => atLeast(n[2])).map(([k, label]) => h('a', { href: '#/' + k, class: route === k || (k === 'search' && route === 'part') ? 'active' : '' }, label,
          k === 'requests' ? h('span', { class: 'badge', id: 'reqbadge', style: st.openReq ? '' : 'display:none' }, st.openReq) : null)))));
    }
    const main = h('main'); app.appendChild(main);
    app.appendChild(h('footer', null, 'Sun-Star Electric — Engineering — Internal Use · Numbering per ' + ((st.codesRow && st.codesRow.revision) || 'ENG-PRT-001')));
    return main;
  }

  // ---------------------------------------------------------------- routing
  function parseHash() {
    const raw = location.hash.replace(/^#\/?/, '');
    const [path, qs] = raw.split('?');
    const parts = path.split('/');
    return { route: parts[0] || 'search', arg: parts[1], params: new URLSearchParams(qs || '') };
  }
  async function render() {
    const { route, arg, params } = parseHash();
    if (/type=(recovery|invite)/.test(location.hash) || route === 'set-password') return viewSetPassword();
    const session = await api.session();
    if (!session) return viewLogin();
    if (!st.me) st.me = await api.me();
    if (!st.me || !atLeast('viewer')) return viewPendingAccess();
    if (route === 'account') return viewAccount(shell('account'));
    if (!st.loaded) {
      const main = shell(route);
      main.appendChild(h('div', { class: 'loading' }, 'Loading catalogue… ', h('span', { id: 'loadcount' })));
      try { await loadAll(); } catch (e) { main.innerHTML = ''; main.appendChild(h('div', { class: 'card' }, h('h1', null, 'Could not load the catalogue'), h('p', null, e.message))); return; }
    }
    const main = shell(route);
    if (!st.codes) {
      if (atLeast('admin') && route !== 'admin') main.appendChild(h('div', { class: 'card', style: 'border-color:var(--warn)' }, h('b', null, 'Setup not finished. '), 'Import the standard code tables and the parts list on ', h('a', { href: '#/admin' }, 'Admin → Import'), '.'));
      else if (!atLeast('admin')) { main.appendChild(h('div', { class: 'card' }, h('h1', null, 'The portal is not set up yet'), h('p', null, 'An admin needs to import the standard code tables. Check back soon.'))); return; }
    }
    const views = { search: viewSearch, part: viewPart, builder: viewBuilder, validate: viewValidate, bulk: viewBulk, requests: viewRequests, worklist: viewWorklist, codes: viewCodes, exports: viewExports, admin: viewAdmin };
    const fn = views[route] || viewSearch;
    const navItem = NAV.find((n) => n[0] === route);
    if (navItem && !atLeast(navItem[2])) { main.appendChild(h('div', { class: 'card' }, 'Your role does not include this page.')); return; }
    if (!st.codes && ['builder', 'validate', 'codes'].includes(route)) { main.appendChild(h('div', { class: 'card' }, 'Import the standard code tables first (Admin → Import).')); return; }
    fn(main, arg, params);
  }
  window.addEventListener('hashchange', render);
  api.onAuth((event, session) => {
    if (event === 'PASSWORD_RECOVERY') { location.hash = '#/set-password'; return; }
    // supabase-js also fires SIGNED_IN when the tab regains focus; only reload for a different user
    if (event === 'SIGNED_IN' && st.me && session && session.user && session.user.id === st.me.id) return;
    if (event === 'SIGNED_IN' || event === 'SIGNED_OUT') { st.me = null; st.loaded = false; if (event === 'SIGNED_OUT') location.hash = '#/search'; render(); }
  });

  // ---------------------------------------------------------------- auth views
  function viewLogin() {
    const app = $('#app'); app.innerHTML = '';
    let mode = 'login';
    const email = h('input', { type: 'email', autocomplete: 'username', placeholder: 'you@sunstarelectric.com' });
    const pw = h('input', { type: 'password', autocomplete: 'current-password' });
    const msg = h('p', { class: 'small muted' });
    const btn = h('button', { class: 'btn primary', style: 'width:100%', type: 'submit' }, 'Sign in');
    const pwRow = h('label', { class: 'f' }, 'Password', pw);
    const toggle = h('button', { class: 'link small', type: 'button', onclick: () => {
      mode = mode === 'login' ? 'reset' : 'login';
      pwRow.style.display = mode === 'login' ? '' : 'none';
      btn.textContent = mode === 'login' ? 'Sign in' : 'Email me a reset link';
      toggle.textContent = mode === 'login' ? 'Forgot password?' : 'Back to sign in';
    } }, 'Forgot password?');
    const form = h('form', { class: 'stack', onsubmit: async (e) => {
      e.preventDefault(); btn.disabled = true; msg.textContent = '';
      try {
        if (mode === 'login') await api.signIn(email.value.trim(), pw.value);
        else { await api.resetPassword(email.value.trim()); msg.textContent = 'If that address has an account, a reset link is on its way.'; }
      } catch (err) { msg.textContent = err.message; msg.style.color = 'var(--bad)'; }
      btn.disabled = false;
    } }, h('label', { class: 'f' }, 'Email', email), pwRow, btn, toggle, msg);
    app.appendChild(h('div', { class: 'topbar' }, h('div', { class: 'inner' }, h('div', { class: 'brand' }, 'SUN-STAR ELECTRIC', h('small', null, 'Part Number Portal')))));
    if (api.mode === 'demo') app.appendChild(h('div', { class: 'demo-banner' }, 'Demo mode — sign in as admin@demo, approver@demo, contributor@demo or viewer@demo (any password).'));
    app.appendChild(h('div', { class: 'login' }, h('div', { class: 'card' }, h('h1', null, 'Sign in'), h('p', { class: 'sub' }, 'Internal use only. Accounts are issued by Engineering.'), form)));
    email.focus();
  }
  function viewSetPassword() {
    const app = $('#app'); app.innerHTML = '';
    const p1 = h('input', { type: 'password', autocomplete: 'new-password' }), p2 = h('input', { type: 'password', autocomplete: 'new-password' });
    const msg = h('p', { class: 'small' });
    app.appendChild(h('div', { class: 'topbar' }, h('div', { class: 'inner' }, h('div', { class: 'brand' }, 'SUN-STAR ELECTRIC', h('small', null, 'Part Number Portal')))));
    app.appendChild(h('div', { class: 'login' }, h('div', { class: 'card' }, h('h1', null, 'Set your password'),
      h('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        if (p1.value.length < 10) { msg.textContent = 'Use at least 10 characters.'; return; }
        if (p1.value !== p2.value) { msg.textContent = 'The two passwords do not match.'; return; }
        try { await api.updatePassword(p1.value); location.hash = '#/search'; toast('Password saved'); } catch (err) { msg.textContent = err.message; }
      } }, h('label', { class: 'f' }, 'New password', p1), h('label', { class: 'f' }, 'Repeat password', p2), h('button', { class: 'btn primary' }, 'Save password'), msg))));
  }
  function viewPendingAccess() {
    const main = shell('');
    main.appendChild(h('div', { class: 'card' }, h('h1', null, 'Waiting for access'),
      h('p', null, 'You are signed in as ', h('b', null, st.me ? st.me.email : ''), ', but a portal admin has not given your account a role yet.'),
      h('p', { class: 'muted' }, 'Ask an admin to set your role on Admin → Users, then reload this page.'),
      h('button', { class: 'btn', onclick: () => { st.me = null; render(); } }, 'Check again')));
  }
  function viewAccount(main) {
    const p1 = h('input', { type: 'password', autocomplete: 'new-password' }), p2 = h('input', { type: 'password', autocomplete: 'new-password' });
    main.appendChild(h('h1', null, 'Account'));
    main.appendChild(h('div', { class: 'card' }, h('dl', { class: 'kv' }, h('dt', null, 'Email'), h('dd', null, st.me.email), h('dt', null, 'Role'), h('dd', null, st.me.role), h('dt', null, 'What you can do'), h('dd', null, roleBlurb(st.me.role)))));
    main.appendChild(h('div', { class: 'card', style: 'max-width:420px' }, h('h2', { style: 'margin-top:0' }, 'Change password'),
      h('form', { class: 'stack', onsubmit: async (e) => {
        e.preventDefault();
        if (p1.value.length < 10) return toast('Use at least 10 characters', true);
        if (p1.value !== p2.value) return toast('The passwords do not match', true);
        await guard(() => api.updatePassword(p1.value), 'Password changed'); p1.value = p2.value = '';
      } }, h('label', { class: 'f' }, 'New password', p1), h('label', { class: 'f' }, 'Repeat', p2), h('button', { class: 'btn primary' }, 'Change password'))));
  }
  function roleBlurb(r) {
    return { pending: 'No access yet.', viewer: 'Search, look up, validate and export.', contributor: 'Everything a viewer can do, plus submit new-part and change requests and add worklist notes.', approver: 'Everything a contributor can do, plus approve or reject requests.', admin: 'Full control: users, imports, code tables and direct edits.' }[r] || '';
  }

  // ---------------------------------------------------------------- search
  function runSearch(q, statusF, conv) {
    const terms = (q.match(/"[^"]+"|\S+/g) || []).map((t) => t.replace(/"/g, '').toLowerCase()).filter(Boolean);
    const qn = q.toUpperCase().trim();
    let list = st.parts;
    if (statusF !== 'All') list = list.filter((p) => p.status === statusF);
    if (conv !== 'Any') list = list.filter((p) => { const v = validation(p.new_pn); return v && (v.convention === conv || (conv === 'C' && v.convention === 'ACC')); });
    if (!terms.length) return { terms, list: list.slice().sort((a, b) => (a.old_pn || a.new_pn).localeCompare(b.old_pn || b.new_pn, undefined, { sensitivity: 'base' })) };
    const hits = list.filter((p) => terms.every((t) => p._hay.includes(t) || p._hayN.includes(t.replace(/[-\s.]/g, ''))));
    const rank = (p) => ((p.old_pn || '').toUpperCase() === qn || (p.new_pn || '').toUpperCase() === qn ? 0 : (p.old_pn || '').toUpperCase().startsWith(qn) || (p.new_pn || '').toUpperCase().startsWith(qn) ? 1 : 2);
    hits.sort((a, b) => rank(a) - rank(b) || (a.old_pn || a.new_pn).localeCompare(b.old_pn || b.new_pn, undefined, { sensitivity: 'base' }));
    return { terms, list: hits };
  }
  function viewSearch(main, arg, params) {
    const s = st.search;
    if (params.has('q')) s.q = params.get('q');
    main.appendChild(h('h1', null, 'Part Number Search'));
    main.appendChild(h('p', { class: 'sub' }, 'Type an old number, new number or any words from the description. Partial text works; all words must match. ', h('span', { class: 'muted' }, st.parts.length.toLocaleString() + ' parts in the catalogue.')));
    const input = h('input', { class: 'searchbox', placeholder: 'e.g. 601-91414   M12-RT   journal sleeve   "Pleuger - 6 kN"', value: s.q, autocomplete: 'off', spellcheck: 'false' });
    const counts = {}; st.parts.forEach((p) => (counts[p.status] = (counts[p.status] || 0) + 1));
    const chips = h('div', { class: 'chips' });
    const convSel = h('select', { style: 'width:auto' }, ['Any', 'A', 'B', 'C'].map((c) => h('option', { value: c, selected: s.conv === c }, c === 'Any' ? 'Any convention' : 'Convention ' + c)));
    const results = h('div');
    const draw = () => {
      chips.innerHTML = '';
      ['All', 'Converted', 'New', 'Unchanged', 'Pending', 'Excluded'].forEach((k) => {
        const n = k === 'All' ? st.parts.length : counts[k] || 0;
        if (k !== 'All' && !n) return;
        chips.appendChild(h('button', { class: 'chip' + (s.status === k ? ' on' : ''), onclick: () => { s.status = k; s.shown = 100; draw(); } }, k + ' ' + n.toLocaleString()));
      });
      const { terms, list } = runSearch(s.q, s.status, s.conv);
      results.innerHTML = '';
      const exact = s.q.trim() && list.length && ((list[0].old_pn || '').toUpperCase() === s.q.trim().toUpperCase() || (list[0].new_pn || '').toUpperCase() === s.q.trim().toUpperCase());
      if (exact) results.appendChild(resultCallout(list[0]));
      results.appendChild(h('p', { class: 'small muted' }, (s.q.trim() ? list.length.toLocaleString() + ' match' + (list.length === 1 ? '' : 'es') : 'Showing the full catalogue, sorted by old part number') + (list.length > s.shown ? ' · showing first ' + s.shown : '')));
      if (!list.length) {
        results.appendChild(h('div', { class: 'card empty' }, h('p', null, 'No part matches “' + s.q + '”.'),
          h('p', null, h('a', { href: '#/builder' }, 'Build a number for it in the Number Builder'), ' · ', h('a', { href: '#/validate?n=' + encodeURIComponent(s.q.trim()) }, 'Check it in the Validator'))));
        return;
      }
      results.appendChild(partTable(list.slice(0, s.shown), terms));
      if (list.length > s.shown) results.appendChild(h('p', null, h('button', { class: 'btn', onclick: () => { s.shown += 200; draw(); } }, 'Show more')));
    };
    let timer;
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { s.q = input.value; s.shown = 100; history.replaceState(null, '', '#/search' + (s.q ? '?q=' + encodeURIComponent(s.q) : '')); draw(); }, 150); });
    convSel.addEventListener('change', () => { s.conv = convSel.value; draw(); });
    main.appendChild(h('div', { class: 'card' }, input, h('div', { class: 'row', style: 'margin-top:10px;justify-content:space-between' }, chips, convSel)));
    main.appendChild(results);
    draw();
    input.focus(); input.setSelectionRange(input.value.length, input.value.length);
  }
  function resultCallout(p) {
    const same = p.new_pn && st.byNew.get(p.new_pn.toUpperCase());
    return h('div', { class: 'card', style: 'border-left:4px solid var(--red)' },
      h('div', { class: 'row', style: 'align-items:center' },
        h('div', { class: 'grow' }, h('div', { class: 'small muted' }, (p.old_pn || '(no legacy number)') + '  →'),
          h('div', { class: 'bignum', style: 'border:0;padding:4px 0;background:none' }, p.new_pn || (p.status === 'Excluded' ? '— excluded, no new number' : '— not assigned yet')),
          h('div', null, p.description, ' ', status(p.status)),
          same && same.length > 1 ? h('div', { class: 'small muted' }, 'Shared by ' + same.length + ' legacy numbers: ' + same.map((x) => x.old_pn).join(', ')) : null),
        p.new_pn ? copyBtn(p.new_pn) : null, h('a', { class: 'btn', href: '#/part/' + p.id }, 'Details')));
  }
  function partTable(list, terms, extra, compact) {
    terms = terms || [];
    return h('div', { class: 'tablewrap' }, h('table', { class: 't' },
      h('thead', null, h('tr', null, h('th', null, 'Old Part Number'), h('th', null, 'New Part Number'), h('th', null, 'Description'), compact ? null : h('th', null, 'Status'), extra ? h('th', null, extra.label) : null)),
      h('tbody', null, list.map((p) => h('tr', { class: 'click', onclick: () => (location.hash = '#/part/' + p.id) },
        h('td', { class: 'pn' }, highlight(p.old_pn || '—', terms)),
        h('td', { class: 'pn new' }, highlight(p.new_pn || (p.status === 'Excluded' ? '—' : ''), terms)),
        h('td', null, highlight(p.description, terms), st.noteCount.get(p.id) ? h('span', { class: 'pill', title: 'Notes' }, ' ✎ ' + st.noteCount.get(p.id)) : null),
        compact ? null : h('td', null, status(p.status)),
        extra ? h('td', { class: 'small' }, extra.get(p)) : null)))));
  }

  // ---------------------------------------------------------------- part detail
  async function viewPart(main, arg) {
    const p = st.byId.get(+arg);
    if (!p) { main.appendChild(h('div', { class: 'card' }, 'That part was not found. ', h('a', { href: '#/search' }, 'Back to search'))); return; }
    main.appendChild(h('p', null, h('a', { href: '#/search' }, '← Back to search')));
    const v = validation(p.new_pn);
    const shared = p.new_pn && p.status !== 'Excluded' ? (st.byNew.get(p.new_pn.toUpperCase()) || []).filter((x) => x.id !== p.id) : [];
    const left = h('div', { class: 'stack' });
    const right = h('div', { class: 'stack' });
    main.appendChild(h('div', { class: 'grid2' }, left, right));
    left.appendChild(h('div', { class: 'card' },
      h('div', { class: 'small muted' }, 'New part number'),
      h('div', { class: 'bignum' }, h('span', null, p.new_pn || '— none'), p.new_pn ? copyBtn(p.new_pn) : null),
      h('dl', { class: 'kv', style: 'margin-top:12px' },
        h('dt', null, 'Old number'), h('dd', { class: 'mono' }, p.old_pn || '— (created new)', p.old_pn ? ' ' : null, p.old_pn ? copyBtn(p.old_pn) : null),
        h('dt', null, 'Description'), h('dd', null, p.description || '—'),
        h('dt', null, 'Status'), h('dd', null, status(p.status)),
        h('dt', null, 'Last change'), h('dd', null, fmtDate(p.updated_at)),
        shared.length ? [h('dt', null, 'Shares number with'), h('dd', null, shared.map((x) => h('a', { href: '#/part/' + x.id, class: 'mono', style: 'margin-right:8px' }, x.old_pn || x.new_pn)))] : null,
        p.notes ? [h('dt', null, 'Conversion notes'), h('dd', { class: 'small muted' }, p.notes)] : null)));
    if (v) left.appendChild(h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Breakdown'), verdictBlock(v)));
    // neighbours
    if (p.new_pn && v && v.convention) {
      const pre = R.familyPrefix(p.new_pn).toUpperCase();
      const nb = nearest(p.new_pn, st.parts.filter((x) => x.id !== p.id && x.new_pn && x.new_pn.toUpperCase().startsWith(pre))).slice(0, 25);
      if (nb.length) left.appendChild(h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Related numbers (' + pre + '…)'), partTable(nb)));
    }
    // actions
    const actions = h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Actions'));
    if (atLeast('contributor')) actions.appendChild(changeRequestForm(p));
    else actions.appendChild(h('p', { class: 'muted small' }, 'Contributors can request changes to this part.'));
    if (atLeast('admin')) actions.appendChild(adminEditForm(p));
    right.appendChild(actions);
    // notes
    const notesCard = h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Notes'), h('div', { class: 'loading', style: 'padding:8px' }, 'Loading…'));
    right.appendChild(notesCard);
    const histCard = h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'History'), h('div', { class: 'loading', style: 'padding:8px' }, 'Loading…'));
    right.appendChild(histCard);
    const drawNotes = async () => {
      const notes = await api.notes(p.id);
      st.noteCount.set(p.id, notes.length);
      notesCard.innerHTML = '';
      notesCard.appendChild(h('h2', { style: 'margin-top:0' }, 'Notes'));
      if (!notes.length) notesCard.appendChild(h('p', { class: 'muted small' }, 'No notes yet.'));
      notes.forEach((n) => notesCard.appendChild(h('div', { class: 'note' }, h('div', null, n.note), h('div', { class: 'small muted' }, (n.author_email || '') + ' · ' + fmtDate(n.created_at), ' ',
        (st.me.id === n.created_by || atLeast('admin')) ? h('button', { class: 'link small', onclick: async () => { await guard(() => api.deleteNote(n.id)); drawNotes(); } }, 'delete') : null))));
      if (atLeast('contributor')) {
        const ta = h('textarea', { rows: 2, placeholder: 'Add a note (e.g. waiting on vendor drawing, confirmed with shop…)' });
        notesCard.appendChild(h('div', { class: 'row' }, h('div', { class: 'grow' }, ta), h('button', { class: 'btn', onclick: async () => { if (!ta.value.trim()) return; await guard(() => api.addNote(p.id, ta.value.trim()), 'Note added'); drawNotes(); } }, 'Add note')));
      }
    };
    drawNotes().catch((e) => (notesCard.lastChild.textContent = e.message));
    api.history(p.id).then((rows) => {
      histCard.innerHTML = ''; histCard.appendChild(h('h2', { style: 'margin-top:0' }, 'History'));
      if (!rows.length) histCard.appendChild(h('p', { class: 'muted small' }, 'No changes since the catalogue was imported.'));
      rows.forEach((a) => histCard.appendChild(h('div', { class: 'small', style: 'padding:6px 0;border-bottom:1px solid #eee' },
        h('b', null, a.action), ' by ', a.actor_email || 'system', ' · ', fmtDate(a.at), a.request_id ? ' · request #' + a.request_id : '',
        diffLine(a.before, a.after))));
    }).catch((e) => (histCard.lastChild.textContent = e.message));
  }
  function diffLine(b, a) {
    if (!b || !a) return null;
    const keys = ['old_pn', 'new_pn', 'description', 'status'].filter((k) => (b[k] || '') !== (a[k] || ''));
    if (!keys.length) return null;
    return h('div', { class: 'muted' }, keys.map((k) => h('div', null, k + ': ', h('s', null, b[k] || '∅'), ' → ', a[k] || '∅')));
  }
  function verdictBlock(v, opts) {
    opts = opts || {};
    const errs = v.issues.filter((i) => i.level === 'error'), warns = v.issues.filter((i) => i.level === 'warn');
    return h('div', null,
      h('div', { class: 'small muted' }, v.conventionName || ''),
      h('div', { class: 'fields' }, v.fields.map((f) => h('div', { class: 'fld' + (f.ok ? '' : ' bad') }, h('small', null, f.label), h('b', null, f.value), h('span', null, f.meaning || '')))),
      h('div', { class: 'verdict ' + (errs.length ? 'bad' : warns.length ? 'warn' : 'good') }, errs.length ? '✗ Not compliant with ENG-PRT-001 (' + errs.length + ' problem' + (errs.length > 1 ? 's' : '') + ')' : warns.length ? '✓ Compliant, with ' + warns.length + ' note' + (warns.length > 1 ? 's' : '') : '✓ Compliant with ENG-PRT-001'),
      v.issues.length ? h('ul', { class: 'issues' }, v.issues.map((i) => h('li', { class: i.level }, i.msg))) : null);
  }
  function changeRequestForm(p) {
    const nn = h('input', { value: p.new_pn || '', class: 'mono' });
    const dd = h('input', { value: p.description || '' });
    const ss = h('select', null, ['(no change)', 'Converted', 'New', 'Unchanged', 'Pending', 'Excluded'].map((x) => h('option', { value: x }, x)));
    const why = h('textarea', { rows: 2, placeholder: 'Why? (e.g. drawing shows 316S not 304S)' });
    const live = h('div');
    const upd = () => { live.innerHTML = ''; const n = nn.value.trim(); if (n && n !== p.new_pn) live.appendChild(verdictBlock(R.validate(n))); };
    nn.addEventListener('input', upd);
    return h('details', null, h('summary', { style: 'cursor:pointer;font-weight:700' }, 'Request a change'),
      h('div', { class: 'stack', style: 'margin-top:10px' },
        h('label', { class: 'f' }, 'New part number', nn), h('label', { class: 'f' }, 'Description', dd), h('label', { class: 'f' }, 'Status', ss), h('label', { class: 'f' }, 'Reason', why), live,
        h('button', { class: 'btn primary', onclick: async () => {
          const req = { kind: 'change', part_id: p.id, old_pn: p.old_pn, justification: why.value.trim() };
          if (nn.value.trim() !== (p.new_pn || '')) req.new_pn = nn.value.trim();
          if (dd.value.trim() !== (p.description || '')) req.description = dd.value.trim();
          if (ss.value !== '(no change)' && ss.value !== p.status) req.status_value = ss.value;
          if (req.new_pn == null && req.description == null && req.status_value == null) return toast('Nothing changed', true);
          if (req.new_pn && !R.validate(req.new_pn).ok) return toast('Fix the part number problems first', true);
          if (!req.justification) return toast('Give a reason for the change', true);
          await guard(() => api.submitRequest(req), 'Change request submitted for approval'); await refreshReqCount(); location.hash = '#/requests';
        } }, 'Submit change for approval')));
  }
  function adminEditForm(p) {
    const nn = h('input', { value: p.new_pn || '', class: 'mono' }), oo = h('input', { value: p.old_pn || '', class: 'mono' }), dd = h('input', { value: p.description || '' });
    const ss = h('select', null, ['Converted', 'New', 'Unchanged', 'Pending', 'Excluded'].map((x) => h('option', { value: x, selected: x === p.status }, x)));
    return h('details', { style: 'margin-top:12px' }, h('summary', { style: 'cursor:pointer;font-weight:700' }, 'Admin: edit directly (skips approval, still logged)'),
      h('div', { class: 'stack', style: 'margin-top:10px' }, h('label', { class: 'f' }, 'Old number', oo), h('label', { class: 'f' }, 'New number', nn), h('label', { class: 'f' }, 'Description', dd), h('label', { class: 'f' }, 'Status', ss),
        h('div', { class: 'row' },
          h('button', { class: 'btn primary', onclick: async () => {
            await guard(() => api.updatePart(p.id, { old_pn: oo.value.trim() || null, new_pn: nn.value.trim(), description: dd.value.trim(), status: ss.value }), 'Saved');
            await reloadParts(); render();
          } }, 'Save'),
          h('button', { class: 'btn danger', onclick: async () => {
            if (!confirm('Delete ' + (p.old_pn || p.new_pn) + ' from the catalogue? This is logged but cannot be undone here.')) return;
            await guard(() => api.deletePart(p.id), 'Deleted'); await reloadParts(); location.hash = '#/search';
          } }, 'Delete part'))));
  }

  // ---------------------------------------------------------------- number builder
  function opts(list, cur, blank, fmt) {
    return [blank ? h('option', { value: '' }, blank) : null].concat((list || []).map((e) => h('option', { value: e.code, selected: e.code === cur }, fmt ? fmt(e) : e.code + ' — ' + e.name + (e.pending ? ' (pending std edit)' : ''))));
  }
  function combo(id, list, cur, placeholder, onchange) {
    const dl = h('datalist', { id }, (list || []).map((e) => h('option', { value: e.code, label: e.name })));
    const inp = h('input', { list: id, value: cur || '', placeholder, autocomplete: 'off', class: 'mono', oninput: (e) => onchange(e.target.value.trim().toUpperCase()), onchange: (e) => { e.target.value = e.target.value.trim().toUpperCase(); onchange(e.target.value); } });
    return h('span', null, inp, dl);
  }
  function viewBuilder(main) {
    const b = st.builder, C = R.codes;
    main.appendChild(h('h1', null, 'Number Builder'));
    main.appendChild(h('p', { class: 'sub' }, 'Pick each field from the standard’s code tables. The number is assembled, checked against every rule and compared with the catalogue as you go.'));
    const tabs = h('div', { class: 'subtabs' });
    const form = h('div', { class: 'stack' });
    const out = h('div', { class: 'stack' });
    main.appendChild(tabs);
    main.appendChild(h('div', { class: 'grid2' }, h('div', { class: 'card' }, form), out));
    const CONVS = [['A', 'A · Motor component'], ['B', 'B · Raw material / hardware'], ['C', 'C · Assembled motor'], ['ACC', 'C · Packaged accessory']];
    const drawTabs = () => { tabs.innerHTML = ''; CONVS.forEach(([k, label]) => tabs.appendChild(h('button', { class: b.conv === k ? 'on' : '', onclick: () => { b.conv = k; b.descTouched = false; drawTabs(); drawForm(); update(); } }, label))); };

    let helperTarget = null;
    const field = (label, ctl, hint) => h('label', { class: 'f' }, h('span', null, label, hint ? h('span', { class: 'hint' }, ' — ' + hint) : null), ctl);
    const sel = (obj, key, list, blank, fmt, after) => h('select', { onchange: (e) => { obj[key] = e.target.value; if (after) after(); update(); } }, opts(list, obj[key], blank, fmt));

    function helper(targets) {
      const kind = h('select', { style: 'width:auto' }, Object.entries(R.ENC).map(([k, e]) => h('option', { value: k }, e.label)).concat([h('option', { value: 'G' }, 'Conductor gauge G## (#6, 2/0)'), h('option', { value: 'V' }, 'Voltage token (460 → 460, 2300 → 23K)')]));
      const val = h('input', { placeholder: 'e.g. 1.75, 5/16, 1 3/4', style: 'width:150px' });
      const res = h('b', { class: 'mono', style: 'min-width:80px' }, '');
      const calc = () => { const k = kind.value; res.textContent = (k === 'G' ? R.gauge(val.value) : k === 'V' ? R.voltToken(val.value) : R.encode(k, val.value)) || ''; };
      kind.addEventListener('change', calc); val.addEventListener('input', calc);
      return h('div', { class: 'helper' }, h('div', { class: 'small', style: 'font-weight:700;margin-bottom:6px' }, 'Dimension / token helper'),
        h('div', { class: 'row' }, kind, val, h('span', null, '→ '), res),
        h('div', { class: 'row', style: 'margin-top:6px' }, targets.map(([label, fn]) => h('button', { class: 'btn small', onclick: () => { if (!res.textContent) return toast('Enter a value first', true); fn(res.textContent); drawForm(); update(); } }, label))));
    }

    function drawForm() {
      form.innerHTML = '';
      if (b.conv === 'A') {
        const a = b.A, boiler = a.family === 'B';
        const kitPids = () => { const all = C.part_ids; if (!a.kit || a.showAllPids) return all; return all.filter((p) => { const k = R.kitsFor(p.code); return !k.list.length || k.list.includes(a.kit); }); };
        const specList = C.materials.concat(C.elec.map((e) => ({ code: e.code, name: 'Voltage/pole ' + e.name + ', ' + e.code.slice(-1) + '-pole' })), [{ code: '2P', name: '2-pole (rotor/unwound stator)' }, { code: '4P', name: '4-pole' }, { code: 'NONE', name: 'No material/rating (assembly)' }]);
        ap(form, 
          h('div', { class: 'row' }, field('Family', sel(a, 'family', C.families_a, 'Choose…', null, drawForm)), boiler ? null : field('Motor size', sel(a, 'size', C.sizes, 'Choose…'))),
          boiler ? h('div', { class: 'guide' }, 'Boiler parts are frameless: B-[Kit]-[Part ID]-[Spec]-[Manufacturer]-[HP]. HP is bare digits (670, 950, 1000).') : null,
          h('div', { class: 'row' }, field('Kit', sel(a, 'kit', C.kits, 'Choose…', null, drawForm)),
            field('Part ID', combo('dl-pid', kitPids(), a.pid, 'type code or name', (v) => { a.pid = v; update(); }), a.kit ? (a.showAllPids ? 'all kits' : 'filtered to ' + a.kit) : null)),
          a.kit ? h('label', { class: 'small' }, h('input', { type: 'checkbox', checked: a.showAllPids, onchange: (e) => { a.showAllPids = e.target.checked; drawForm(); } }), ' Show Part IDs from every kit') : null,
          field('Spec', combo('dl-spec', specList, a.spec, 'material, volt/pole, 2P/4P, load or NONE', (v) => { a.spec = v; update(); }), 'never blank'),
          boiler ? h('div', { class: 'row' }, field('Manufacturer', sel(a, 'mfr', C.boiler_mfrs, 'Choose…')), field('HP (bare digits)', h('input', { value: a.hp || '', oninput: (e) => { a.hp = e.target.value.replace(/\D/g, ''); update(); } })))
            : null,
          h('div', { class: 'row' }, [0, 1, 2].map((i) => field('Variant ' + (i + 1), h('input', { class: 'mono', value: a.variants[i] || '', placeholder: ['e.g. OEM, KSB, 10KN', 'e.g. 175D, 14TR', 'optional'][i], oninput: (e) => { a.variants[i] = e.target.value.trim().toUpperCase(); update(); } })))),
          h('div', { class: 'row' }, field('Position', sel(a, 'position', C.positions, '(none)')), field('Suffix', sel(a, 'suffix', C.suffixes, '(none — finished part)', (e) => e.code + ' — ' + e.name.split('.')[0]))),
          h('div', { class: 'guide' }, 'Variants are re-ordered automatically: (1) application / manufacturer → (2) dimension / rating / count → (3) position. Max 3, each ≤ 4 characters.'),
          helper([['→ Variant 1', (t) => (a.variants[0] = t)], ['→ Variant 2', (t) => (a.variants[1] = t)], ['→ Variant 3', (t) => (a.variants[2] = t)], ['→ Spec', (t) => (a.spec = t)]]),
          assemblyGuide(a));
      } else if (b.conv === 'B') {
        const B = b.B;
        const guide = sizeGuideFor(B.type);
        ap(form, 
          h('div', { class: 'row' }, field('Family', sel(B, 'family', C.families_b, null)), field('Type', combo('dl-type', C.types, B.type, 'e.g. BLT, ORG, MCS', (v) => { B.type = v; drawGuide(); update(); }))),
          h('div', { id: 'sizeguide' }, guide),
          B.type === 'VPN'
            ? field('Vendor part number', h('input', { class: 'mono', value: B.vpnRaw || '', placeholder: 'exactly as the vendor writes it', oninput: (e) => { B.vpnRaw = e.target.value; B.size = R.vpnClean(e.target.value); update(); } }), 'spaces and hyphens removed, / → x, max 25')
            : field('Size', h('input', { class: 'mono', id: 'bsize', value: B.size || '', placeholder: 'e.g. 00375x16x01000', oninput: (e) => { B.size = e.target.value.trim(); update(); } }), 'join values with lowercase x'),
          B.type === 'VPN' ? null : h('div', { class: 'row' }, field('Material', combo('dl-mat', C.materials, B.material, 'e.g. 316S, BUNA, UNK', (v) => { B.material = v; update(); }))),
          B.type === 'VPN' ? null : h('div', { class: 'row' }, [0, 1].map((i) => field('Variant ' + (i + 1), h('input', { class: 'mono', value: B.variants[i] || '', placeholder: 'optional', oninput: (e) => { B.variants[i] = e.target.value.trim().toUpperCase(); update(); } })))),
          B.type === 'VPN' ? null : helper([['Append to Size', (t) => (B.size = B.size ? B.size + 'x' + t : t)], ['Replace Size', (t) => (B.size = t)], ['→ Variant 1', (t) => (B.variants[0] = t)], ['→ Variant 2', (t) => (B.variants[1] = t)]]));
      } else if (b.conv === 'C') {
        const c = b.C;
        const fams = C.families_a.filter((f) => C.c_families.includes(f.code));
        ap(form, 
          h('div', { class: 'row' }, field('Family', sel(c, 'family', fams, 'Choose…')), field('Size', sel(c, 'size', C.sizes, 'Choose…'))),
          h('div', { class: 'row' }, field('Horsepower', h('input', { type: 'number', min: 0, step: 'any', value: c.hpRaw || '', oninput: (e) => { c.hpRaw = e.target.value; c.hp = R.encode('HPC', e.target.value); update(); } }), 'rounded to whole HP'),
            field('Phase', sel(c, 'phase', [{ code: '3', name: '3-phase' }, { code: '1', name: '1-phase' }], null)),
            field('Frequency', sel(c, 'hz', [{ code: '60', name: '60 Hz' }, { code: '50', name: '50 Hz' }], null))),
          field('Voltage / pole', sel(c, 'voltpole', C.elec, 'Choose…', (e) => e.code + ' — ' + e.name + ', ' + e.code.slice(-1) + '-pole')),
          h('div', { class: 'row' }, field('Construction (optional)', sel(c, 'construction', C.construction, '(standard build)')),
            field('Suffix (optional)', sel(c, 'suffix', C.suffixes.filter((s) => ['S', 'R', 'L'].includes(s.code)), '(none — dual voltage, new)', (e) => e.code + ' — ' + e.name.split('.')[0]))),
          h('div', { class: 'guide' }, 'Only families Sun-Star builds as complete cataloged units are eligible. B, C and U are excluded.'));
      } else {
        const x = b.ACC;
        ap(form, 
          h('div', { class: 'row' }, field('Type', combo('dl-acct', C.types, x.type, 'VFD, CTB, CRT', (v) => { x.type = v; drawGuide(); update(); }))),
          h('div', { id: 'sizeguide' }, sizeGuideFor(x.type)),
          field('Size', h('input', { class: 'mono', value: x.size || '', placeholder: 'VFD: 005x2301 · control box: 005x1x230 · crate: 01CERT', oninput: (e) => { x.size = e.target.value.trim(); update(); } })),
          h('div', { class: 'row' }, field('Material', combo('dl-accm', C.materials, x.material, 'NONE', (v) => { x.material = v; update(); })),
            field('Suffix (optional)', sel(x, 'suffix', [{ code: 'DLX', name: 'Deluxe components' }].concat(C.suffixes.filter((s) => ['S', 'R', 'L'].includes(s.code))), '(none)', (e) => e.code + ' — ' + e.name.split('.')[0]))));
      }
    }
    function drawGuide() { const g = $('#sizeguide'); if (g) { g.innerHTML = ''; const n = sizeGuideFor(b.conv === 'B' ? b.B.type : b.ACC.type); if (n) g.appendChild(n); } }

    // ---- output panel (built once, refreshed on every change)
    const numBox = h('span', null), numCopy = h('span');
    const verdict = h('div'), catalogue = h('div');
    const oldIn = h('input', { class: 'mono', value: b.old_pn, placeholder: 'optional — legacy number this replaces' });
    const oldMsg = h('div', { class: 'small' });
    const descIn = h('input', { value: b.desc });
    const whyIn = h('textarea', { rows: 2, placeholder: 'Where is this part used? Drawing / PO / vendor reference', value: b.why });
    const submit = h('button', { class: 'btn primary' }, 'Submit for approval');
    const submitNote = h('div', { class: 'small muted' });
    oldIn.addEventListener('input', () => { b.old_pn = oldIn.value.trim(); checkOld(); update(); });
    descIn.addEventListener('input', () => { b.desc = descIn.value; b.descTouched = true; });
    whyIn.addEventListener('input', () => { b.why = whyIn.value; });
    function checkOld() {
      oldMsg.innerHTML = '';
      const ex = b.old_pn && st.byOld.get(b.old_pn.toUpperCase());
      if (ex) ap(oldMsg, h('span', { style: 'color:var(--bad)' }, 'Already in the catalogue → ' + (ex.new_pn || '(no new number yet)') + '. '), h('a', { href: '#/part/' + ex.id }, 'Open it and request a change instead'));
    }
    ap(out, 
      h('div', { class: 'card' }, h('div', { class: 'small muted' }, 'Suggested part number'), h('div', { class: 'bignum' }, numBox, numCopy), verdict),
      h('div', { class: 'card' }, h('h2', { style: 'margin-top:0' }, 'Catalogue check'), catalogue),
      h('div', { class: 'card stack' }, h('h2', { style: 'margin-top:0' }, 'Add to the catalogue'),
        h('label', { class: 'f' }, 'Description', descIn, h('button', { class: 'link small', style: 'align-self:flex-start', onclick: () => { b.descTouched = false; update(); } }, 'Regenerate from the number')),
        h('label', { class: 'f' }, 'Legacy / old number', oldIn), oldMsg,
        h('label', { class: 'f' }, 'Reason / reference', whyIn), submit, submitNote));
    submit.addEventListener('click', async () => {
      const pn = currentNumber();
      const v = R.validate(pn);
      if (!v.ok) return toast('Fix the problems in red first', true);
      if (st.byNew.has(pn.toUpperCase()) && !confirm(pn + ' already exists in the catalogue. Submit anyway (shared number)?')) return;
      if (b.old_pn && st.byOld.has(b.old_pn.toUpperCase())) return toast('That old number is already in the catalogue — request a change on its page instead', true);
      if (!b.desc.trim()) return toast('Add a description', true);
      await guard(() => api.submitRequest({ kind: 'new', old_pn: b.old_pn || null, new_pn: pn, description: b.desc.trim(), justification: b.why.trim() || null }), 'Submitted — an approver will review it');
      await refreshReqCount();
      b.old_pn = ''; b.why = ''; b.descTouched = false; oldIn.value = ''; whyIn.value = '';
    });
    const currentNumber = () => R.assemble(b.conv, b[b.conv]);
    function update() {
      const pn = currentNumber();
      numBox.textContent = pn || '—'; numCopy.innerHTML = ''; if (pn) numCopy.appendChild(copyBtn(pn));
      verdict.innerHTML = ''; catalogue.innerHTML = '';
      submit.disabled = true;
      if (!pn) { submitNote.textContent = 'Fill in the fields to build a number.'; return; }
      const v = R.validate(pn);
      verdict.appendChild(verdictBlock(v));
      const exact = st.byNew.get(pn.toUpperCase()) || [];
      if (exact.length) catalogue.appendChild(h('div', { class: 'verdict bad' }, 'This number already exists: ', exact.map((p) => h('a', { href: '#/part/' + p.id, class: 'mono', style: 'margin-right:8px' }, (p.old_pn || 'new') + ' · ' + p.description))));
      else if (v.convention) catalogue.appendChild(h('div', { class: 'verdict good' }, '✓ Not in use — no collision'));
      if (v.convention) {
        const pre = R.familyPrefix(pn).toUpperCase();
        const nb = nearest(pn, st.parts.filter((p) => p.new_pn && p.new_pn.toUpperCase().startsWith(pre) && p.new_pn.toUpperCase() !== pn.toUpperCase()));
        catalogue.appendChild(h('p', { class: 'small muted' }, nb.length ? nb.length + ' existing number' + (nb.length > 1 ? 's start' : ' starts') + ' with ' + pre + ' — closest first. Check this is not one of them:' : 'Nothing else in the catalogue starts with ' + pre + '.'));
        if (nb.length) catalogue.appendChild(partTable(nb.slice(0, 15), [], null, true));
        if (nb.length > 15) catalogue.appendChild(h('p', { class: 'small' }, h('a', { href: '#/search?q=' + encodeURIComponent(pre) }, 'See all ' + nb.length)));
      }
      if (!b.descTouched) { b.desc = R.suggestDescription(pn); descIn.value = b.desc; }
      const canSubmit = atLeast('contributor');
      submit.disabled = !canSubmit || !v.ok;
      submitNote.textContent = !canSubmit ? 'Your role can build and check numbers; a contributor submits them.' : !v.ok ? 'Fix the problems in red before submitting.' : atLeast('approver') ? 'You can approve it yourself on the Requests page.' : 'An approver will review it before it goes into the catalogue.';
    }
    drawTabs(); drawForm(); checkOld(); update();
  }
  function sizeGuideFor(type) {
    if (!type) return null;
    const C = R.codes;
    const t = C.types.find((x) => x.code === type);
    const hits = C.size_guide.filter((g) => g.cls.includes('(' + type + ')') || (t && t.name && g.cls.toLowerCase().includes(t.name.split(/[\s/(,]/)[0].toLowerCase())));
    if (!hits.length) return t ? h('div', { class: 'guide' }, h('b', null, type), ' — ' + t.name + '. See Code Reference → Size field guide for the size format.') : null;
    return h('div', { class: 'guide' }, hits.slice(0, 3).map((g) => h('div', null, h('span', { style: 'font-weight:700' }, g.cls + ': '), g.holds + ' ', h('span', { class: 'muted' }, 'Example: '), h('b', null, g.example))));
  }
  function assemblyGuide(a) {
    const C = R.codes;
    const pid = C.part_ids.find((p) => p.code === a.pid);
    const out = [];
    if (pid) out.push(h('div', null, h('b', null, pid.code), ' — ' + pid.name + ' · kits: ' + pid.kits));
    const tr = C.thrust_rules.filter((r) => a.pid && r.pid.startsWith(a.pid + ' '));
    tr.forEach((r) => out.push(h('div', null, r.comp + ': ' + r.rule)));
    if (['ROT', 'STR', 'STW', 'THA', 'CTA'].includes(a.pid)) C.assembly_rules.forEach((r) => out.push(h('div', null, h('span', { style: 'font-weight:700' }, r.cls + ': '), r.spec)));
    return out.length ? h('div', { class: 'guide' }, out) : null;
  }

  // ---------------------------------------------------------------- validator
  function viewValidate(main, arg, params) {
    main.appendChild(h('h1', null, 'Validator'));
    main.appendChild(h('p', { class: 'sub' }, 'Paste one number or a list (one per line). Each is broken down field by field and checked against ENG-PRT-001 and the catalogue.'));
    const ta = h('textarea', { rows: 6, class: 'mono', placeholder: 'HW-MCS-02000-TC\nH08-SL-SFS-316S\nM12-150360-4602' }, '');
    if (params.get('n')) ta.value = params.get('n');
    const out = h('div');
    const run = () => {
      out.innerHTML = '';
      const list = ta.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!list.length) return;
      if (list.length === 1) {
        const v = R.validate(list[0]);
        const ex = st.byNew.get(list[0].toUpperCase()) || [];
        out.appendChild(h('div', { class: 'card' }, h('div', { class: 'bignum' }, list[0], copyBtn(list[0])), verdictBlock(v),
          h('p', null, ex.length ? ['In the catalogue: ', ex.map((p) => h('a', { href: '#/part/' + p.id, class: 'mono', style: 'margin-right:8px' }, (p.old_pn || 'new') + ' → ' + p.new_pn))] : h('span', { class: 'muted' }, 'Not in the catalogue.')),
          v.ok ? h('p', { class: 'small muted' }, 'Suggested description: ', R.suggestDescription(list[0])) : null));
        return;
      }
      const rows = list.map((n) => ({ n, v: R.validate(n), ex: st.byNew.get(n.toUpperCase()) || [] }));
      const bad = rows.filter((r) => !r.v.ok).length;
      out.appendChild(h('p', null, h('b', null, (rows.length - bad) + ' of ' + rows.length + ' compliant. '), bad ? bad + ' need fixing.' : ''));
      out.appendChild(h('button', { class: 'btn small', style: 'margin-bottom:8px', onclick: () => download('validation_' + today() + '.csv', toCSV(rows, [{ label: 'Part Number', get: (r) => r.n }, { label: 'Convention', get: (r) => r.v.convention || '' }, { label: 'Compliant', get: (r) => (r.v.ok ? 'Yes' : 'No') }, { label: 'Problems', get: (r) => r.v.issues.map((i) => i.level.toUpperCase() + ': ' + i.msg).join(' | ') }, { label: 'In Catalogue', get: (r) => (r.ex.length ? 'Yes' : 'No') }])) }, 'Download results'));
      out.appendChild(h('div', { class: 'tablewrap' }, h('table', { class: 't' }, h('thead', null, h('tr', null, ['Part number', 'Convention', 'Result', 'Problems / notes', 'In catalogue'].map((x) => h('th', null, x)))),
        h('tbody', null, rows.map((r) => h('tr', null, h('td', { class: 'pn' }, r.n), h('td', null, r.v.convention || '?'),
          h('td', null, h('span', { class: 'st ' + (r.v.ok ? 'Converted' : 'rejected') }, r.v.ok ? 'Pass' : 'Fail')),
          h('td', { class: 'small' }, r.v.issues.map((i) => h('div', { style: 'color:' + (i.level === 'error' ? 'var(--bad)' : 'var(--warn)') }, i.msg))),
          h('td', null, r.ex.length ? h('a', { href: '#/part/' + r.ex[0].id }, 'Yes') : 'No')))))));
    };
    ta.addEventListener('input', run);
    main.appendChild(h('div', { class: 'card' }, ta));
    main.appendChild(out);
    run(); ta.focus();
  }

  // ---------------------------------------------------------------- bulk lookup
  function viewBulk(main) {
    main.appendChild(h('h1', null, 'Bulk Lookup'));
    main.appendChild(h('p', { class: 'sub' }, 'Paste a column of old or new numbers (from a BOM, quote or PO) to convert them all at once.'));
    const ta = h('textarea', { rows: 8, class: 'mono', placeholder: '601-91414\n694-802-112-CATC\n...' });
    const out = h('div');
    const norm = (s) => s.toUpperCase().replace(/[\s]/g, '');
    const run = () => {
      out.innerHTML = '';
      const list = ta.value.split(/\r?\n/).map((s) => s.split('\t')[0].trim()).filter(Boolean);
      if (!list.length) return;
      const rows = list.map((q) => {
        const k = norm(q);
        let p = st.byOld.get(k), how = 'Old number';
        if (!p && st.byNew.get(k)) { p = st.byNew.get(k)[0]; how = 'Already a new number'; }
        if (!p) { const loose = st.parts.find((x) => x.old_pn && x.old_pn.toUpperCase().replace(/[-\s.]/g, '') === k.replace(/[-\s.]/g, '')); if (loose) { p = loose; how = 'Matched ignoring dashes'; } }
        return { q, p, how: p ? how : 'Not found' };
      });
      const found = rows.filter((r) => r.p).length;
      out.appendChild(h('p', null, h('b', null, found + ' of ' + rows.length + ' found. '), rows.length - found ? (rows.length - found) + ' not in the catalogue.' : ''));
      out.appendChild(h('button', { class: 'btn small', style: 'margin-bottom:8px', onclick: () => download('bulk_lookup_' + today() + '.csv', toCSV(rows, [{ label: 'Input', get: (r) => r.q }, { label: 'Old Part Number', get: (r) => (r.p ? r.p.old_pn : '') }, { label: 'New Part Number', get: (r) => (r.p ? r.p.new_pn : '') }, { label: 'Description', get: (r) => (r.p ? r.p.description : '') }, { label: 'Status', get: (r) => (r.p ? r.p.status : '') }, { label: 'Match', get: (r) => r.how }])) }, 'Download results'));
      out.appendChild(h('div', { class: 'tablewrap' }, h('table', { class: 't' }, h('thead', null, h('tr', null, ['Input', 'New Part Number', 'Description', 'Status', 'Match'].map((x) => h('th', null, x)))),
        h('tbody', null, rows.map((r) => h('tr', { class: r.p ? 'click' : '', onclick: r.p ? () => (location.hash = '#/part/' + r.p.id) : null },
          h('td', { class: 'pn' }, r.q), h('td', { class: 'pn new' }, r.p ? r.p.new_pn || '—' : ''), h('td', null, r.p ? r.p.description : h('a', { href: '#/search?q=' + encodeURIComponent(r.q), onclick: (e) => e.stopPropagation() }, 'Search')),
          h('td', null, r.p ? status(r.p.status) : ''), h('td', { class: 'small', style: r.p ? '' : 'color:var(--bad)' }, r.how)))))));
    };
    ta.addEventListener('input', run);
    main.appendChild(h('div', { class: 'card' }, ta));
    main.appendChild(out);
  }

  // ---------------------------------------------------------------- requests
  async function viewRequests(main) {
    main.appendChild(h('h1', null, 'Requests'));
    main.appendChild(h('p', { class: 'sub' }, atLeast('approver') ? 'New parts and changes waiting for approval. Each one is re-checked against the standard and the catalogue before you decide.' : 'Your submitted requests and their outcome.'));
    const tabs = h('div', { class: 'subtabs' }); const list = h('div', null, h('div', { class: 'loading' }, 'Loading…'));
    ap(main, tabs, list);
    const T = [['submitted', 'Open'], ['approved', 'Approved'], ['rejected', 'Rejected'], ['withdrawn', 'Withdrawn'], ['', 'All']];
    const draw = async () => {
      tabs.innerHTML = '';
      T.forEach(([k, label]) => tabs.appendChild(h('button', { class: st.reqTab === k ? 'on' : '', onclick: () => { st.reqTab = k; draw(); } }, label)));
      let rows;
      try { rows = await api.requests(st.reqTab || null); } catch (e) { list.innerHTML = ''; list.appendChild(h('div', { class: 'card' }, e.message)); return; }
      list.innerHTML = '';
      if (!rows.length) { list.appendChild(h('div', { class: 'card empty' }, 'Nothing here.')); return; }
      rows.forEach((r) => list.appendChild(requestCard(r, draw)));
    };
    draw();
  }
  function requestCard(r, redraw) {
    const part = r.part_id ? st.byId.get(r.part_id) : null;
    const v = r.new_pn ? R.validate(r.new_pn) : null;
    const clash = r.new_pn ? (st.byNew.get(r.new_pn.toUpperCase()) || []).filter((p) => p.id !== r.part_id) : [];
    const oldClash = r.kind === 'new' && r.old_pn ? st.byOld.get(r.old_pn.toUpperCase()) : null;
    const card = h('div', { class: 'req' },
      h('div', { class: 'head' }, h('b', null, '#' + r.id), h('span', { class: 'st ' + r.state }, r.state), h('b', null, r.kind === 'new' ? 'New part' : 'Change'),
        h('span', { class: 'muted small' }, 'by ' + (r.submitted_by_email || '') + ' · ' + fmtDate(r.submitted_at))),
      h('dl', { class: 'kv', style: 'margin-top:8px' },
        r.kind === 'change' && part ? [h('dt', null, 'Part'), h('dd', null, h('a', { href: '#/part/' + part.id, class: 'mono' }, (part.old_pn || '') + ' → ' + (part.new_pn || '—')))] : null,
        r.old_pn && r.kind === 'new' ? [h('dt', null, 'Old number'), h('dd', { class: 'mono' }, r.old_pn)] : null,
        r.new_pn != null ? [h('dt', null, 'New number'), h('dd', { class: 'mono', style: 'font-weight:700' }, r.new_pn, ' ', copyBtn(r.new_pn))] : null,
        r.description != null ? [h('dt', null, 'Description'), h('dd', null, r.description)] : null,
        r.status_value ? [h('dt', null, 'Status →'), h('dd', null, status(r.status_value))] : null,
        r.justification ? [h('dt', null, 'Reason'), h('dd', null, r.justification)] : null,
        r.reviewed_at && r.state !== 'withdrawn' ? [h('dt', null, 'Decision'), h('dd', null, (r.reviewed_by_email || '') + ' · ' + fmtDate(r.reviewed_at) + (r.review_note ? ' — ' + r.review_note : ''))] : null));
    if (r.state === 'submitted') {
      if (v) card.appendChild(h('details', { open: !v.ok }, h('summary', { style: 'cursor:pointer' }, v.ok ? '✓ Number passes ENG-PRT-001' : '✗ Number has problems'), verdictBlock(v)));
      if (clash.length) card.appendChild(h('div', { class: 'verdict warn' }, 'Number already used by: ', clash.map((p) => h('a', { href: '#/part/' + p.id, class: 'mono', style: 'margin-right:8px' }, p.old_pn || p.new_pn))));
      if (oldClash) card.appendChild(h('div', { class: 'verdict bad' }, 'Old number is already in the catalogue → ', h('a', { href: '#/part/' + oldClash.id }, oldClash.new_pn || 'open')));
      const actions = h('div', { class: 'row', style: 'margin-top:10px' });
      if (atLeast('approver')) {
        const note = h('input', { placeholder: 'Note (required to reject)' });
        const shared = h('input', { type: 'checkbox' });
        ap(actions, h('div', { class: 'grow' }, note),
          clash.length ? h('label', { class: 'small' }, shared, ' Shared number (same physical part)') : null,
          h('button', { class: 'btn ok', onclick: async () => {
            await guard(() => api.approve(r.id, note.value.trim(), shared.checked), 'Approved — added to the catalogue');
            await reloadParts(); await refreshReqCount(); redraw();
          } }, 'Approve'),
          h('button', { class: 'btn danger', onclick: async () => {
            if (!note.value.trim()) return toast('Write a reason in the note box', true);
            await guard(() => api.reject(r.id, note.value.trim()), 'Rejected'); await refreshReqCount(); redraw();
          } }, 'Reject'));
      }
      if (r.submitted_by === st.me.id) ap(actions, h('button', { class: 'btn', onclick: async () => { await guard(() => api.withdraw(r.id), 'Withdrawn'); await refreshReqCount(); redraw(); } }, 'Withdraw'));
      card.appendChild(actions);
    }
    return card;
  }

  // ---------------------------------------------------------------- worklist
  function worklistSets() {
    const live = st.parts.filter((p) => ['Converted', 'New', 'Pending'].includes(p.status));
    const sets = {
      pending: { label: 'Needs a number', hint: 'Status Pending — no new number assigned yet.', list: st.parts.filter((p) => p.status === 'Pending' || (['Converted', 'New'].includes(p.status) && !p.new_pn)), issue: (p) => (p.notes || '').slice(0, 140) },
      unk: { label: 'Contains UNK', hint: 'UNK is temporary and obligates an ECR.', list: live.filter((p) => /(^|-)UNK(-|$)/.test(p.new_pn || '')), issue: () => 'Unknown material / spec' },
      noncompliant: { label: 'Not compliant', hint: 'Numbers that fail an ENG-PRT-001 rule.', list: st.codes ? live.filter((p) => p.new_pn && !validation(p.new_pn).ok) : [], issue: (p) => validation(p.new_pn).issues.filter((i) => i.level === 'error').map((i) => i.msg).join('; ') },
      shared: { label: 'Shared numbers', hint: 'Two or more old numbers map to one new number — confirm it is truly the same part.', list: live.filter((p) => p.new_pn && (st.byNew.get(p.new_pn.toUpperCase()) || []).filter((x) => x.status !== 'Unchanged').length > 1).sort((a, b) => a.new_pn.localeCompare(b.new_pn)), issue: (p) => 'Also: ' + st.byNew.get(p.new_pn.toUpperCase()).filter((x) => x.id !== p.id).map((x) => x.old_pn).join(', ') },
      notes: { label: 'Has notes', hint: 'Parts someone has left a note on.', list: st.parts.filter((p) => st.noteCount.get(p.id)), issue: (p) => st.noteCount.get(p.id) + ' note(s)' },
    };
    return sets;
  }
  function viewWorklist(main) {
    main.appendChild(h('h1', null, 'Worklist'));
    main.appendChild(h('p', { class: 'sub' }, 'Everything still open in the catalogue. Open a part to add a note or request its fix.'));
    const sets = worklistSets();
    const tiles = h('div', { class: 'row', style: 'margin-bottom:14px' });
    const body = h('div');
    ap(main, tiles, body);
    const draw = () => {
      tiles.innerHTML = ''; body.innerHTML = '';
      Object.entries(sets).forEach(([k, s]) => tiles.appendChild(h('div', { class: 'stat' + (st.worklist === k ? ' on' : ''), onclick: () => { st.worklist = k; draw(); } }, h('b', null, s.list.length.toLocaleString()), h('span', null, s.label))));
      if (st.openReq) tiles.appendChild(h('a', { class: 'stat', href: '#/requests', style: 'text-decoration:none;color:inherit' }, h('b', null, st.openReq), h('span', null, 'Open requests')));
      const s = sets[st.worklist];
      body.appendChild(h('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:8px' }, h('span', { class: 'muted' }, s.hint),
        h('button', { class: 'btn small', onclick: () => download('worklist_' + st.worklist + '_' + today() + '.csv', toCSV(s.list, ['old_pn', 'new_pn', 'description', 'status', { label: 'Issue', get: s.issue }])) }, 'Download this list')));
      body.appendChild(s.list.length ? partTable(s.list, [], { label: 'Issue', get: s.issue }) : h('div', { class: 'card empty' }, 'Nothing in this list. ✓'));
    };
    draw();
  }

  // ---------------------------------------------------------------- code reference
  const CODE_TABS = [
    ['families_a', 'A.1 Motor families', ['code', 'name']], ['sizes', 'A.2 Sizes', ['code', 'name']], ['kits', 'A.3 Kits', ['code', 'name', 'use']],
    ['part_ids', 'A.4 Part IDs', ['code', 'name', 'kits']], ['materials', 'A.5 Materials', ['code', 'name']], ['elec', 'A.6 Volt / pole', ['code', 'name']],
    ['families_b', 'A.7 Families (B)', ['code', 'name', 'notes']], ['types', 'A.8 Types', ['code', 'name']], ['size_guide', 'Size field guide', ['cls', 'holds', 'example']],
    ['dim_rules', 'Dimension tokens', ['app', 'enc', 'ex']], ['assembly_rules', 'Assemblies', ['cls', 'spec', 'rule']], ['thrust_rules', 'Thrust / boiler', ['comp', 'pid', 'rule']],
    ['suffixes', 'Suffixes', ['code', 'name']], ['construction', 'Construction (C)', ['code', 'name']], ['boiler_mfrs', 'Boiler mfrs', ['code', 'name']], ['oring_series', 'O-ring series', ['series', 'range', 'cs']],
  ];
  const COL_LABEL = { code: 'Code', name: 'Meaning', use: 'When to use', kits: 'Kit(s)', notes: 'Notes', cls: 'Item / part class', holds: 'What the field holds', example: 'Example', app: 'Application', enc: 'Encoding', ex: 'Example', spec: 'Spec treatment', rule: 'Rule', comp: 'Component', pid: 'Part ID and kit', series: 'Series', range: 'Dash range', cs: 'Cross section' };
  function viewCodes(main) {
    const C = R.codes;
    main.appendChild(h('h1', null, 'Code Reference'));
    main.appendChild(h('p', { class: 'sub' }, 'Appendix A of ' + ((st.codesRow && st.codesRow.revision) || 'ENG-PRT-001') + '. Codes marked “pending” are in use but waiting for the standard’s next edit.'));
    const tabs = h('div', { class: 'subtabs' });
    const q = h('input', { placeholder: 'Filter this table…', style: 'max-width:320px' });
    const body = h('div');
    let editing = false;
    ap(main, tabs, h('div', { class: 'row', style: 'margin-bottom:10px' }, q, atLeast('admin') ? h('button', { class: 'btn', onclick: () => { editing = !editing; draw(); } }, 'Edit tables') : null), body);
    const draw = () => {
      tabs.innerHTML = ''; body.innerHTML = '';
      CODE_TABS.forEach(([k, label]) => tabs.appendChild(h('button', { class: st.codesTab === k ? 'on' : '', onclick: () => { st.codesTab = k; draw(); } }, label + ' (' + (C[k] || []).length + ')')));
      const [key, , cols] = CODE_TABS.find((t) => t[0] === st.codesTab);
      const term = q.value.trim().toLowerCase();
      const rows = (C[key] || []).map((r, i) => [r, i]).filter(([r]) => !term || cols.some((c) => String(r[c] || '').toLowerCase().includes(term)));
      if (editing) {
        body.appendChild(h('div', { class: 'card', style: 'border-color:var(--warn)' }, 'Editing code tables changes what the Builder and Validator accept. Only change them to match an approved revision of ENG-PRT-001. ',
          h('div', { class: 'row', style: 'margin-top:8px' }, h('label', { class: 'f grow' }, 'Standard revision label', h('input', { id: 'revlabel', value: (st.codesRow && st.codesRow.revision) || 'ENG-PRT-001 Rev A' })),
            h('button', { class: 'btn', onclick: () => { C[key].push(Object.fromEntries(cols.map((c) => [c, '']))); draw(); } }, 'Add row'),
            h('button', { class: 'btn primary', onclick: async () => {
              C[key] = C[key].filter((r) => cols.some((c) => String(r[c] || '').trim()));
              const rev = $('#revlabel').value.trim();
              await guard(() => api.saveCodes(C, rev), 'Code tables saved');
              st.codesRow = Object.assign({}, st.codesRow, { revision: rev, codes: C }); R.load(C); st.validCache.clear(); editing = false; draw();
            } }, 'Save all tables'))));
      }
      body.appendChild(h('div', { class: 'tablewrap' }, h('table', { class: 't' },
        h('thead', null, h('tr', null, cols.map((c) => h('th', null, COL_LABEL[c] || c)), editing ? h('th', null, '') : null)),
        h('tbody', null, rows.map(([r, i]) => h('tr', null,
          cols.map((c, ci) => h('td', { class: ci === 0 && ['code'].includes(c) ? 'pn new' : '' }, editing ? h('input', { value: r[c] || '', oninput: (e) => (C[key][i][c] = e.target.value) }) : [String(r[c] || ''), ci === 1 && r.pending ? h('span', { class: 'st Pending', style: 'margin-left:6px' }, 'pending') : null])),
          editing ? h('td', null, h('button', { class: 'btn small danger', onclick: () => { C[key].splice(i, 1); draw(); } }, '✕')) : null))))));
    };
    q.addEventListener('input', draw);
    draw();
  }

  // ---------------------------------------------------------------- exports
  function viewExports(main) {
    main.appendChild(h('h1', null, 'Exports'));
    main.appendChild(h('p', { class: 'sub' }, 'Downloads open in Excel. Every export reflects the catalogue as of right now.'));
    const since = h('input', { type: 'date', value: new Date(Date.now() - 30 * 864e5).toISOString().slice(0, 10), style: 'width:auto' });
    const company = cfg.COMPANY || 'SSE';
    const sorted = () => st.parts.slice().sort((a, b) => (a.old_pn || a.new_pn).localeCompare(b.old_pn || b.new_pn, undefined, { sensitivity: 'base' }));
    const changed = () => { const iso = new Date(since.value + 'T00:00:00').toISOString(); return st.parts.filter((p) => (p.updated_at || '') >= iso || (p.created_at || '') >= iso); };
    const item = (title, text, btnLabel, fn) => h('div', { class: 'card row', style: 'align-items:center' }, h('div', { class: 'grow' }, h('b', null, title), h('div', { class: 'small muted' }, text)), h('button', { class: 'btn primary', onclick: fn }, btnLabel));
    ap(main, 
      item('Full catalogue', 'Every part: old number, new number, description, status. Sorted by old number.', 'Download CSV', () => download('SunStar_Part_Catalogue_' + today() + '.csv', toCSV(sorted(), [{ label: 'Old Part Number', get: (p) => p.old_pn }, { label: 'New Part Number', get: (p) => p.new_pn }, { label: 'Description', get: (p) => p.description }, { label: 'Status', get: (p) => p.status }]))),
      item('Cross-reference only', 'Old → new pairs for converted and unchanged parts (no excluded or pending rows). Good for the shop floor.', 'Download CSV', () => download('SunStar_Cross_Reference_' + today() + '.csv', toCSV(sorted().filter((p) => p.old_pn && ['Converted', 'Unchanged'].includes(p.status)), [{ label: 'Old Part Number', get: (p) => p.old_pn }, { label: 'New Part Number', get: (p) => p.new_pn }, { label: 'Description', get: (p) => p.description }]))),
      h('div', { class: 'card' }, h('div', { class: 'row', style: 'align-items:center' }, h('b', null, 'Changes since '), since), h('div', { class: 'row', style: 'margin-top:10px' },
        h('button', { class: 'btn', onclick: () => { const rows = changed(); if (!rows.length) return toast('No changes since then', true); download('SunStar_Changes_since_' + since.value + '.csv', toCSV(rows, [{ label: 'Old Part Number', get: (p) => p.old_pn }, { label: 'New Part Number', get: (p) => p.new_pn }, { label: 'Description', get: (p) => p.description }, { label: 'Status', get: (p) => p.status }, { label: 'Changed', get: (p) => (p.updated_at || '').slice(0, 10) }])); } }, 'Recent additions & changes'),
        h('button', { class: 'btn', onclick: () => { const rows = changed().filter((p) => p.new_pn && ['Converted', 'New'].includes(p.status)); if (!rows.length) return toast('No new numbers since then', true); download('Epicor_Part_Upload_' + since.value + '.csv', toCSV(rows, [{ label: 'Company', get: () => company }, { label: 'PartNum', get: (p) => p.new_pn }, { label: 'PartDescription', get: (p) => p.description }, { label: 'LegacyPartNum', get: (p) => p.old_pn || '' }])); } }, 'Epicor part upload (DMT)')),
        h('p', { class: 'small muted' }, 'The Epicor file has Company, PartNum and PartDescription, plus the legacy number for reference. Add the other DMT columns you need (TypeCode, IUM, ClassID…) before loading, or tell me the template and I’ll add them.')),
      item('Worklist', 'Pending, UNK, non-compliant and shared numbers in one sheet with the issue for each.', 'Download CSV', () => {
        const sets = worklistSets(); const rows = [];
        Object.values(sets).forEach((s) => s.list.forEach((p) => rows.push({ p, list: s.label, issue: s.issue(p) })));
        download('SunStar_Worklist_' + today() + '.csv', toCSV(rows, [{ label: 'List', get: (r) => r.list }, { label: 'Old Part Number', get: (r) => r.p.old_pn }, { label: 'New Part Number', get: (r) => r.p.new_pn }, { label: 'Description', get: (r) => r.p.description }, { label: 'Issue', get: (r) => r.issue }]));
      }),
      st.codes ? item('Standard code tables', 'Appendix A as a JSON file — a backup, and what you import if you ever rebuild the database.', 'Download JSON', () => download('standard_codes_' + today() + '.json', JSON.stringify(R.codes, null, 1), 'application/json')) : null);
  }

  // ---------------------------------------------------------------- admin
  function viewAdmin(main) {
    main.appendChild(h('h1', null, 'Admin'));
    const tabs = h('div', { class: 'subtabs' }); const body = h('div');
    ap(main, tabs, body);
    const T = [['users', 'Users & roles'], ['import', 'Import data'], ['audit', 'Activity log']];
    const draw = () => {
      tabs.innerHTML = ''; body.innerHTML = '';
      T.forEach(([k, label]) => tabs.appendChild(h('button', { class: st.adminTab === k ? 'on' : '', onclick: () => { st.adminTab = k; draw(); } }, label)));
      ({ users: adminUsers, import: adminImport, audit: adminAudit })[st.adminTab](body);
    };
    draw();
  }
  async function adminUsers(body) {
    body.appendChild(h('div', { class: 'card small' }, h('b', null, 'To add someone: '), 'Supabase dashboard → Authentication → Users → Add user → Create new user (tick “Auto Confirm User”), give them a temporary password, and send them the portal link. They appear below as ', h('b', null, 'pending'), ' — pick their role here. They can change their password under Account.',
      h('dl', { class: 'kv', style: 'margin-top:10px' }, window.PortalApi.ROLES.map((r) => [h('dt', null, r), h('dd', null, roleBlurb(r))]))));
    const wrap = h('div', null, h('div', { class: 'loading' }, 'Loading…')); body.appendChild(wrap);
    const list = await api.profiles();
    wrap.innerHTML = '';
    wrap.appendChild(h('div', { class: 'tablewrap' }, h('table', { class: 't' }, h('thead', null, h('tr', null, ['Email', 'Name', 'Role', 'Since'].map((x) => h('th', null, x)))),
      h('tbody', null, list.map((u) => h('tr', null, h('td', null, u.email), h('td', null, u.full_name || ''),
        h('td', null, h('select', { style: 'width:auto', onchange: async (e) => { try { await guard(() => api.setRole(u.id, e.target.value), u.email + ' is now ' + e.target.value); } catch (err) { e.target.value = u.role; return; } u.role = e.target.value; if (u.id === st.me.id) { st.me.role = u.role; render(); } } },
          window.PortalApi.ROLES.map((r) => h('option', { value: r, selected: r === u.role }, r)))),
        h('td', { class: 'small muted' }, fmtDate(u.created_at))))))));
  }
  function adminImport(body) {
    // standard codes
    const codesFile = h('input', { type: 'file', accept: '.json,application/json' });
    const rev = h('input', { value: (st.codesRow && st.codesRow.revision) || 'ENG-PRT-001 Rev A' });
    body.appendChild(h('div', { class: 'card stack' }, h('h2', { style: 'margin-top:0' }, '1. Standard code tables'), h('p', { class: 'small muted' }, 'Upload standard_codes.json (Appendix A of ENG-PRT-001). Currently: ' + (st.codes ? 'loaded — ' + ((st.codesRow && st.codesRow.revision) || '') : 'not loaded') + '.'),
      h('div', { class: 'row' }, h('label', { class: 'f grow' }, 'File', codesFile), h('label', { class: 'f grow' }, 'Revision label', rev),
        h('button', { class: 'btn primary', onclick: async () => {
          const f = codesFile.files[0]; if (!f) return toast('Choose the JSON file', true);
          let codes; try { codes = JSON.parse(await f.text()); } catch (e) { return toast('That file is not valid JSON', true); }
          if (!codes.part_ids || !codes.materials || !codes.types) return toast('That does not look like the standard code file', true);
          await guard(() => api.saveCodes(codes, rev.value.trim()), 'Code tables loaded');
          st.loaded = false; render();
        } }, 'Load code tables'))));
    // parts
    const file = h('input', { type: 'file', accept: '.csv,text/csv' });
    const preview = h('div');
    const mode = h('select', { style: 'width:auto' }, h('option', { value: 'append' }, 'Add to the catalogue'), h('option', { value: 'replace' }, 'Replace the whole catalogue'));
    let rows = null;
    file.addEventListener('change', async () => {
      preview.innerHTML = ''; rows = null;
      const f = file.files[0]; if (!f) return;
      const data = parseCSV(await f.text());
      const head = data[0].map((x) => x.trim().toLowerCase().replace(/\s+/g, '_'));
      const alias = { old_part_number: 'old_pn', partnum: 'old_pn', new_part_number: 'new_pn', proposedpartnum: 'new_pn', partdescription: 'description', conversionstatus: 'status' };
      const idx = (k) => head.findIndex((x) => (alias[x] || x) === k);
      const iO = idx('old_pn'), iN = idx('new_pn'), iD = idx('description'), iS = idx('status'), iC = idx('convention'), iT = idx('notes');
      if (iN < 0 && iO < 0) { preview.appendChild(h('p', { style: 'color:var(--bad)' }, 'The first row needs column names: old_pn, new_pn, description, status (convention and notes optional).')); return; }
      const okStatus = ['Converted', 'Unchanged', 'Excluded', 'Pending', 'New'];
      rows = data.slice(1).map((r) => {
        const g = (i) => (i >= 0 ? (r[i] || '').trim() : '');
        let s = g(iS); if (!okStatus.includes(s)) s = g(iN) ? 'Converted' : 'Pending';
        let n = g(iN); if (n === '—' || /^pending$/i.test(n)) n = '';
        return { old_pn: g(iO), new_pn: n, description: g(iD), status: s, convention: g(iC), notes: g(iT) };
      }).filter((r) => r.old_pn || r.new_pn);
      const cnt = {}; rows.forEach((r) => (cnt[r.status] = (cnt[r.status] || 0) + 1));
      const dupOld = rows.length - new Set(rows.filter((r) => r.old_pn).map((r) => r.old_pn.toUpperCase())).size - rows.filter((r) => !r.old_pn).length;
      const already = rows.filter((r) => r.old_pn && st.byOld.has(r.old_pn.toUpperCase())).length;
      ap(preview, h('p', null, h('b', null, rows.length.toLocaleString() + ' rows read. '), Object.entries(cnt).map(([k, v]) => k + ' ' + v).join(' · ')),
        dupOld > 0 ? h('p', { style: 'color:var(--bad)' }, dupOld + ' old numbers appear twice in the file — fix those first.') : null,
        already && mode.value === 'append' ? h('p', { style: 'color:var(--warn)' }, already + ' old numbers are already in the catalogue; adding would fail. Use “Replace” or remove them.') : null,
        partTable(rows.slice(0, 5).map((r, i) => Object.assign({ id: -i }, r))));
    });
    body.appendChild(h('div', { class: 'card stack' }, h('h2', { style: 'margin-top:0' }, '2. Parts list'),
      h('p', { class: 'small muted' }, 'CSV with columns old_pn, new_pn, description, status (Converted, Unchanged, Excluded, Pending or New), and optionally convention and notes. parts_seed.csv from the setup folder is already in this format. The catalogue currently holds ' + st.parts.length.toLocaleString() + ' parts.'),
      h('div', { class: 'row' }, h('label', { class: 'f grow' }, 'File', file), h('label', { class: 'f' }, 'Mode', mode),
        h('button', { class: 'btn primary', onclick: async () => {
          if (!rows || !rows.length) return toast('Choose a CSV file first', true);
          const replace = mode.value === 'replace';
          if (replace && st.parts.length && !confirm('Replace all ' + st.parts.length.toLocaleString() + ' parts with ' + rows.length.toLocaleString() + ' from the file? Notes on removed parts are deleted too.')) return;
          const n = await guard(() => api.importParts(rows, replace, (k) => toast(k.toLocaleString() + ' imported…')), 'Import finished');
          toast(n.toLocaleString() + ' parts imported'); st.loaded = false; location.hash = '#/search'; render();
        } }, 'Import')), preview));
  }
  async function adminAudit(body) {
    const wrap = h('div', null, h('div', { class: 'loading' }, 'Loading…')); body.appendChild(wrap);
    const rows = await api.audit(300);
    wrap.innerHTML = '';
    wrap.appendChild(h('div', { class: 'tablewrap' }, h('table', { class: 't' }, h('thead', null, h('tr', null, ['When', 'Who', 'Action', 'Part', 'Detail'].map((x) => h('th', null, x)))),
      h('tbody', null, rows.map((a) => h('tr', { class: a.part_id ? 'click' : '', onclick: a.part_id ? () => (location.hash = '#/part/' + a.part_id) : null },
        h('td', { class: 'small' }, fmtDate(a.at)), h('td', null, a.actor_email || ''), h('td', null, a.action + (a.request_id ? ' (req #' + a.request_id + ')' : '')),
        h('td', { class: 'pn' }, (a.old_pn || '') + (a.new_pn ? ' → ' + a.new_pn : '')),
        h('td', { class: 'small muted' }, a.part_id ? diffLine(a.before, a.after) : a.after ? JSON.stringify(a.after) : '')))))));
  }

  // ---------------------------------------------------------------- go
  document.addEventListener('keydown', (e) => {
    if (e.key === '/' && !/input|textarea|select/i.test(document.activeElement.tagName)) { e.preventDefault(); location.hash = '#/search'; setTimeout(() => { const s = $('.searchbox'); if (s) s.focus(); }, 50); }
  });
  render();
})();
