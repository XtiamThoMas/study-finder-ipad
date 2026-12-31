// Apple Pencil: pen, highlighter and eraser on the book pages. A finger still scrolls.
// A stroke is {t: 'pen' or 'hi', c: colour, w: width, p: [x, y, pressure, x, y, pressure, ...]}, measured in page units,
// so it stays in place at any zoom. A page's strokes are never changed in place, which is what makes undo simple.
const NS = 'http://www.w3.org/2000/svg';
const COLOURS = {pen: ['#14213a', '#1f5fe0', '#d92b3a', '#14804a'], hi: ['#ffe04a', '#ff9cc0', '#7cc8ff', '#8fe8a8']};
const WIDTHS = {pen: [1, 1.8, 3], hi: [9, 14, 20]};
const r1 = v => Math.round(v * 10) / 10;

/** Points along a smooth curve through the middle of each pair of points. */
function smooth(p) {
  const n = p.length / 3, at = i => [p[3 * i], p[3 * i + 1], p[3 * i + 2]], mid = (a, b) => a.map((v, k) => (v + b[k]) / 2);
  if (n < 3) return Array.from({length: n}, (_, i) => at(i));
  const out = [at(0)];
  for (let i = 1; i < n - 1; i++) {
    const a = i === 1 ? at(0) : mid(at(i - 1), at(i)), c = at(i), b = i === n - 2 ? at(n - 1) : mid(c, at(i + 1));
    const steps = Math.min(12, Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 2)));
    for (let s = 1; s <= steps; s++) { const t = s / steps, u = 1 - t; out.push(a.map((v, k) => u * u * v + 2 * u * t * c[k] + t * t * b[k])); }
  }
  return out;
}

/** The stroke as an SVG path: a line for the highlighter, a filled shape that follows pressure for the pen. */
export function shape({t, w, p}) {
  const pts = smooth(p), f = v => +v.toFixed(2);
  if (t === 'hi') return 'M' + pts.map(q => f(q[0]) + ' ' + f(q[1])).join('L') + (pts.length < 2 ? 'h.01' : '');
  let d = '', last;
  for (const [x, y, force] of pts) {
    const r = w * (.35 + .65 * force);
    if (last) {
      const [a, b, q] = last, len = Math.hypot(x - a, y - b);
      if (len < .01) continue;
      const nx = (y - b) / len, ny = -(x - a) / len;
      d += `M${f(a + nx * q)} ${f(b + ny * q)}L${f(x + nx * r)} ${f(y + ny * r)}L${f(x - nx * r)} ${f(y - ny * r)}L${f(a - nx * q)} ${f(b - ny * q)}Z`;
    }
    d += `M${f(x - r)} ${f(y)}a${f(r)} ${f(r)} 0 1 1 ${f(2 * r)} 0a${f(r)} ${f(r)} 0 1 1 ${f(-2 * r)} 0Z`;
    last = [x, y, r];
  }
  return d;
}

/** Is this a stroke this file could have made? Backup files are checked with it before loading. */
export const isStroke = s => (s?.t === 'pen' || s?.t === 'hi') && /^#[0-9a-f]{6}$/i.test(s.c) && s.w > 0 && s.w < 100 &&
  Array.isArray(s.p) && s.p.length > 0 && s.p.length % 3 === 0 && s.p.every(Number.isFinite);

/** Does a rub from a to b, with this reach, touch the stroke? */
export function touches({w, t, p}, a, b, reach) {
  reach += t === 'hi' ? w / 2 : w;
  const near = (x, y, p, q) => {  // distance from a point to a line piece
    const dx = q[0] - p[0], dy = q[1] - p[1], k = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1)));
    return Math.hypot(x - p[0] - k * dx, y - p[1] - k * dy) <= reach;
  };
  const side = (o, u, v) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
  for (let i = 0; i < p.length; i += 3) {
    const c = [p[i], p[i + 1]], d = i + 3 < p.length ? [p[i + 3], p[i + 4]] : c;
    if (near(...c, a, b) || near(...d, a, b) || near(...a, c, d) || near(...b, c, d)) return true;
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;  // a quick rub straight across
  }
  return false;
}

// the chosen tool is remembered between openings
const pref = {tool: 'pen', pen: [0, 1], hi: [0, 1]};
try { Object.assign(pref, JSON.parse(localStorage.getItem('ink'))); } catch { /* first use */ }

