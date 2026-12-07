(() => {
  'use strict';
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  // iPhone: play through the ring/silent switch (Safari 17+).
  try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch (e) { /* unsupported */ }
  // Theme: light unless the viewer picked dark (index.html applies it before first paint).
  const THEME_COLOR = { light: '#fffdf9', dark: '#1e2125' };
  function setTheme(t) {
    document.documentElement.dataset.theme = t;
    try { localStorage.setItem('pf-theme', t); } catch (e) { /* ignore */ }
    const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = THEME_COLOR[t];
    const b = document.getElementById('theme');
    if (b) { b.setAttribute('aria-pressed', String(t === 'dark')); b.title = t === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'; }
  }
  setTheme(document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light');
  document.getElementById('theme').onclick = () => setTheme(document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark');

  fetch('data.json').then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(start).catch(err => {
    document.getElementById('sheet').innerHTML = '<p class="load-error">Couldn’t load the chord data. Check your connection and reload.</p>';
    console.error(err);
  });

  function start(D) {
  const OPEN = [4, 9, 2, 7, 11, 4];          // pitch classes, low E → high e
  const MIDI = [40, 45, 50, 55, 59, 64];
  const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  const FLAT_KEYS = new Set([5, 10, 3, 8, 1]);  // F, B♭, E♭, A♭, D♭ (by key pitch class)
  const IV = ['R', '♭2', '2', '♭3', '3', '4', '♭5', '5', '♭6', '6', '♭7', '7'];
  const QUAL = { '': '', m: 'm', '5': '5', sus2: 'sus2', sus4: 'sus4', add9: 'add9', maj7: 'maj7', maj9: 'maj9',
    m7: 'm7', m11: 'm11', madd11: 'm(add11)', maj7sus2: 'maj7sus2' };
  const NOTE_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  const $ = (s, el = document) => el.querySelector(s);

  // ---------- state ----------
  const DEFAULT = { p: 0, k: 0, s: 0, pos: 'all', d: 'dots', a: 'auto', sel: [0, 0] };
  const state = Object.assign({}, DEFAULT, load());
  function load() {
    let st = {};
    try { st = JSON.parse(localStorage.getItem('pf-state-2') || '{}'); } catch (e) { /* storage unavailable */ }
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.has('p')) { const i = D.progressions.findIndex(p => p.id === h.get('p')); if (i >= 0) st.p = i; }
    if (h.has('k')) {
      const ALIAS = { Bb: 'A#', Db: 'C#', Eb: 'D#', Gb: 'F#', Ab: 'G#' };
      const raw = h.get('k').replace('♯', '#').replace('♭', 'b'), i = D.keys.indexOf(ALIAS[raw] || raw);
      if (i >= 0) st.k = i;
    }
    if (h.has('s')) st.s = h.get('s') === 'alt' ? 1 : 0;
    if (h.has('pos')) st.pos = h.get('pos') === 'all' ? 'all' : Math.min(4, Math.max(0, (+h.get('pos') || 1) - 1));
    return st;
  }
  function save() {
    try { localStorage.setItem('pf-state-2', JSON.stringify(state)); } catch (e) { /* ignore */ }
    const h = new URLSearchParams({ p: D.progressions[state.p].id, k: D.keys[state.k], s: state.s ? 'alt' : 'std',
      pos: state.pos === 'all' ? 'all' : String(state.pos + 1) });
    history.replaceState(null, '', '#' + h.toString());
  }

  // ---------- music helpers ----------
  const keyPc = () => state.k;   // keys are indexed by pitch class
  const useFlats = () => state.a === 'flat' || (state.a === 'auto' && FLAT_KEYS.has(keyPc()));
  // Auto: spell every note from the key's scale letters (F♯ major → E♯, not F). Every note in the data is
  // diatonic, so this always resolves. Forced ♯/♭: plain accidentals from a fixed table.
  const LETTERS = ['C', 'D', 'E', 'F', 'G', 'A', 'B'], MAJOR = [0, 2, 4, 5, 7, 9, 11];
  function scaleSpelling() {
    const kpc = keyPc(), tonic = (FLAT_KEYS.has(kpc) ? FLAT : SHARP)[kpc], start = LETTERS.indexOf(tonic[0]), map = {};
    MAJOR.forEach((iv, i) => {
      const pc = (kpc + iv) % 12, L = LETTERS[(start + i) % 7], off = (pc - NOTE_PC[L] + 12) % 12;
      map[pc] = L + ({ 0: '', 1: '♯', 11: '♭', 2: '𝄪', 10: '𝄫' })[off];
    });
    return map;
  }
  const spell = pc => {
    pc = ((pc % 12) + 12) % 12;
    if (state.a === 'auto') { const m = scaleSpelling(); if (m[pc]) return m[pc]; }
    return (useFlats() ? FLAT : SHARP)[pc];
  };
  const keyLabel = k => {
    const pc = k;
    if (state.a === 'sharp') return SHARP[pc];
    if (state.a === 'flat') return FLAT[pc];
    return (FLAT_KEYS.has(pc) ? FLAT : SHARP)[pc];
  };
  const decode = f => [...f].map(c => c === 'x' ? null : /\d/.test(c) ? +c : c.charCodeAt(0) - 87);
  const pcOf = (s, f) => (OPEN[s] + f) % 12;
  function chordName(c) {
    const q = QUAL[c.quality || ''] ?? c.quality;
    return { root: spell(c.root), q, bass: c.bass == null ? '' : '/' + spell(c.bass) };
  }
  const prog = () => D.progressions[state.p];
  const positions = () => prog().voicings[state.s ? 'alternate' : 'standard'][D.keys[state.k]];
  // Positions are numbered from the nut up; each carries the CAGED shape of its I chord.
  function view() {
    return positions().map(({ shape, chords }) => {
      const fr = chords.flatMap(c => decode(c.frets)).filter(f => f !== null);
      return { row: chords, shape, at: fr.reduce((s, f) => s + f, 0) / fr.length };
    }).sort((u, v) => u.at - v.at);
  }
  const progLabel = p => p.degrees.join('–');

  // ---------- diagram ----------
  const SVGNS = 'http://www.w3.org/2000/svg';
  function el(tag, attrs, parent) {
    const e = document.createElementNS(SVGNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  }
  function windowFor(frets) {
    const fretted = frets.filter(f => f !== null && f > 0);
    const hi = fretted.length ? Math.max(...fretted) : 0;
    const lo = fretted.length ? Math.min(...fretted) : 1;
    const start = hi <= 4 ? 1 : lo;
    return { start, rows: Math.max(4, hi - start + 1) };
  }
  function findBarre(frets) {
    const fretted = frets.filter(f => f !== null && f > 0);
    if (!fretted.length) return null;
    const lo = Math.min(...fretted);
    const idx = frets.map((f, s) => f === lo ? s : -1).filter(s => s >= 0);
    if (idx.length < 2) return null;
    const a = idx[0], b = idx[idx.length - 1];
    for (let s = a; s <= b; s++) if (frets[s] === null || frets[s] < lo) return null;
    return { fret: lo, a, b };
  }
  function label(pc, rootPc) {
    if (state.d === 'notes') return spell(pc).replace('♯', '#').replace('♭', 'b');
    if (state.d === 'intervals') return IV[(pc - rootPc + 12) % 12];
    return '';
  }
  function diagram(c) {
    const frets = decode(c.frets);
    const { start, rows } = windowFor(frets);
    const sx = 14, x0 = 18, fy = 19, y0 = 24;
    const W = x0 + sx * 5 + 14, H = y0 + fy * rows + 8;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
    const xs = s => x0 + s * sx;
    // inlays
    for (let r = 0; r < rows; r++) {
      const fret = start + r, cy = y0 + fy * (r + .5);
      if ([3, 5, 7, 9, 15].includes(fret)) el('circle', { cx: x0 + sx * 2.5, cy, r: 3.2, class: 'd-inlay' }, svg);
      if (fret === 12) { el('circle', { cx: x0 + sx * 1.5, cy, r: 3.2, class: 'd-inlay' }, svg); el('circle', { cx: x0 + sx * 3.5, cy, r: 3.2, class: 'd-inlay' }, svg); }
    }
    for (let r = 0; r <= rows; r++) el('line', { x1: xs(0), x2: xs(5), y1: y0 + fy * r, y2: y0 + fy * r, class: 'd-fret' }, svg);
    for (let s = 0; s < 6; s++) el('line', { x1: xs(s), x2: xs(s), y1: y0, y2: y0 + fy * rows, class: 'd-string' }, svg);
    if (start === 1) el('line', { x1: xs(0) - .6, x2: xs(5) + .6, y1: y0 - 1.5, y2: y0 - 1.5, class: 'd-nut' }, svg);
    else { const t = el('text', { x: x0 - 6, y: y0 + fy / 2, class: 'd-fretno' }, svg); t.textContent = start; }
    // open / muted markers
    frets.forEach((f, s) => {
      const cx = xs(s), cy = y0 - 10;
      if (f === null) {
        el('path', { d: `M${cx - 3.4} ${cy - 3.4}L${cx + 3.4} ${cy + 3.4}M${cx + 3.4} ${cy - 3.4}L${cx - 3.4} ${cy + 3.4}`, class: 'd-mark' }, svg);
      } else if (f === 0) {
        const pc = pcOf(s, 0);
        el('circle', { cx, cy, r: 3.8, class: 'd-mark open' + (pc === c.root ? ' root' : '') }, svg);
        const lb = label(pc, c.root);
        if (lb) { const t = el('text', { x: cx, y: H - 1, class: 'd-under' }, svg); t.textContent = lb; }
      }
    });
    const barre = findBarre(frets);
    if (barre) {
      const cy = y0 + fy * (barre.fret - start + .5);
      el('rect', { x: xs(barre.a) - 6.5, y: cy - 6.5, width: xs(barre.b) - xs(barre.a) + 13, height: 13, rx: 6.5, class: 'd-barre' }, svg);
    }
    frets.forEach((f, s) => {
      if (!f) return;
      const cx = xs(s), cy = y0 + fy * (f - start + .5), pc = pcOf(s, f);
      el('circle', { cx, cy, r: 6.5, class: 'd-dot' + (pc === c.root ? ' root' : '') }, svg);
      const lb = label(pc, c.root);
      if (lb) { const t = el('text', { x: cx, y: cy + .5, class: 'd-dot-t' }, svg); t.textContent = lb; }
    });
    const n = chordName(c);
    el('title', {}, svg).textContent = `${n.root}${n.q}${n.bass}: ${frets.map(f => f === null ? 'x' : f).join(' ')}`;
    return svg;
  }

  // ---------- neck map ----------
  function neck() {
    const host = $('#neck');
    host.textContent = '';
    const FR = 15, x0 = 40, fw = 44, sy = 15, y0 = 46;
    const W = x0 + fw * FR + 14, H = y0 + sy * 5 + 30;
    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': 'Fretboard map' }, host);
    const fx = f => f === 0 ? x0 - 16 : x0 + fw * (f - .5);
    const sY = s => y0 + sy * (5 - s);  // high e on top
    // position bands: where each position's chords sit on the neck
    const V = view(), rows = V.map(v => v.row);
    const bands = rows.map(row => {
      const all = row.flatMap(c => decode(c.frets)).filter(f => f !== null && f > 0);
      return all.length ? [Math.min(...all), Math.max(...all)] : null;
    });
    const sel = state.sel;
    const placed = [];  // label x per row, to stagger overlapping labels
    bands.map((b, p) => [b, p]).filter(([b]) => b).forEach(([b, p]) => {
      const isSel = state.pos === p || (state.pos === 'all' && sel[0] === p);
      const g = el('g', { class: 'n-pos', role: 'button', tabindex: 0,
        'aria-label': state.pos === p ? 'Show all positions' : `Show position ${p + 1}` }, svg);
      const go = () => { state.pos = state.pos === p ? 'all' : p; state.sel = [p, sel[1]]; update(); };
      g.addEventListener('click', go);
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      el('rect', { x: x0 + fw * (b[0] - 1) + 2, y: y0 - 7, width: fw * (b[1] - b[0] + 1) - 4, height: sy * 5 + 14,
        rx: 6, class: 'n-band' + (isSel ? ' sel' : '') }, g);
      const lx = x0 + fw * ((b[0] + b[1]) / 2 - .5);
      let lane = 0;
      while (placed.some(([x, l]) => l === lane && Math.abs(x - lx) < 60)) lane++;
      placed.push([lx, lane]);
      const t = el('text', { x: lx, y: y0 - 12 - lane * 13, class: 'n-bandlbl' + (isSel ? ' sel' : '') }, g);
      t.textContent = `Pos ${p + 1} · ${V[p].shape}`;
    });
    // bands sit under the strings, notes and fret lines; keep them clickable by drawing the rest without pointer events
    const grid = el('g', { 'pointer-events': 'none' }, svg);
    for (let f = 0; f <= FR; f++) el('line', { x1: x0 + fw * f, x2: x0 + fw * f, y1: y0, y2: y0 + sy * 5, class: f === 0 ? 'n-nut' : 'n-fret' }, grid);
    for (let s = 0; s < 6; s++) el('line', { x1: x0, x2: x0 + fw * FR, y1: sY(s), y2: sY(s), class: 'n-string' }, grid);
    [3, 5, 7, 9, 12, 15].forEach(f => { const t = el('text', { x: x0 + fw * (f - .5), y: y0 + sy * 5 + 17, class: 'n-fretno' }, grid); t.textContent = f; });
    // selected chord: its tones everywhere, its voicing filled
    const c = rows[sel[0]] && rows[sel[0]][sel[1]];
    if (!c) return;
    const frets = decode(c.frets);
    const tones = new Set(frets.map((f, s) => f === null ? null : pcOf(s, f)).filter(v => v !== null));
    for (let s = 0; s < 6; s++) {
      for (let f = 0; f <= FR; f++) {
        const pc = pcOf(s, f);
        const played = frets[s] === f;
        if (!played && !tones.has(pc)) continue;
        const cls = 'n-note' + (played ? ' played' : ' tone') + (played && pc === c.root ? ' root' : '');
        el('circle', { cx: fx(f), cy: sY(s), r: played ? 7 : 6, class: cls }, grid);
        const t = el('text', { x: fx(f), y: sY(s) + .5, class: 'n-note-t' + (played ? ' played' : '') }, grid);
        t.textContent = state.d === 'intervals' ? IV[(pc - c.root + 12) % 12] : spell(pc).replace('♯', '#').replace('♭', 'b');
      }
    }
    const n = chordName(c);
    $('#neck-title').textContent = `${prog().degrees[sel[1]]} · ${n.root}${n.q}${n.bass}`;
    const played = frets.filter(f => f !== null && f > 0);
    if (played.length && host.scrollWidth > host.clientWidth) {
      const scale = host.scrollWidth / W, mid = fx((Math.min(...played) + Math.max(...played)) / 2) * scale;
      host.scrollLeft = mid - host.clientWidth / 2;
    }
    $('#neck-hint').textContent = `Position ${sel[0] + 1}, ${V[sel[0]].shape} shape. Tap a band to show just that position. Filled notes are this voicing; light notes are the other ${n.root}${n.q} chord tones on the neck.`;
  }

  // ---------- render ----------
  function radios(id, value) {
    document.querySelectorAll(`#${id} [data-v]`).forEach(b => b.setAttribute('aria-checked', String(b.dataset.v === String(value))));
  }
  function renderControls() {
    const ph = $('#progs'); ph.textContent = '';
    D.progressions.forEach((p, i) => {
      const b = document.createElement('button');
      b.className = 'prog-btn'; b.type = 'button'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(i === state.p)); b.textContent = progLabel(p);
      b.onclick = () => { state.p = i; state.sel = [state.sel[0], 0]; update(); };
      ph.appendChild(b);
    });
    const kh = $('#keys'); kh.textContent = '';
    const order = D.keys.map((_, k) => k);
    order.forEach(k => {
      const b = document.createElement('button');
      b.className = 'key-btn'; b.type = 'button'; b.setAttribute('role', 'radio');
      b.setAttribute('aria-checked', String(k === state.k)); b.textContent = keyLabel(k);
      b.onclick = () => { state.k = k; update(); };
      kh.appendChild(b);
    });
    // phone pickers (shown instead of the button grids on narrow screens)
    const ps = $('#prog-sel'); ps.textContent = '';
    D.progressions.forEach((p, i) => ps.appendChild(new Option(progLabel(p), i, false, i === state.p)));
    const ks = $('#key-sel'); ks.textContent = '';
    order.forEach(k => ks.appendChild(new Option(keyLabel(k) + ' major', k, false, k === state.k)));
    radios('set', state.s); radios('pos', state.pos); radios('display', state.d); radios('accidental', state.a);
  }
  function renderSheet() {
    const p = prog(), V = view(), host = $('#sheet');
    host.textContent = '';
    $('#sheet-title').textContent = `${keyLabel(state.k)} major · ${progLabel(p)} · ${state.s ? 'Alternate' : 'Standard'} shapes`;
    V.forEach(({ row, shape }, r) => {
      if (state.pos !== 'all' && state.pos !== r) return;
      const line = document.createElement('div');
      line.className = 'pos-row'; line.style.setProperty('--cols', row.length);
      const lab = document.createElement('button');
      lab.type = 'button'; lab.className = 'pos-label';
      lab.innerHTML = `<span>Position</span> <strong>${r + 1}</strong><em>${shape} shape</em>`;
      lab.title = state.pos === 'all' ? 'Show only this position' : 'Show all positions';
      lab.onclick = () => { state.pos = state.pos === 'all' ? r : 'all'; update(); };
      line.appendChild(lab);
      row.forEach((c, col) => {
        const card = document.createElement('div');
        card.className = 'card' + (state.sel[0] === r && state.sel[1] === col ? ' sel' : '');
        card.tabIndex = 0; card.dataset.r = r; card.dataset.c = col;
        const n = chordName(c);
        card.setAttribute('aria-label', `${p.degrees[col]}, ${n.root}${n.q}${n.bass}, position ${r + 1}, ${shape} shape`);
        card.innerHTML = `<div class="deg">${p.degrees[col]}</div><div class="name">${n.root}${n.q}${n.bass}</div>`;
        card.appendChild(diagram(c));
        const pick = () => { state.sel = [r, col]; if (!playing) strum(c); update(false); };
        card.onclick = pick;
        card.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); } };
        line.appendChild(card);
      });
      host.appendChild(line);
    });
  }
  function clampSel() {
    const rows = view().map(v => v.row);
    if (state.pos !== 'all') state.sel[0] = state.pos;
    state.sel[0] = Math.min(state.sel[0], rows.length - 1);
    state.sel[1] = Math.min(state.sel[1], rows[state.sel[0]].length - 1);
  }
  function update(full = true) {
    clampSel();
    if (full) renderControls();
    renderSheet(); neck(); save();
  }

  // ---------- audio ----------
  // Karplus–Strong strings: low-passed noise burst with a pick-position comb, an all-pass in the loop for
  // exact tuning, then a shared bus (body EQ, low-pass, short room reverb, compressor) so chords never clip.
  let ctx = null, bus = null; const bufs = new Map();
  function audio() {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return null;
      ctx = new AC(); bus = makeBus(ctx);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }
  function makeBus(a) {
    const input = a.createGain();
    const body = a.createBiquadFilter(); body.type = 'peaking'; body.frequency.value = 190; body.Q.value = .9; body.gain.value = 3;
    const air = a.createBiquadFilter(); air.type = 'peaking'; air.frequency.value = 2600; air.Q.value = 1; air.gain.value = -4;
    const lp = a.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 4200; lp.Q.value = .5;
    const comp = a.createDynamicsCompressor();
    comp.threshold.value = -20; comp.knee.value = 12; comp.ratio.value = 3; comp.attack.value = .006; comp.release.value = .3;
    const verb = a.createConvolver(); verb.buffer = room(a, 1.4);
    const wet = a.createGain(); wet.gain.value = .16;
    const out = a.createGain(); out.gain.value = .9;
    input.connect(body); body.connect(air); air.connect(lp);
    lp.connect(comp); lp.connect(verb); verb.connect(wet); wet.connect(comp);
    comp.connect(out); out.connect(a.destination);
    return input;
  }
  function room(a, secs) {
    const len = Math.floor(a.sampleRate * secs), b = a.createBuffer(2, len, a.sampleRate);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch); let lp = 0;
      for (let i = 0; i < len; i++) { lp += .25 * ((Math.random() * 2 - 1) - lp); d[i] = lp * Math.pow(1 - i / len, 2.5); }
    }
    return b;
  }
  function pluck(midi) {
    if (bufs.has(midi)) return bufs.get(midi);
    const sr = ctx.sampleRate, f = 440 * Math.pow(2, (midi - 69) / 12), len = Math.floor(sr * 3);
    const buf = ctx.createBuffer(1, len, sr), d = buf.getChannelData(0);
    // Loop delay = (N - 0.5) from the two-point average + d from the all-pass; solve for an exact period.
    const period = sr / f, N = Math.floor(period + .5 - .1), dly = period + .5 - N, C = (1 - dly) / (1 + dly);
    const ring = new Float32Array(N);
    for (let i = 0; i < N; i++) ring[i] = Math.random() * 2 - 1;
    for (let pass = 0; pass < 3; pass++) {           // soften the noise burst: warmer attack, less "zing"
      let prev = ring[N - 1];
      for (let i = 0; i < N; i++) { const v = ring[i]; ring[i] = .5 * (v + prev); prev = v; }
    }
    const pp = Math.max(1, Math.round(N * .16)), exc = ring.map((v, i) => v - ring[(i - pp + N) % N]);  // pick position
    let peak = 0; for (const v of exc) peak = Math.max(peak, Math.abs(v));
    for (let i = 0; i < N; i++) ring[i] = exc[i] / (peak || 1);
    const t60 = Math.max(1.4, 4.2 - (midi - 40) * .07);   // low strings ring longer
    const g = Math.pow(.001, 1 / (f * t60));
    let apIn = 0, apOut = 0;
    for (let i = 0; i < len; i++) {
      const j = i % N, v = ring[j];
      d[i] = v;
      const avg = .5 * (v + ring[(j + 1) % N]);
      const ap = C * avg + apIn - C * apOut; apIn = avg; apOut = ap;
      ring[j] = g * ap;
    }
    for (let i = 0; i < 64; i++) d[i] *= i / 64;           // 1.3 ms fade-in, no click
    bufs.set(midi, buf);
    return buf;
  }
  function strum(c, when = 0, dur = 2.2) {
    const a = audio(); if (!a) return;
    const t0 = (when || a.currentTime) + .02;
    const out = a.createGain(); out.connect(bus);
    out.gain.setValueAtTime(1, t0); out.gain.setValueAtTime(1, t0 + dur - .3); out.gain.linearRampToValueAtTime(0, t0 + dur);
    let k = 0;
    decode(c.frets).forEach((f, s) => {
      if (f === null) return;
      const src = a.createBufferSource(); src.buffer = pluck(MIDI[s] + f);
      const g = a.createGain(); g.gain.value = .2 * (.85 + Math.random() * .15) * (s < 2 ? 1 : .9);
      src.connect(g); g.connect(out);
      src.start(t0 + k++ * .024); src.stop(t0 + dur + .05);
    });
  }
  let playing = null;
  function togglePlay() {
    const btn = $('#play');
    if (playing) { clearTimeout(playing.timer); playing = null; btn.classList.remove('on'); setPlayIcon(false); document.querySelectorAll('.card.playing').forEach(x => x.classList.remove('playing')); return; }
    if (!audio()) return;
    btn.classList.add('on'); setPlayIcon(true);
    playing = { first: true };
    // Each step reads the current settings, so changing position, key, progression or shapes
    // (or tapping a chord) takes effect on the next chord.
    const step = () => {
      if (!playing) return;
      clampSel();
      const r = state.pos === 'all' ? state.sel[0] : state.pos;
      const row = view()[r].row;
      const col = playing.first ? 0 : (state.sel[1] + 1) % row.length;
      playing.first = false;
      state.sel = [r, col];
      update(false);
      strum(row[col], 0, 1.75);
      const card = document.querySelector(`.card[data-r="${r}"][data-c="${col}"]`);
      if (card) card.classList.add('playing');
      playing.timer = setTimeout(step, 1600);
    };
    step();
  }
  function setPlayIcon(on) {
    $('#play svg').innerHTML = on ? '<path d="M7 5h4v14H7zM13 5h4v14h-4z"/>' : '<path d="M8 5v14l11-7z"/>';
    $('#play span').textContent = on ? 'Stop' : 'Play';
    $('#play').setAttribute('aria-label', on ? 'Stop' : 'Play progression');
  }

  // ---------- wiring ----------
  function seg(id, fn) {
    document.querySelectorAll(`#${id} [data-v]`).forEach(b => { b.type = 'button'; b.onclick = () => { fn(b.dataset.v); update(); }; });
  }
  seg('set', v => { state.s = +v; });
  seg('pos', v => { state.pos = v === 'all' ? 'all' : +v; });
  seg('display', v => { state.d = v; });
  seg('accidental', v => { state.a = v; });
  $('#play').onclick = togglePlay;
  $('#prog-sel').onchange = e => { state.p = +e.target.value; state.sel = [state.sel[0], 0]; update(); };
  $('#key-sel').onchange = e => { state.k = +e.target.value; update(); };
  window.addEventListener('hashchange', () => { Object.assign(state, load()); update(); });
  update();
  requestAnimationFrame(() => document.documentElement.classList.add('ready'));
  }
})();
