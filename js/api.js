/* Data layer. SupabaseApi talks to the real database (row-level security
   decides what each person may read or change). DemoApi keeps everything in
   this browser only, for trying the portal before the database is set up. */
(function () {
  'use strict';
  const cfg = window.PORTAL_CONFIG || {};
  const ROLES = ['pending', 'viewer', 'contributor', 'approver', 'admin'];
  const can = (role, min) => ROLES.indexOf(role) >= ROLES.indexOf(min);
  const PART_COLS = 'id,old_pn,new_pn,description,status,convention,notes,created_at,updated_at';

  function SupabaseApi() {
    const sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_ANON_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    });
    const ok = ({ data, error }) => { if (error) throw new Error(error.message); return data; };
    return {
      mode: 'live',
      onAuth: (cb) => sb.auth.onAuthStateChange((event, session) => cb(event, session)),
      session: async () => (await sb.auth.getSession()).data.session,
      signIn: async (email, password) => ok(await sb.auth.signInWithPassword({ email, password })),
      signOut: async () => { await sb.auth.signOut(); },
      resetPassword: async (email) => ok(await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname })),
      updatePassword: async (password) => ok(await sb.auth.updateUser({ password })),
      me: async () => {
        const s = (await sb.auth.getSession()).data.session;
        if (!s) return null;
        const rows = ok(await sb.from('profiles').select('*').eq('id', s.user.id));
        return rows[0] || { id: s.user.id, email: s.user.email, role: 'pending' };
      },
      loadCodes: async () => { const r = ok(await sb.from('standard_codes').select('*').eq('id', 1)); return r[0] || null; },
      saveCodes: async (codes, revision) => ok(await sb.from('standard_codes').upsert({ id: 1, codes, revision, updated_at: new Date().toISOString() })),
      loadParts: async (onProgress) => {
        const all = [];
        for (let from = 0; ; from += 1000) {
          const rows = ok(await sb.from('parts').select(PART_COLS).order('id').range(from, from + 999));
          all.push(...rows);
          if (onProgress) onProgress(all.length);
          if (rows.length < 1000) break;
        }
        return all;
      },
      noteCounts: async () => ok(await sb.from('part_notes').select('part_id')),
      notes: async (partId) => ok(await sb.from('part_notes').select('*').eq('part_id', partId).order('created_at')),
      addNote: async (partId, note) => ok(await sb.from('part_notes').insert({ part_id: partId, note }).select()),
      deleteNote: async (id) => ok(await sb.from('part_notes').delete().eq('id', id)),
      history: async (partId) => ok(await sb.from('audit_log').select('*').eq('part_id', partId).order('at', { ascending: false })),
      audit: async (limit) => ok(await sb.from('audit_log').select('*').order('at', { ascending: false }).limit(limit || 200)),
      changesSince: async (iso) => ok(await sb.from('parts').select(PART_COLS).gte('updated_at', iso).order('updated_at', { ascending: false })),
      submitRequest: async (r) => {
        const list = Array.isArray(r) ? r : [r]; const out = [];
        for (let i = 0; i < list.length; i += 500) out.push(...ok(await sb.from('requests').insert(list.slice(i, i + 500)).select()));
        return out;
      },
      requests: async (state) => {
        let q = sb.from('requests').select('*').order('submitted_at', { ascending: false }).limit(500);
        if (state) q = q.eq('state', state);
        return ok(await q);
      },
      approve: async (id, note, shared) => ok(await sb.rpc('approve_request', { p_id: id, p_note: note || null, p_allow_shared: !!shared })),
      reject: async (id, note) => ok(await sb.rpc('reject_request', { p_id: id, p_note: note })),
      withdraw: async (id) => ok(await sb.rpc('withdraw_request', { p_id: id })),
      requestChanges: async (id, note) => ok(await sb.rpc('request_changes', { p_id: id, p_note: note })),
      resubmit: async (id, f) => ok(await sb.rpc('resubmit_request', { p_id: id, p_old_pn: f.old_pn || '', p_new_pn: f.new_pn || '', p_description: f.description || '', p_justification: f.justification || '' })),
      profiles: async () => ok(await sb.from('profiles').select('*').order('email')),
      setRole: async (id, role) => ok(await sb.rpc('set_role', { p_user: id, p_role: role })),
      importParts: async (rows, replace, onProgress) => {
        let n = 0;
        for (let i = 0; i < rows.length; i += 500) {
          n += ok(await sb.rpc('import_parts', { p_rows: rows.slice(i, i + 500), p_replace: replace && i === 0 }));
          if (onProgress) onProgress(n);
        }
        return n;
      },
      updatePart: async (id, fields) => ok(await sb.from('parts').update(fields).eq('id', id).select()),
      deletePart: async (id) => ok(await sb.from('parts').delete().eq('id', id)),
    };
  }

  // ---------------- Demo (this browser only) ----------------
  function DemoApi() {
    const KEY = 'sse-portal-demo-v1';
    const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || null; } catch (e) { return null; } };
    let db = load() || { parts: [], requests: [], notes: [], audit: [], codes: null, profiles: [
      { id: 'u-admin', email: 'admin@demo', full_name: 'Demo Admin', role: 'admin' },
      { id: 'u-approver', email: 'approver@demo', full_name: 'Demo Approver', role: 'approver' },
      { id: 'u-contrib', email: 'contributor@demo', full_name: 'Demo Contributor', role: 'contributor' },
      { id: 'u-viewer', email: 'viewer@demo', full_name: 'Demo Viewer', role: 'viewer' },
    ], seq: 1, user: null };
    // Single-file demo: preload the code tables and catalogue on first open
    if (!db.codes && window.DEMO_SEED) {
      const t = new Date().toISOString();
      db.codes = { id: 1, codes: window.DEMO_SEED.codes, revision: 'ENG-PRT-001 Rev A', updated_at: t };
      window.DEMO_SEED.parts.forEach((r) => db.parts.push(Object.assign({ id: db.seq++, created_at: '2026-12-07T00:00:00Z', updated_at: '2026-12-07T00:00:00Z' }, r, { old_pn: r.old_pn || null, convention: r.convention || null, notes: r.notes || null })));
    }
    const save = () => { try { localStorage.setItem(KEY, JSON.stringify(db)); } catch (e) { /* storage full or blocked: keep in memory */ } };
    const id = () => db.seq++;
    const now = () => new Date().toISOString();
    const me = () => db.profiles.find((p) => p.id === db.user) || null;
    const need = (min) => { const m = me(); if (!m || !can(m.role, min)) throw new Error('Your role does not allow this'); return m; };
    const listeners = [];
    const fire = (ev) => listeners.forEach((cb) => cb(ev, db.user ? { user: { id: db.user } } : null));
    const audit = (action, part, before, after, request_id) => {
      const m = me();
      db.audit.unshift({ id: id(), at: now(), actor: m && m.id, actor_email: m && m.email, action, part_id: part && part.id, old_pn: part && part.old_pn, new_pn: part && part.new_pn, before, after, request_id });
    };
    const clone = (x) => JSON.parse(JSON.stringify(x));
    return {
      mode: 'demo',
      onAuth: (cb) => listeners.push(cb),
      session: async () => (db.user ? { user: { id: db.user } } : null),
      signIn: async (email) => {
        const p = db.profiles.find((x) => x.email === email.trim().toLowerCase());
        if (!p) throw new Error('Demo users: admin@demo, approver@demo, contributor@demo, viewer@demo (any password)');
        db.user = p.id; save(); fire('SIGNED_IN');
      },
      signOut: async () => { db.user = null; save(); fire('SIGNED_OUT'); },
      resetPassword: async () => {},
      updatePassword: async () => {},
      me: async () => clone(me()),
      loadCodes: async () => (db.codes ? clone(db.codes) : null),
      saveCodes: async (codes, revision) => { need('admin'); db.codes = { id: 1, codes, revision, updated_at: now() }; audit('codes_update', null, null, { revision }); save(); },
      loadParts: async () => { need('viewer'); return clone(db.parts); },
      noteCounts: async () => db.notes.map((n) => ({ part_id: n.part_id })),
      notes: async (pid) => clone(db.notes.filter((n) => n.part_id === pid)),
      addNote: async (pid, note) => { const m = need('contributor'); db.notes.push({ id: id(), part_id: pid, note, created_by: m.id, author_email: m.email, created_at: now() }); save(); },
      deleteNote: async (nid) => { const m = me(); db.notes = db.notes.filter((n) => !(n.id === nid && (n.created_by === m.id || m.role === 'admin'))); save(); },
      history: async (pid) => clone(db.audit.filter((a) => a.part_id === pid)),
      audit: async (limit) => clone(db.audit.slice(0, limit || 200)),
      changesSince: async (iso) => clone(db.parts.filter((p) => p.updated_at >= iso)),
      submitRequest: async (r) => {
        const m = need('contributor');
        const rows = (Array.isArray(r) ? r : [r]).map((x) => Object.assign({ id: id(), state: 'submitted', submitted_by: m.id, submitted_by_email: m.email, submitted_at: now() }, x));
        rows.slice().reverse().forEach((row) => db.requests.unshift(row)); save(); return clone(rows);
      },
      requests: async (state) => {
        const m = need('viewer');
        return clone(db.requests.filter((r) => (!state || r.state === state) && (r.submitted_by === m.id || can(m.role, 'approver'))));
      },
      approve: async (rid, note, shared) => {
        const m = need('approver');
        const r = db.requests.find((x) => x.id === rid);
        if (!r || r.state !== 'submitted') throw new Error('Request is not open');
        if (r.new_pn && !shared && db.parts.some((p) => p.new_pn.toUpperCase() === r.new_pn.toUpperCase() && ['Converted', 'Pending', 'New'].includes(p.status) && p.id !== r.part_id)) {
          throw new Error('New number ' + r.new_pn + ' already exists in the catalogue (tick "shared number" if two old numbers really are the same part)');
        }
        let part;
        if (r.kind === 'new') {
          if (r.old_pn && db.parts.some((p) => (p.old_pn || '').toUpperCase() === r.old_pn.toUpperCase())) throw new Error('Old number ' + r.old_pn + ' is already in the catalogue — submit a change request instead');
          part = { id: id(), old_pn: r.old_pn || null, new_pn: r.new_pn || '', description: r.description || '', status: r.old_pn ? 'Converted' : 'New', convention: null, notes: null, created_at: now(), updated_at: now() };
          db.parts.push(part); audit('insert', part, null, clone(part), rid);
        } else {
          part = db.parts.find((p) => p.id === r.part_id);
          if (!part) throw new Error('The part for this change request no longer exists');
          const before = clone(part);
          if (r.new_pn != null) part.new_pn = r.new_pn;
          if (r.description != null) part.description = r.description;
          part.status = r.status_value || (r.new_pn != null && part.status === 'Pending' ? 'Converted' : part.status);
          part.updated_at = now(); audit('update', part, before, clone(part), rid);
        }
        Object.assign(r, { state: 'approved', reviewed_by: m.id, reviewed_by_email: m.email, reviewed_at: now(), review_note: note || null, part_id: part.id, history: (r.history || []).concat([{ at: now(), by: m.email, action: 'approved', note: note || null }]) });
        save(); return part.id;
      },
      reject: async (rid, note) => {
        const m = need('approver');
        if (!note || !note.trim()) throw new Error('Give a reason when rejecting');
        const r = db.requests.find((x) => x.id === rid && x.state === 'submitted');
        if (!r) throw new Error('Request is not open');
        Object.assign(r, { state: 'rejected', reviewed_by: m.id, reviewed_by_email: m.email, reviewed_at: now(), review_note: note, history: (r.history || []).concat([{ at: now(), by: m.email, action: 'rejected', note }]) }); save();
      },
      requestChanges: async (rid, note) => {
        const m = need('approver');
        if (!note || !note.trim()) throw new Error('Say what needs changing');
        const r = db.requests.find((x) => x.id === rid && x.state === 'submitted');
        if (!r) throw new Error('Request is not open');
        Object.assign(r, { state: 'changes_requested', reviewed_by: m.id, reviewed_by_email: m.email, reviewed_at: now(), review_note: note, history: (r.history || []).concat([{ at: now(), by: m.email, action: 'changes_requested', note }]) }); save();
      },
      resubmit: async (rid, f) => {
        const m = me(); const r = db.requests.find((x) => x.id === rid && x.submitted_by === m.id && x.state === 'changes_requested');
        if (!r) throw new Error('Only your own requests that were sent back can be resubmitted');
        r.history = (r.history || []).concat([{ at: now(), by: m.email, action: 'resubmitted', before: { old_pn: r.old_pn, new_pn: r.new_pn, description: r.description } }]);
        if (r.kind === 'new') r.old_pn = (f.old_pn || '').trim() || null;
        r.new_pn = (f.new_pn || '').trim() || null; r.description = (f.description || '').trim() || null;
        r.justification = (f.justification || '').trim() || r.justification; r.state = 'submitted'; r.submitted_at = now(); save();
      },
      withdraw: async (rid) => {
        const m = me(); const r = db.requests.find((x) => x.id === rid && x.submitted_by === m.id && ['submitted', 'changes_requested'].includes(x.state));
        if (!r) throw new Error('Only your own open requests can be withdrawn');
        r.state = 'withdrawn'; save();
      },
      profiles: async () => { need('approver'); return clone(db.profiles); },
      setRole: async (uid, role) => {
        need('admin');
        const p = db.profiles.find((x) => x.id === uid);
        if (p.role === 'admin' && role !== 'admin' && db.profiles.filter((x) => x.role === 'admin').length <= 1) throw new Error('There must always be at least one admin');
        p.role = role; audit('set_role', null, null, { user: p.email, role }); save();
      },
      importParts: async (rows, replace, onProgress) => {
        need('admin');
        if (replace) db.parts = [];
        rows.forEach((r) => db.parts.push({ id: id(), old_pn: r.old_pn || null, new_pn: r.new_pn || '', description: r.description || '', status: r.status || 'New', convention: r.convention || null, notes: r.notes || null, created_at: now(), updated_at: now() }));
        audit(replace ? 'import_replace' : 'import', null, null, { rows: rows.length });
        save(); if (onProgress) onProgress(rows.length); return rows.length;
      },
      updatePart: async (pid, fields) => {
        need('admin'); const p = db.parts.find((x) => x.id === pid); const before = clone(p);
        Object.assign(p, fields, { updated_at: now() }); audit('update', p, before, clone(p)); save(); return [clone(p)];
      },
      deletePart: async (pid) => {
        need('admin'); const p = db.parts.find((x) => x.id === pid); db.parts = db.parts.filter((x) => x.id !== pid); audit('delete', p, clone(p), null); save();
      },
    };
  }

  window.PortalApi = { create: () => (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && !cfg.DEMO ? SupabaseApi() : DemoApi()), ROLES, can };
})();