const icon = d => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
export const TOOLS = `<div class="inks"><button data-t="pen" aria-label="Pen">${icon('<path d="M4 20l1-5L16 4l4 4L9 19zM13 7l4 4"/>')}</button>
 <button data-t="hi" aria-label="Highlighter">${icon('<path d="M9 14l-3 3 1 2h4l1-2M9 14l8-10 4 4-9 9zM3 21h18"/>')}</button>
 <button data-t="rub" aria-label="Eraser: removes a whole stroke">${icon('<path d="M9 20l-5-5L14 5l6 6-9 9zM8 11l6 6M9 20h12"/>')}</button>
 <span class="cols">${[1, 2, 3, 4].map((n, i) => `<button data-c="${i}" aria-label="Colour ${n}"><i></i></button>`).join('')}<button data-w aria-label="Thickness"><i></i></button></span>
 <button data-u="undo" aria-label="Undo">${icon('<path d="M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3"/>')}</button>
 <button data-u="redo" aria-label="Redo">${icon('<path d="M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h3"/>')}</button></div>`;

/** Ink on one open book. `pages` is a Map of page index to strokes, `save(i, strokes)` stores one page. */
export function inkLayer({root, scroll, els, sizes, pages, save}) {
  const live = document.createElement('canvas'), g = live.getContext('2d'), shown = new Set(), off = new AbortController();
  live.className = 'live'; live.setAttribute('aria-hidden', 'true'); scroll.after(live);
  let undo = [], redo = [], now = null, frame = 0;

  // ---------- finished strokes: SVG, so they stay sharp when zoomed ----------
  const add = (i, s) => {
    const e = els[i];
    let svg = e.querySelector('svg.' + s.t);
    if (!svg) {
      svg = document.createElementNS(NS, 'svg'); svg.setAttribute('class', 'ink ' + s.t); svg.setAttribute('viewBox', `0 0 ${sizes[i].join(' ')}`); svg.setAttribute('preserveAspectRatio', 'none');
      s.t === 'hi' && e.querySelector('svg.pen') ? e.querySelector('svg.pen').before(svg) : e.append(svg);
    }
    const path = document.createElementNS(NS, 'path'); path.setAttribute('d', shape(s));
    if (s.t === 'hi') { path.setAttribute('stroke', s.c); path.setAttribute('stroke-width', s.w); } else path.setAttribute('fill', s.c);
    svg.append(path);
  };
  const hide = i => { shown.delete(i); els[i].querySelectorAll('svg.ink').forEach(x => x.remove()); };
  const show = i => { hide(i); shown.add(i); for (const s of pages.get(i) || []) add(i, s); };
  const put = (i, list) => { list.length ? pages.set(i, list) : pages.delete(i); save(i, list); };
  const step = (from, to, key) => {
    const x = now ? null : from.pop(); if (!x) return;
    to.push(x); put(x.i, x[key]); if (shown.has(x.i)) show(x.i); paint();
  };

  // ---------- the stroke being drawn: a canvas over the screen, so it keeps up with the Pencil ----------
  const wipe = () => { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, live.width, live.height); };
  function redraw() {
    frame = 0; wipe();
    if (!now || now.rub) return;
    const {i, s} = now, a = els[i].getBoundingClientRect(), b = scroll.getBoundingClientRect(), k = live.width / b.width, z = a.width / sizes[i][0], path = new Path2D(shape(s));
    g.setTransform(z * k, 0, 0, z * k, (a.left - b.left) * k, (a.top - b.top) * k);
    g.save(); g.beginPath(); g.rect(0, 0, ...sizes[i]); g.clip();
    if (s.t === 'hi') { g.strokeStyle = s.c; g.lineWidth = s.w; g.lineCap = g.lineJoin = 'round'; g.stroke(path); } else { g.fillStyle = s.c; g.fill(path); }
    g.restore();
  }
  const point = (e, box, [w, h]) => [r1((e.clientX - box.left) / box.width * w), r1((e.clientY - box.top) / box.height * h)];
  function extend(e) {
    const {i, s} = now, box = els[i].getBoundingClientRect(), all = e.getCoalescedEvents?.() || [];
    for (const x of all.length ? all : [e]) {
      const [px, py] = point(x, box, sizes[i]);
      if (now.rub) {
        const from = now.at || [px, py], keep = now.list.filter(q => !touches(q, from, [px, py], 9 * sizes[i][0] / box.width));
        now.at = [px, py];
        if (keep.length < now.list.length) { now.list = keep; pages.set(i, keep); show(i); }
        continue;
      }
      const p = s.p, n = p.length;
      if (!n || Math.hypot(px - p[n - 3], py - p[n - 2]) >= .5) p.push(px, py, Math.round((x.pressure || .5) * 100) / 100);
    }
  }
  function end() {
    if (!now) return;
    const {i, s, before, rub} = now, after = rub ? now.list : [...before, s];
    now = null; cancelAnimationFrame(frame); frame = 0;
    if (after.length !== before.length) {
      if (!rub && shown.has(i)) add(i, s);
      put(i, after); undo.push({i, before, after}); undo = undo.slice(-100); redo = []; paint();
    }
    wipe();
  }

  const on = (el, type, f, more) => el.addEventListener(type, f, {signal: off.signal, ...more});
  on(scroll, 'pointerdown', e => {
    const sheet = e.pointerType === 'pen' && e.button <= 0 && e.target.closest('.sheet');
    if (!sheet || now) return;
    const i = +sheet.dataset.i, tool = pref.tool, before = pages.get(i) || [], b = scroll.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (live.width !== Math.round(b.width * dpr) || live.height !== Math.round(b.height * dpr)) { live.width = Math.round(b.width * dpr); live.height = Math.round(b.height * dpr); }
    live.classList.toggle('hi', tool === 'hi');
    now = tool === 'rub' ? {id: e.pointerId, i, before, rub: true, list: before} : {id: e.pointerId, i, before, s: {t: tool, c: COLOURS[tool][pref[tool][0]], w: WIDTHS[tool][pref[tool][1]], p: []}};
    extend(e); redraw();
  });
  on(window, 'pointermove', e => { if (now?.id === e.pointerId) { extend(e); frame ||= requestAnimationFrame(redraw); } });
  on(window, 'pointerup', e => { if (now?.id === e.pointerId) end(); });
  on(window, 'pointercancel', e => { if (now?.id === e.pointerId) end(); });  // keep what was drawn so far
  // the Pencil must not scroll the page, and neither may the hand resting on it while writing.
  // Safari also drops quick strokes unless touchmove is refused
  for (const type of ['touchstart', 'touchmove']) on(scroll, type, e => {
    if (e.cancelable && (now || [...e.changedTouches].some(t => t.touchType === 'stylus')) && e.target.closest?.('.sheet')) e.preventDefault();
  }, {passive: false});
  on(document, 'visibilitychange', () => document.hidden && end());  // leaving the app mid-stroke keeps it
  on(window, 'pagehide', end);

  // ---------- buttons ----------
  const $$ = q => root.querySelectorAll('.inks ' + q);
  function paint() {
    const t = pref.tool, rub = t === 'rub';
    $$('[data-t]').forEach(b => b.setAttribute('aria-pressed', b.dataset.t === t));
    root.querySelector('.cols').hidden = rub;
    if (!rub) {
      $$('[data-c]').forEach((b, n) => { b.firstChild.style.background = COLOURS[t][n]; b.setAttribute('aria-pressed', n === pref[t][0]); });
      root.querySelector('[data-w] i').style.cssText = `height:${[3, 7, 12][pref[t][1]]}px`;
    }
    root.querySelector('[data-u=undo]').disabled = !undo.length; root.querySelector('[data-u=redo]').disabled = !redo.length;
  }
  const choose = f => () => { f(pref[pref.tool]); try { localStorage.setItem('ink', JSON.stringify(pref)); } catch { /* the choice just is not remembered */ } paint(); };
  $$('[data-t]').forEach(b => b.onclick = choose(() => pref.tool = b.dataset.t));
  $$('[data-c]').forEach(b => b.onclick = choose(p => p[0] = +b.dataset.c));
  root.querySelector('[data-w]').onclick = choose(p => p[1] = (p[1] + 1) % 3);
  root.querySelector('[data-u=undo]').onclick = () => step(undo, redo, 'before');
  root.querySelector('[data-u=redo]').onclick = () => step(redo, undo, 'after');
  paint();

  // undo steps from before a backup was loaded would remove what it brought back
  const reset = (i, list) => { pages.set(i, list); undo = []; redo = []; if (shown.has(i)) show(i); paint(); };
  return {show, hide, reset, busy: () => !!now, stop() { end(); off.abort(); live.width = 0; }};
}
