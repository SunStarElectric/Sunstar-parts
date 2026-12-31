/* ENG-PRT-001 rules engine: validation, field breakdown, number assembly and
   dimension encoding. Code tables come from the database (standard_codes), so
   when the standard is revised an admin updates the tables, not this file. */
(function (root) {
  'use strict';

  let C = null;          // code tables
  let S = {};            // code -> entry lookups

  function load(codes) {
    C = codes;
    const map = (list) => Object.fromEntries((list || []).map((e) => [e.code, e]));
    S = {
      famA: map(C.families_a), sizes: map(C.sizes), kits: map(C.kits),
      pids: map(C.part_ids), mats: map(C.materials), elec: map(C.elec),
      famB: map(C.families_b), types: map(C.types), suffixes: map(C.suffixes),
      cons: map(C.construction), mfrs: map(C.boiler_mfrs), pos: map(C.positions),
    };
  }

  const L = () => (C && C.limits) || { variant_max_len: 4, a_max_variants: 3, b_max_variants: 2, vpn_max: 25, spec_max: 4, epicor_max: 50 };
  const SUFFIX_A = ['BLNK', 'S', 'C', 'R', 'L'];
  const ELEC_FMT = /^(\d{3}[2468]|\d{2}K[2468])$/;
  const LOAD_FMT = /^(\d{4}|\d{2}K)$/;
  const POLE_FMT = /^[2468]P$/;
  const DIM_VAR = /^\d{3}[DHWL]$/;

  // ---------- helpers ----------
  const name = (tbl, code) => (S[tbl] && S[tbl][code] ? S[tbl][code].name : null);
  const pending = (tbl, code) => !!(S[tbl] && S[tbl][code] && S[tbl][code].pending);

  function kitsFor(pid) {
    const e = S.pids[pid];
    if (!e) return { list: [], raw: '' };
    const raw = e.kits || '';
    const list = raw.split(/[ ,/]+/).map((s) => s.trim()).filter((k) => S.kits[k]);
    const any = /parent|any/i.test(raw);
    return { list: any ? [] : list, raw };
  }

  function describeSpec(s) {
    if (S.mats[s]) return 'Material: ' + S.mats[s].name;
    if (S.elec[s]) {
      const pole = s.slice(-1);
      return 'Voltage/pole: ' + S.elec[s].name + ', ' + pole + '-pole';
    }
    if (ELEC_FMT.test(s)) return 'Voltage/pole format (not listed in A.6)';
    if (POLE_FMT.test(s)) return s[0] + '-pole';
    if (s === 'NONE') return 'No material/rating (assembly or multi-material)';
    if (LOAD_FMT.test(s)) return 'Thrust load ' + (s.endsWith('K') ? s.slice(0, -1) + ',000 lb' : s + ' lb');
    return null;
  }
  function specOk(s) {
    return !!(S.mats[s] || S.elec[s] || ELEC_FMT.test(s) || POLE_FMT.test(s) || LOAD_FMT.test(s) || s === 'NONE');
  }

  // Variant categories for the Section 7.6 order rule:
  // (1) application/manufacturer, (2) dimension/rating/count, (3) position
  const MODEL = new Set(['253', '276', '1503', '2008', 'OEM', 'KSB', 'IR', 'HT', 'WH', 'FLOW']);
  const POSITION = new Set(['UPPR', 'LOWR', 'AFT']);
  const CAT2_WORDS = new Set(['OVER', 'UNDR', 'XLNG']);
  function variantCategory(t) {
    if (MODEL.has(t) || /^(\d+KN|MI\d+|\d+x\d+|\d+FR|\d+C)$/.test(t)) return 1;
    if (POSITION.has(t)) return 3;
    if (CAT2_WORDS.has(t)) return 2;
    if (/^\d+[A-Z]*$/.test(t)) return 2;
    if (/^([HTKGJ]\d+|JIC\d+|AWG\d+|[ET]\d+)$/.test(t)) return 2;
    return 1;
  }
  const CAT_NAME = { 1: 'application / manufacturer', 2: 'dimension / rating / count', 3: 'position' };
  function orderVariants(vs) {
    return vs.map((v, i) => [v, i]).sort((a, b) => variantCategory(a[0]) - variantCategory(b[0]) || a[1] - b[1]).map((x) => x[0]);
  }
  function variantMeaning(v) {
    if (S.pos[v]) return 'Position: ' + S.pos[v].name;
    if (S.mfrs[v]) return 'Manufacturer: ' + S.mfrs[v].name;
    let m;
    if ((m = v.match(/^(\d{3})D$/))) return 'Diameter ' + (+m[1] / 100).toFixed(2) + '"';
    if ((m = v.match(/^(\d{3})H$/))) return 'Height ' + (+m[1] / 100).toFixed(2) + '"';
    if ((m = v.match(/^(\d{3})W$/))) return 'Thickness/width ' + (+m[1] / 100).toFixed(2) + '"';
    if ((m = v.match(/^(\d{3})L$/))) return 'Length ' + (+m[1] / 10).toFixed(1) + '"';
    if ((m = v.match(/^H(\d{3})$/))) return 'Horsepower ' + +m[1] + ' HP';
    if ((m = v.match(/^T(\d{3})$/))) return 'Shim thickness ' + (+m[1] / 1000).toFixed(3) + '"';
    if ((m = v.match(/^G(\d+)$/))) return 'Conductor gauge ' + (/^0+$/.test(m[1]) ? m[1].length + '/0' : '#' + +m[1]) + ' AWG';
    if ((m = v.match(/^(\d+)T$/))) return m[1] + ' teeth';
    if ((m = v.match(/^(\d+)PD$/))) return m[1] + ' pads';
    if ((m = v.match(/^(\d+)TR$/))) return 'Runner size ' + m[1];
    if ((m = v.match(/^K(\d{3})$/))) return 'Key width ' + (+m[1] / 1000).toFixed(3) + '"';
    if (v === '50') return '50 Hz winding';
    if (/^\d{3}$/.test(v)) return 'Voltage ' + v + ' V, model or HP token';
    if (/^\d{2}K$/.test(v)) return 'Voltage ' + v.slice(0, 2) / 10 + ' kV or load token';
    if ((m = v.match(/^(\d+)KN$/))) return 'Pleuger ' + m[1] + ' kN';
    if ((m = v.match(/^MI(\d+)$/))) return 'Mitsubishi ' + m[1] + '"';
    if (/^JIC\d+$/.test(v)) return 'JIC fitting size ' + v.slice(3);
    return 'Variant (engineering-assigned)';
  }

  // ---------- common checks ----------
  function common(n) {
    const out = [];
    if (n !== n.trim()) out.push(err('Leading or trailing space'));
    if (/ /.test(n.trim())) out.push(err('Spaces are not allowed (§6.1)'));
    if (/\//.test(n)) out.push(err('Slashes are not allowed (§6.1)'));
    if (/--/.test(n) || /^-|-$/.test(n.trim())) out.push(err('Empty field (double or trailing hyphen)'));
    const bad = [...new Set((n.trim().match(/[^A-Z0-9x.\-]/g) || []))];
    if (bad.length) out.push(err('Illegal characters: ' + bad.join(' ') + ' (uppercase letters, digits, x, . and - only)'));
    if (n.trim().length > L().epicor_max) out.push(err('Longer than Epicor 50-character PartNum'));
    return out;
  }
  const err = (msg) => ({ level: 'error', msg });
  const warn = (msg) => ({ level: 'warn', msg });

  function checkVariants(vs, issues, fields, convention) {
    vs.forEach((v) => {
      const f = { label: 'Variant', value: v, meaning: variantMeaning(v), ok: true };
      if (v.length > L().variant_max_len) { issues.push(err(`Variant ${v} is longer than 4 characters`)); f.ok = false; }
      if (SUFFIX_A.includes(v) || v === 'DLX') { issues.push(err(`Variant ${v} is a suffix code; S, R, L, C and BLNK are never variants (§6.2)`)); f.ok = false; }
      if (/^X\d{3}$/.test(v)) { issues.push(err(`${v} looks like an ETO sequence — ETO sequences are only used on Convention C motors, never as a variant (§9.5)`)); f.ok = false; }
      if (/^\d+[DHWL]$/.test(v) && !DIM_VAR.test(v)) { issues.push(err(`Dimension variant ${v} must be 3 digits + letter (e.g. 175D)`)); f.ok = false; }
      if (S.mats[v] && convention === 'A') issues.push(warn(`Variant ${v} is also a material code; confirm it is not the Spec`));
      fields.push(f);
    });
  }

  // ---------- Convention A ----------
  function validateA(n) {
    const issues = [], fields = [];
    const f = n.split('-');
    if (f.length < 4) return { issues: [err('Convention A needs at least Family+Size, Kit, Part ID and Spec')], fields };
    let [fs, kit, pid, spec, ...rest] = f;
    const boiler = fs === 'B';
    if (boiler) {
      fields.push({ label: 'Family', value: 'B', meaning: name('famA', 'B'), ok: true });
    } else {
      const fam = fs[0], size = fs.slice(1);
      const famOk = !!S.famA[fam];
      fields.push({ label: 'Family', value: fam, meaning: name('famA', fam) || 'Not in A.1', ok: famOk });
      if (!famOk) issues.push(err(`Family ${fam} is not in Appendix A.1`));
      const sizeOk = !!S.sizes[size];
      fields.push({ label: 'Motor size', value: size || '(missing)', meaning: name('sizes', size) || 'Not in A.2', ok: sizeOk });
      if (!size) issues.push(err('Motor size is missing (only Family B boiler parts omit it)'));
      else if (!sizeOk) issues.push(err(`Motor size ${size} is not in Appendix A.2`));
      if (fs.length > 3) issues.push(err('Family + Size must be 1 letter + 2 digits'));
    }
    const kitOk = !!S.kits[kit];
    fields.push({ label: 'Kit', value: kit, meaning: name('kits', kit) || 'Not in A.3', ok: kitOk });
    if (!kitOk) issues.push(err(`Kit ${kit} is not in Appendix A.3`));
    const pidOk = !!S.pids[pid];
    fields.push({ label: 'Part ID', value: pid, meaning: name('pids', pid) || 'Not in A.4', ok: pidOk });
    if (!pidOk) issues.push(err(`Part ID ${pid} is not in Appendix A.4`));
    else {
      const k = kitsFor(pid);
      if (k.list.length && kitOk && !k.list.includes(kit)) issues.push(err(`Part ID ${pid} is listed for kit ${k.raw}, not ${kit}`));
    }
    const sOk = specOk(spec) && spec.length <= L().spec_max;
    fields.push({ label: 'Spec', value: spec, meaning: describeSpec(spec) || 'Not a material, rating, pole, load or NONE', ok: sOk });
    if (spec.length > L().spec_max) issues.push(err(`Spec ${spec} is longer than 4 characters`));
    if (!specOk(spec)) issues.push(err(`Spec ${spec} is not a material (A.5), voltage/pole (A.6), 2P/4P, thrust load or NONE`));
    if (ELEC_FMT.test(spec) && !S.elec[spec]) issues.push(warn(`Voltage/pole ${spec} is well-formed but not listed in A.6`));
    if (S.mats[spec] && pending('mats', spec)) issues.push(warn(`Material ${spec} is pending addition to the standard`));
    if (spec === 'UNK') issues.push(warn('UNK is temporary and obligates an ECR'));

    let suffix = null;
    if (rest.length && SUFFIX_A.includes(rest[rest.length - 1])) {
      suffix = rest.pop();
      if (rest.length && SUFFIX_A.includes(rest[rest.length - 1])) issues.push(err('More than one suffix'));
    }
    if (boiler) {
      if (!rest.length || !S.mfrs[rest[0]]) issues.push(err('Boiler parts need the manufacturer (KSB, IR, HT, WH) as the first variant'));
      if (rest.length < 2 || !/^\d+$/.test(rest[1])) issues.push(warn('Boiler parts normally carry HP as bare digits after the manufacturer (e.g. 670)'));
    } else if (rest.length > L().a_max_variants) issues.push(err(`${rest.length} variant codes; Convention A allows 3`));
    checkVariants(rest, issues, fields, 'A');
    if (!boiler && rest.length > 1) {
      const ordered = orderVariants(rest);
      if (ordered.join('-') !== rest.join('-')) issues.push(warn('Variant order should be application → dimension/rating → position (§7.6). Suggested: ' + ordered.join('-')));
    }
    if (suffix) fields.push({ label: 'Suffix', value: suffix, meaning: name('suffixes', suffix), ok: true });
    if (suffix === 'BLNK' && rest.includes('C')) issues.push(err('-BLNK and -C never combine'));
    return { issues, fields };
  }

  // ---------- Convention B ----------
  function validateB(n) {
    const issues = [], fields = [];
    const f = n.split('-');
    if (f.length < 3) return { issues: [err('Convention B needs Family, Type and Size (and Material except VPN)')], fields };
    const [fam, typ, size, ...rest] = f;
    const famOk = !!S.famB[fam];
    fields.push({ label: 'Family', value: fam, meaning: name('famB', fam) || 'Not in A.7', ok: famOk });
    if (!famOk) issues.push(err(`Family ${fam} is not in Appendix A.7`));
    const tOk = !!S.types[typ];
    fields.push({ label: 'Type', value: typ, meaning: name('types', typ) || 'Not in A.8', ok: tOk });
    if (!tOk) issues.push(err(`Type ${typ} is not in Appendix A.8`));
    if (tOk && pending('types', typ)) issues.push(warn(`Type ${typ} is pending addition to the standard`));
    fields.push({ label: 'Size', value: size, meaning: sizeMeaning(size), ok: !!size });
    if (typ === 'VPN') {
      if (rest.length) issues.push(err('VPN numbers end after Size (no material or variants)'));
      if (size.length > L().vpn_max) issues.push(err(`Vendor P/N is ${size.length} characters; maximum is ${L().vpn_max}`));
      return { issues, fields };
    }
    if (!rest.length) { issues.push(err('Material is missing')); return { issues, fields }; }
    const [mat, ...vars] = rest;
    const mOk = !!S.mats[mat];
    fields.push({ label: 'Material', value: mat, meaning: name('mats', mat) || 'Not in A.5', ok: mOk });
    if (!mOk) issues.push(err(`Material ${mat} is not in Appendix A.5`));
    if (mOk && pending('mats', mat)) issues.push(warn(`Material ${mat} is pending addition to the standard`));
    if (mat === 'UNK') issues.push(warn('UNK is temporary and obligates an ECR'));
    if (vars.length > L().b_max_variants) issues.push(err(`${vars.length} variant codes; Convention B allows ${L().b_max_variants}`));
    checkVariants(vars, issues, fields, 'B');
    if (/^\d+\.\d/.test(size) && typ !== 'VPN') issues.push(warn('Size contains a decimal point; imperial sizes are five digits with no decimal'));
    return { issues, fields };
  }
  function sizeMeaning(sz) {
    if (!sz) return 'Missing';
    const parts = sz.split('x');
    const dec = (p) => {
      if (/^\d{5}$/.test(p)) return (+p / 1000).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') + '"';
      if (/^M\d{5,6}$/.test(p)) return (+p.slice(1) / 1000) + ' mm';
      if (/^M\d{1,3}$/.test(p)) return p + ' thread';
      return p;
    };
    return parts.map(dec).join(' × ');
  }

  // ---------- Convention C ----------
  // [Family][Size]-[HP][Phase][Hz]-[Volt/Pole]-[Construction opt]-[ETO X### opt]-[Suffix opt]
  const ETO_RE = /^X\d{3}$/;
  function parseC(n) {
    const m = (n || '').trim().match(/^([A-Z])(\d{2})-(\d{3})(\d)(\d{2})-([0-9A-Z]{4})((?:-[A-Z0-9]+)*)$/);
    if (!m) return null;
    const [, fam, size, hp, ph, hz, vp, tail] = m;
    const toks = tail ? tail.slice(1).split('-') : [];
    const out = { fam, size, hp, ph, hz, vp, construction: null, eto: null, suffix: null, extra: [], order: [] };
    toks.forEach((t) => {
      if (/^X\d*$/.test(t) || t === 'ETO') { out.order.push('eto'); if (out.eto == null) out.eto = t; else out.extra.push(t); }
      else if (['S', 'R', 'L', 'DLX'].includes(t)) { out.order.push('suffix'); if (out.suffix == null) out.suffix = t; else out.extra.push(t); }
      else { out.order.push('construction'); if (out.construction == null) out.construction = t; else out.extra.push(t); }
    });
    const head = [fam + size, hp + ph + hz, vp].concat(out.construction ? [out.construction] : []).join('-');
    out.base = head;                                    // every field before X###
    out.catalog = out.suffix && out.eto ? head + '-' + out.suffix : head + (out.suffix && !out.eto ? '-' + out.suffix : '');
    return out;
  }
  function validateC(n) {
    const issues = [], fields = [];
    const p = parseC(n);
    if (!p) return { issues: [err('Does not match [Family][Size]-[HHH][Phase][Hz]-[Volt/Pole]-[Construction]-[ETO]-[Suffix]')], fields };
    const { fam, size, hp, ph, hz, vp } = p;
    const famOk = (C.c_families || []).includes(fam);
    fields.push({ label: 'Family', value: fam, meaning: name('famA', fam) || '?', ok: famOk });
    if (!famOk) issues.push(err(`Family ${fam} is not eligible for Convention C (only A, D, H, M, R, S; B, C and U are excluded)`));
    fields.push({ label: 'Size', value: size, meaning: name('sizes', size) || 'Not in A.2', ok: !!S.sizes[size] });
    if (!S.sizes[size]) issues.push(err(`Size ${size} is not an authorized size (A.2)`));
    fields.push({ label: 'HP', value: hp, meaning: +hp + ' HP', ok: true });
    const phOk = ph === '1' || ph === '3';
    fields.push({ label: 'Phase', value: ph, meaning: ph + '-phase', ok: phOk });
    if (!phOk) issues.push(err('Phase must be 1 or 3'));
    // §9: "a 2-digit value in Hertz (usually 50 or 60)" — other values are legal but flagged
    fields.push({ label: 'Frequency', value: hz, meaning: hz + ' Hz', ok: true });
    if (hz !== '50' && hz !== '60') issues.push(warn(`Frequency ${hz} Hz is unusual — the standard says usually 50 or 60; confirm it is right`));
    fields.push({ label: 'Volt/Pole', value: vp, meaning: describeSpec(vp) || 'Malformed', ok: !!S.elec[vp] });
    if (!ELEC_FMT.test(vp)) issues.push(err(`Volt/pole ${vp} is malformed`));
    else if (!S.elec[vp]) issues.push(err(`Volt/pole ${vp} is not listed in A.6`));
    if (p.construction) {
      const c = p.construction, ok = !!S.cons[c] && c.length <= (L().construction_max || 4) && c[0] !== 'X';
      fields.push({ label: 'Construction', value: c, meaning: name('cons', c) || 'Not a listed code', ok });
      if (!ok) issues.push(err(`Construction ${c} is not a listed code (${(C.construction || []).map((x) => x.code).join(', ')})`));
    }
    if (p.eto != null) {
      const e = p.eto;
      const ok = ETO_RE.test(e) && e !== 'X000';
      fields.push({ label: 'ETO', value: e, meaning: ok ? 'Engineer-to-order build #' + +e.slice(1) + ' of this base' : 'Invalid ETO sequence', ok });
      if (e === 'ETO') issues.push(err('Old-style “-ETO” — ETO builds use an issued sequence X001–X999 (§9.5)'));
      else if (e === 'X000') issues.push(err('X000 is not a valid ETO sequence (X001–X999)'));
      else if (!ETO_RE.test(e)) issues.push(err(`ETO sequence ${e} must be X + 3 digits (X001–X999)`));
    }
    if (p.suffix) {
      const ok = ['S', 'R', 'L'].includes(p.suffix);
      fields.push({ label: 'Suffix', value: p.suffix, meaning: ((C.c_suffixes || []).find((x) => x.code === p.suffix) || {}).name || p.suffix, ok });
      if (!ok) issues.push(err(`Suffix -${p.suffix} is not used on motors (-S, -R, -L; -DLX is for AC control boxes)`));
    }
    p.extra.forEach((t) => { fields.push({ label: 'Extra', value: t, meaning: 'Unexpected field', ok: false }); issues.push(err(`Unexpected field ${t}`)); });
    // order: construction → ETO → suffix
    const rank = { construction: 0, eto: 1, suffix: 2 };
    for (let i = 1; i < p.order.length; i++) if (rank[p.order[i]] < rank[p.order[i - 1]]) {
      issues.push(err(p.order[i] === 'eto' && p.order[i - 1] === 'suffix' ? 'The ETO sequence comes before the suffix (…-X001-R, not …-R-X001)' : p.order[i] === 'construction' ? 'The construction code comes right after Volt/Pole, before the ETO sequence and suffix' : 'Fields are out of order: [Construction]-[ETO]-[Suffix]'));
      break;
    }
    return { issues, fields };
  }
  function validateACC(n) {
    const issues = [], fields = [];
    const f = n.split('-');
    if (f.length < 4) return { issues: [err('Packaged accessory format is AC-[Type]-[Size]-[Material or NONE]-[Suffix]')], fields };
    const [, typ, size, mat, ...rest] = f;
    fields.push({ label: 'Family', value: 'AC', meaning: 'Accessory (packaged)', ok: true });
    fields.push({ label: 'Type', value: typ, meaning: name('types', typ) || 'Not in A.8', ok: !!S.types[typ] });
    if (!S.types[typ]) issues.push(err(`Type ${typ} is not in A.8`));
    fields.push({ label: 'Size', value: size, meaning: size, ok: !!size });
    fields.push({ label: 'Material', value: mat, meaning: name('mats', mat) || 'Not in A.5', ok: !!S.mats[mat] });
    if (!S.mats[mat]) issues.push(err(`Material ${mat} is not in A.5`));
    rest.forEach((v) => {
      const ok = ['DLX', 'S', 'R', 'L'].includes(v);
      fields.push({ label: 'Suffix', value: v, meaning: v === 'DLX' ? 'Deluxe components' : name('suffixes', v) || '?', ok });
      if (!ok) issues.push(err(`Unexpected trailing field ${v}`));
    });
    return { issues, fields };
  }

  function classify(n) {
    const f = n.split('-');
    if (/^[A-Z]\d{2}$/.test(f[0]) && f.length > 1 && /^\d{6}$/.test(f[1])) return 'C';
    if (f[0] === 'AC' && ['VFD', 'CTB', 'CRT'].includes(f[1])) return 'ACC';
    if (S.famB[f[0]]) return 'B';
    if (/^[A-Z](\d{2})?$/.test(f[0]) && f.length > 1 && f[1].length === 2) return 'A';
    return null;
  }
  const CONV_NAME = { A: 'Convention A — Motor component', B: 'Convention B — Raw material / hardware / consumable', C: 'Convention C — Assembled motor', ACC: 'Convention C — Packaged accessory' };

  function validate(raw) {
    const n = (raw || '').trim();
    if (!n) return { convention: null, issues: [err('Enter a part number')], fields: [], ok: false };
    const issues = common(raw);
    const conv = classify(n);
    if (!conv) return { convention: null, conventionName: 'Unrecognized', issues: issues.concat(err('Does not parse as Convention A, B or C')), fields: [], ok: false };
    const fn = { A: validateA, B: validateB, C: validateC, ACC: validateACC }[conv];
    const r = fn(n);
    const all = issues.concat(r.issues);
    return { convention: conv, conventionName: CONV_NAME[conv], issues: all, fields: r.fields, ok: !all.some((i) => i.level === 'error') };
  }

  // ---------- dimension encoders ----------
  // Half-up rounding on decimal strings avoids binary floating-point errors (5/16 -> 00313).
  function parseInches(s) {
    s = String(s).trim().replace(/["”]/g, '');
    if (!s) return null;
    let m = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);            // 1 3/4
    if (m) return +m[1] + +m[2] / +m[3];
    m = s.match(/^(\d+)\/(\d+)$/);                         // 13/16
    if (m) return +m[1] / +m[2];
    if (/^\d*\.?\d+$/.test(s)) return +s;
    return null;
  }
  function roundHalfUp(x, places) {
    const f = Math.pow(10, places);
    return Math.floor(x * f + 0.5 + 1e-9) / f;
  }
  const pad = (n, w) => String(n).padStart(w, '0');
  const ENC = {
    five: { label: 'Size field, five-digit (xx.xxx")', fn: (x) => pad(Math.round(roundHalfUp(x, 3) * 1000), 5) },
    fiveM: { label: 'Size field, metric (M + 5 digits, mm)', fn: (x) => 'M' + pad(Math.round(roundHalfUp(x, 3) * 1000), 5) },
    D: { label: 'Diameter variant ###D (hundredths; ≥10" → 4-digit bare)', fn: (x) => x >= 10 ? pad(Math.round(roundHalfUp(x, 2) * 100), 4) : pad(Math.round(roundHalfUp(x, 2) * 100), 3) + 'D' },
    H: { label: 'Seal working height ###H (hundredths)', fn: (x) => pad(Math.round(roundHalfUp(x, 2) * 100), 3) + 'H' },
    W: { label: 'Thickness ###W (hundredths)', fn: (x) => pad(Math.round(roundHalfUp(x, 2) * 100), 3) + 'W' },
    L: { label: 'Length ###L (tenths; ≥100" → bare inches)', fn: (x) => x >= 100 ? String(Math.round(roundHalfUp(x, 0))) : pad(Math.round(roundHalfUp(x, 1) * 10), 3) + 'L' },
    T: { label: 'Shim thickness T### (thousandths)', fn: (x) => 'T' + pad(Math.round(roundHalfUp(x, 3) * 1000), 3) },
    HP: { label: 'Horsepower variant H### (rounded)', fn: (x) => 'H' + pad(Math.round(roundHalfUp(x, 0)), 3) },
    HPC: { label: 'Convention C HP (3 digits, rounded)', fn: (x) => pad(Math.round(roundHalfUp(x, 0)), 3) },
    K: { label: 'Key width K### (thousandths)', fn: (x) => 'K' + pad(Math.round(roundHalfUp(x, 3) * 1000), 3) },
    LOAD: { label: 'Thrust load (lb → #### or ##K)', fn: (x) => x < 10000 ? pad(Math.round(x), 4) : Math.ceil(x / 1000 - 1e-9) + 'K' },
  };
  function encode(kind, input) {
    const e = ENC[kind];
    if (!e) return null;
    const x = kind === 'fiveM' || kind === 'LOAD' ? parseFloat(input) : parseInches(input);
    if (x == null || isNaN(x)) return null;
    return e.fn(x);
  }
  function gauge(input) {               // "#6" -> G06, "2/0" -> G00
    const s = String(input).trim().replace('#', '');
    const m = s.match(/^(\d)\/0$/);
    if (m) return 'G' + '0'.repeat(+m[1]);
    if (/^\d{1,2}$/.test(s)) return 'G' + pad(+s, 2);
    return null;
  }
  function voltToken(v) {               // 460 -> 460; 2300 -> 23K
    v = +v;
    if (!v) return null;
    return v < 1000 ? String(v) : String(Math.round(v / 100)).slice(0, 2) + 'K';
  }
  function voltPole(v, poles) {
    v = +v; poles = +poles;
    if (!v || !poles) return null;
    return (v < 1000 ? pad(v, 3) : String(Math.round(v / 100)).slice(0, 2) + 'K') + poles;
  }
  function vpnClean(s) {
    return String(s || '').toUpperCase().replace(/\s+/g, '').replace(/-/g, '').replace(/\//g, 'x');
  }

  // ---------- assembly ----------
  function assemble(conv, v) {
    const vars = (v.variants || []).map((x) => (x || '').trim()).filter(Boolean);
    if (conv === 'A') {
      const head = v.family === 'B' ? 'B' : (v.family || '') + (v.size || '');
      let variants = v.family === 'B' ? [v.mfr, v.hp].filter(Boolean).concat(vars) : orderVariants(vars.concat(v.position ? [v.position] : []));
      if (v.family === 'B' && v.position) variants.push(v.position);
      return [head, v.kit, v.pid, v.spec].concat(variants, v.suffix && v.suffix !== 'none' ? [v.suffix] : []).filter((x) => x !== undefined && x !== '').join('-');
    }
    if (conv === 'B') {
      if (v.type === 'VPN') return [v.family, 'VPN', vpnClean(v.size)].join('-');
      return [v.family, v.type, v.size, v.material].concat(vars.slice(0, 2)).filter(Boolean).join('-');
    }
    if (conv === 'C') {
      return [(v.family || '') + (v.size || ''), (v.hp || '') + (v.phase || '') + (v.hz || ''), v.voltpole, v.construction, v.eto, v.suffix].filter(Boolean).join('-');
    }
    if (conv === 'ACC') return ['AC', v.type, v.size, v.material, v.suffix].filter(Boolean).join('-');
    return '';
  }

  // Prefix used to find "neighbours" of a number already in the catalogue
  function familyPrefix(n) {
    const f = n.split('-');
    const conv = classify(n);
    if (conv === 'A') return f.slice(0, 3).join('-') + '-';
    if (conv === 'B') return f.slice(0, 2).join('-') + '-';
    if (conv === 'C') return f[0] + '-';
    if (conv === 'ACC') return f.slice(0, 2).join('-') + '-';
    return f[0] + '-';
  }

  // Description suggestion: Sun-Star style "<size> - <name> - <material> - <variants>"
  function suggestDescription(n) {
    const r = validate(n);
    if (!r.convention) return '';
    const get = (lbl) => r.fields.filter((f) => f.label === lbl);
    const parts = [];
    if (r.convention === 'A') {
      const pid = get('Part ID')[0]; const fam = get('Family')[0]; const size = get('Motor size')[0];
      parts.push((pid && pid.meaning || '').split('/')[0].trim());
      if (fam) parts.push((size ? size.value.replace(/^0/, '') + '" ' : '') + (fam.meaning || '').split('(')[0].trim());
      const spec = get('Spec')[0]; if (spec && spec.meaning) parts.push(spec.meaning.replace(/^Material: /, '').replace(/\s*\(.*\)/, ''));
      get('Variant').forEach((x) => parts.push(x.meaning === 'Variant (engineering-assigned)' ? x.value : x.meaning));
      const suf = get('Suffix')[0]; if (suf) parts.push(suf.value === 'BLNK' ? 'Blank' : suf.meaning);
    } else if (r.convention === 'B' || r.convention === 'ACC') {
      const size = get('Size')[0]; const typ = get('Type')[0]; const mat = get('Material')[0];
      if (size) parts.push(size.value.split('x').map((v) => (/^\d{5}$/.test(v) ? (+v / 1000).toFixed(3) + '"' : sizeMeaning(v))).join(' x '));
      if (typ) parts.push((typ.meaning || '').split('/')[0].replace(/\(.*\)/, '').trim());
      if (mat && mat.value !== 'NONE') parts.push(mat.meaning.replace(/\s*\(.*\)/, ''));
      get('Variant').forEach((x) => parts.push(x.meaning === 'Variant (engineering-assigned)' ? x.value : x.meaning));
    } else if (r.convention === 'C') {
      const fam = get('Family')[0], size = get('Size')[0], hp = get('HP')[0], ph = get('Phase')[0], hz = get('Frequency')[0], vp = get('Volt/Pole')[0];
      if (!fam || !size || !hp || !ph || !hz || !vp) return '';
      parts.push('Motor', size.value.replace(/^0/, '') + '" ' + fam.meaning, hp.meaning, ph.meaning + ' ' + hz.meaning, (vp.meaning || '').replace('Voltage/pole: ', ''));
      const con = get('Construction')[0]; if (con) parts.push(con.meaning);
      const eto = get('ETO')[0]; if (eto) parts.push('ETO ' + eto.value);
      const suf = get('Suffix')[0]; if (suf) parts.push(suf.meaning.split(' (')[0]);
    }
    return parts.filter(Boolean).join(' - ');
  }


  // ---------- ETO (§9.5 / A.11) helpers — mirror public.eto_normalize in the database ----------
  const eto = {
    // opts: [{code, params:{}}]; defs: eto_options rows
    normalize(opts, defs) {
      const byCode = Object.fromEntries((defs || []).map((d) => [d.code, d]));
      const seen = new Set();
      return (opts || []).map((o) => ({ code: String(o.code || '').toUpperCase(), params: o.params || {} }))
        .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : 0))
        .map((o) => {
          const d = byCode[o.code];
          if (!d) throw new Error('Unknown ETO option ' + o.code);
          if (seen.has(o.code)) throw new Error('Option ' + o.code + ' is listed twice');
          seen.add(o.code);
          const params = {};
          (d.params || []).forEach((p) => {
            let v = o.params[p.key];
            if (p.type === 'bool' && (v == null || v === '')) v = false;
            if (v == null || v === '') { if (p.required !== false) throw new Error(d.label + ' needs a value for ' + p.label); return; }
            if (p.type === 'number' || p.type === 'int') {
              const step = +p.step || 1; const n = +v;
              if (!isFinite(n)) throw new Error(d.label + ': ' + p.label + ' must be a number');
              v = +(Math.round(n / step) * step).toFixed(6);
            } else if (p.type === 'bool') v = ['TRUE', 'Y', 'YES', '1'].includes(String(v).toUpperCase());
            else v = String(v).trim().toUpperCase();
            params[p.key] = v;
          });
          const sorted = {}; Object.keys(params).sort().forEach((k) => (sorted[k] = params[k]));
          return { code: o.code, params: sorted };
        });
    },
    key(set) { return JSON.stringify((set || []).map((o) => [o.code, Object.keys(o.params || {}).sort().map((k) => [k, o.params[k]])])); },
    codesKey(set) { return (set || []).map((o) => o.code).join('+'); },
    text(o, d) {
      if (!d) return o.code;
      return String(d.desc_template || d.label).replace(/\{(\w+)(\?([^}]*))?\}/g, (m, k, q, txt) => {
        const v = (o.params || {})[k];
        if (q) return v ? txt : '';
        return v == null ? '' : String(v);
      }).replace(/\s+/g, ' ').trim();
    },
    describe(baseDesc, set, defs) {
      const byCode = Object.fromEntries((defs || []).map((d) => [d.code, d]));
      return [baseDesc].concat((set || []).map((o) => eto.text(o, byCode[o.code]))).filter(Boolean).join('; ');
    },
    // Catalog-review flag: 3+ orders or 2+ distinct customers within 24 months, active, not rejected in the last 12 months
    reviewFlag(e, usage, reviews, now) {
      now = now || Date.now();
      if (!['issued', 'method_released'].includes(e.status)) return null;
      const since = now - 730 * 864e5;
      const u = (usage || []).filter((x) => x.eto_id === e.id && new Date(x.order_date || x.entered_at).getTime() >= since);
      const cust = new Set(u.map((x) => (x.customer || '').trim().toUpperCase()).filter(Boolean));
      const rej = (reviews || []).filter((r) => r.eto_id === e.id && r.decision === 'reject' && new Date(r.at).getTime() >= now - 365 * 864e5);
      if (rej.length) return null;
      if (u.length >= 3 || cust.size >= 2) return { orders: u.length, customers: cust.size };
      return null;
    },
  };

  const api = { eto, load, validate, parseC, classify, assemble, encode, ENC, gauge, voltToken, voltPole, vpnClean, orderVariants, variantCategory, CAT_NAME, kitsFor, familyPrefix, suggestDescription, sizeMeaning, describeSpec, specOk, get codes() { return C; } };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.Rules = api;
})(typeof window !== 'undefined' ? window : globalThis);
