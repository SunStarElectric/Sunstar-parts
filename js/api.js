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
      // ETO lookup (§9.5)
      etoOptions: async () => ok(await sb.from('eto_options').select('*').order('sort').order('code')),
      saveEtoOption: async (row) => ok(await sb.from('eto_options').upsert(Object.assign({}, row, { updated_at: new Date().toISOString() })).select()),
      deleteEtoOption: async (code) => ok(await sb.from('eto_options').delete().eq('code', code)),
      etoNumbers: async () => {
        const all = [];
        for (let from = 0; ; from += 1000) { const rows = ok(await sb.from('eto_numbers').select('*').order('id').range(from, from + 999)); all.push(...rows); if (rows.length < 1000) break; }
        return all;
      },
      etoUsage: async () => ok(await sb.from('eto_usage').select('*').order('order_date', { ascending: false }).limit(10000)),
      etoReviews: async () => ok(await sb.from('eto_reviews').select('*').order('at', { ascending: false }).limit(5000)),
      etoIssue: async (q) => ok(await sb.rpc('eto_issue', { p_base: q.base, p_options: q.options, p_description: q.description, p_sales_order: q.sales_order || null, p_customer: q.customer || null, p_order_date: q.order_date || null, p_override: !!q.override })),
      etoLogUsage: async (id, q) => ok(await sb.rpc('eto_log_usage', { p_eto: id, p_sales_order: q.sales_order || '', p_customer: q.customer || '', p_order_date: q.order_date || null })),
      etoRelease: async (id, note) => ok(await sb.rpc('eto_release_method', { p_eto: id, p_note: note || null })),
      etoUpdate: async (id, f) => ok(await sb.rpc('eto_update', { p_eto: id, p_description: f.description || '', p_notes: f.notes == null ? null : f.notes, p_status: f.status || null })),
      etoReview: async (id, f) => ok(await sb.rpc('eto_review', { p_eto: id, p_decision: f.decision, p_note: f.note || '', p_catalog_pn: f.catalog_pn || null, p_catalog_desc: f.catalog_desc || null })),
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
    // ETO option list — same seed as update_2026-12-31.sql
    const ETO_SEED = [
      { code: 'LL', label: 'Long leads', desc_template: 'LONG LEADS {length_ft}FT #{awg} AWG{artesian? ARTESIAN}', params: [{ key: 'length_ft', label: 'Lead length', type: 'number', unit: 'ft', step: 5 }, { key: 'awg', label: 'Conductor size (AWG)', type: 'select', options: ['14', '12', '10', '8', '6', '4', '2', '1', '1/0', '2/0', '3/0', '4/0'] }, { key: 'artesian', label: 'Artesian', type: 'bool', required: false }], frames: ['06', '08', '10', '12', '14'], review_only: false, active: true, sort: 10 },
      { code: 'HD', label: 'Heat detector', desc_template: 'HEAT DET {rtd_count} RTD {cable_ft}FT', params: [{ key: 'rtd_count', label: 'RTD count', type: 'int', step: 1 }, { key: 'cable_ft', label: 'Sensor cable length', type: 'number', unit: 'ft', step: 5 }], frames: ['06', '08', '10', '12', '14', '16', '17', '18', '20'], review_only: false, active: true, sort: 20 },
      { code: 'WYD', label: 'Wye-delta conversion', desc_template: 'WYE-DELTA', params: [], frames: ['08', '10', '12', '14'], review_only: false, active: true, sort: 30 },
      { code: 'SMS', label: 'Single mechanical seal conversion', desc_template: 'SINGLE MECH SEAL', params: [], frames: ['06', '10'], review_only: false, active: true, sort: 40 },
      { code: 'SSW', label: '316SS stator wrap', desc_template: '316SS STATOR WRAP', params: [], frames: ['10', '12'], review_only: false, active: true, sort: 50 },
      { code: 'CUSS', label: 'Copper/bronze to stainless', desc_template: 'CU/BRZ TO STAINLESS', params: [], frames: ['12', '14'], review_only: false, active: true, sort: 60 },
      { code: 'THR', label: 'Thrust modification', desc_template: 'THRUST MOD {down_lb}LB DOWN {up_lb}LB UP', params: [{ key: 'down_lb', label: 'Downthrust', type: 'number', unit: 'lb', step: 100 }, { key: 'up_lb', label: 'Upthrust', type: 'number', unit: 'lb', step: 100 }], frames: ['12'], review_only: false, active: true, sort: 70 },
      { code: 'NSF', label: 'NSF/ANSI 61 coating', desc_template: 'NSF61 COATING', params: [], frames: null, review_only: true, active: true, sort: 80 },
      { code: 'CTE', label: 'Coal tar epoxy', desc_template: 'COAL TAR EPOXY', params: [], frames: null, review_only: true, active: true, sort: 81 },
      { code: 'UPT', label: 'Upthrust-only bearing', desc_template: 'UPTHRUST ONLY', params: [], frames: null, review_only: true, active: true, sort: 82 },
      { code: 'NAB', label: 'NiAlBrz components', desc_template: 'NIALBRZ', params: [], frames: null, review_only: true, active: true, sort: 83 },
      { code: 'NCR', label: 'Non-catalog rating (voltage or Hz only)', desc_template: 'NON-CATALOG RATING', params: [], frames: null, review_only: false, active: true, sort: 90 },
    ];
    if (!db.eto) {
      db.eto = { options: JSON.parse(JSON.stringify(ETO_SEED)), numbers: [], usage: [], reviews: [] };
      [['M12-150360-4602', '253-150342120229'], ['M12-150360-4604', '253-150344120229']].forEach(([base, legacy]) => {
        const p = (window.DEMO_SEED && window.DEMO_SEED.parts || []).find((x) => x.new_pn === base + '-X001');
        db.eto.numbers.push({ id: db.seq++, base_pn: base, seq: 1, full_pn: base + '-X001', option_set: [{ code: 'SMS', params: {} }], option_hash: '', description: p ? p.description : base, status: 'method_released', catalog_pn: null, notes: 'Loaded from legacy number ' + legacy + ' (was ' + base + '-ETO). Built before the ETO lookup; method assumed released.', requested_at: new Date().toISOString(), method_released_at: new Date().toISOString() });
      });
    }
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
      etoOptions: async () => clone(db.eto.options.slice().sort((a, b) => a.sort - b.sort || (a.code < b.code ? -1 : 1))),
      saveEtoOption: async (row) => { need('admin'); const i = db.eto.options.findIndex((o) => o.code === row.code); if (i >= 0) db.eto.options[i] = clone(row); else db.eto.options.push(clone(row)); save(); return [row]; },
      deleteEtoOption: async (code) => { need('admin'); db.eto.options = db.eto.options.filter((o) => o.code !== code); save(); },
      etoNumbers: async () => clone(db.eto.numbers),
      etoUsage: async () => clone(db.eto.usage),
      etoReviews: async () => clone(db.eto.reviews),
      etoIssue: async (q) => {
        const m = need('contributor'); const eng = window.PortalApi.can(m.role, 'approver');
        const R = window.Rules; const base = (q.base || '').trim().toUpperCase();
        const v = R.validate(base), p = R.parseC(base);
        if (!p || v.convention !== 'C' || p.eto || p.suffix) throw new Error('Enter a valid base number (no ETO sequence or suffix)');
        if (!v.ok) throw new Error(v.issues.filter((i) => i.level === 'error').map((i) => i.msg).join('; '));
        const set = R.eto.normalize(q.options, db.eto.options);
        if (!set.length) throw new Error('Pick at least one option or change — with none, this is the catalog motor itself');
        set.forEach((o) => {
          const d = db.eto.options.find((x) => x.code === o.code);
          if (!d.active && !(eng && q.override)) throw new Error('Option ' + d.label + ' is no longer offered');
          if (d.review_only && !(eng && q.override)) throw new Error(d.label + ' needs Engineering review first — ask Engineering to issue this ETO');
          if (d.frames && !d.frames.includes(p.size) && !(eng && q.override)) throw new Error(d.label + ' is not offered on ' + +p.size + ' inch frames — ask Engineering');
        });
        const key = R.eto.key(set);
        let e = db.eto.numbers.find((x) => x.base_pn === base && R.eto.key(x.option_set) === key), created = false;
        if (!e) {
          const nxt = Math.max(0, ...db.eto.numbers.filter((x) => x.base_pn === base).map((x) => x.seq)) + 1;
          if (nxt > 999) throw new Error('All 999 ETO sequences are used for ' + base + ' — route to Engineering');
          e = { id: id(), base_pn: base, seq: nxt, full_pn: base + '-X' + String(nxt).padStart(3, '0'), option_set: set, option_hash: key, description: (q.description || base).trim(), status: 'issued', catalog_pn: null, notes: null, requested_by: m.id, requested_by_email: m.email, requested_at: now() };
          db.eto.numbers.push(e); created = true;
        }
        if (e.status !== 'cataloged' && ((q.sales_order || '').trim() || (q.customer || '').trim())) db.eto.usage.unshift({ id: id(), eto_id: e.id, sales_order: (q.sales_order || '').trim() || null, customer: (q.customer || '').trim() || null, order_date: q.order_date || now().slice(0, 10), entered_by: m.id, entered_by_email: m.email, entered_at: now() });
        save();
        return { id: e.id, full_pn: e.full_pn, status: e.status, catalog_pn: e.catalog_pn, description: e.description, created };
      },
      etoLogUsage: async (eid, q) => {
        const m = need('contributor'); const e = db.eto.numbers.find((x) => x.id === eid);
        if (!(q.sales_order || '').trim() && !(q.customer || '').trim()) throw new Error('Enter the sales order or the customer');
        if (!e || !['issued', 'method_released'].includes(e.status)) throw new Error('That ETO is not active');
        db.eto.usage.unshift({ id: id(), eto_id: eid, sales_order: (q.sales_order || '').trim() || null, customer: (q.customer || '').trim() || null, order_date: q.order_date || now().slice(0, 10), entered_by: m.id, entered_by_email: m.email, entered_at: now() }); save();
      },
      etoRelease: async (eid, note) => {
        const m = need('approver'); const e = db.eto.numbers.find((x) => x.id === eid && x.status === 'issued');
        if (!e) throw new Error('That ETO is not waiting for a method');
        Object.assign(e, { status: 'method_released', method_released_by: m.id, method_released_by_email: m.email, method_released_at: now() });
        if (note && note.trim()) e.notes = [e.notes, now().slice(0, 10) + ' method: ' + note.trim()].filter(Boolean).join('\n');
        save();
      },
      etoUpdate: async (eid, f) => {
        need('approver'); const e = db.eto.numbers.find((x) => x.id === eid); if (!e) throw new Error('ETO not found');
        if (f.status && !['issued', 'method_released', 'inactive'].includes(f.status)) throw new Error('Use the catalog review to mark an ETO cataloged');
        if ((f.description || '').trim()) e.description = f.description.trim();
        if (f.notes != null) e.notes = f.notes; if (f.status) e.status = f.status; save();
      },
      etoReview: async (eid, f) => {
        const m = need('approver'); const e = db.eto.numbers.find((x) => x.id === eid); if (!e) throw new Error('ETO not found');
        if (f.decision === 'reject') {
          if (!(f.note || '').trim()) throw new Error('Give a reason for not cataloging it');
          db.eto.reviews.unshift({ id: id(), eto_id: eid, decision: 'reject', by_user: m.id, by_email: m.email, at: now(), note: f.note }); save(); return null;
        }
        const cat = (f.catalog_pn || '').trim().toUpperCase();
        if (e.status === 'cataloged') throw new Error('Already cataloged as ' + e.catalog_pn);
        if (!cat || /-X\d{3}/.test(cat)) throw new Error('Enter the catalog number without the ETO sequence');
        if (db.parts.some((p) => (p.new_pn || '').toUpperCase() === cat && ['Converted', 'New', 'Pending'].includes(p.status)) || db.requests.some((r) => (r.new_pn || '').toUpperCase() === cat && ['submitted', 'changes_requested'].includes(r.state))) throw new Error(cat + ' already identifies another build — add a Construction Code for the difference (§11)');
        const r = { id: id(), kind: 'new', new_pn: cat, description: (f.catalog_desc || '').trim() || e.description, justification: 'Catalog acceptance of ' + e.full_pn + ((f.note || '').trim() ? ' — ' + f.note.trim() : ''), batch: 'ETO catalog acceptance', state: 'submitted', submitted_by: m.id, submitted_by_email: m.email, submitted_at: now() };
        db.requests.unshift(r);
        Object.assign(e, { status: 'cataloged', catalog_pn: cat, cataloged_by: m.id, cataloged_by_email: m.email, cataloged_at: now() });
        db.eto.reviews.unshift({ id: id(), eto_id: eid, decision: 'accept', by_user: m.id, by_email: m.email, at: now(), note: f.note || null, catalog_pn: cat, request_id: r.id });
        save(); return r.id;
      },
    };
  }

  window.PortalApi = { create: () => (cfg.SUPABASE_URL && cfg.SUPABASE_ANON_KEY && !cfg.DEMO ? SupabaseApi() : DemoApi()), ROLES, can };
})();
