// Apple Pencil: Notes-style tools on the book pages. A finger still scrolls. Safari does not report squeeze or double-tap,
// so holding the Pencil still opens the palette, and a button switches between the eraser and the last tool.
// A stroke is {t: 'pen' or 'hi', c: colour, w: width, o: opacity (pencil only), p: [x, y, pressure, ...]}, measured in page units,
// so it stays in place at any zoom. A page's strokes are never changed in place, which is what makes undo simple.
const NS = 'http://www.w3.org/2000/svg';
const COLOURS = {pen: ['#14213a', '#1f5fe0', '#d92b3a', '#14804a'], hi: ['#ffe04a', '#ff9cc0', '#7cc8ff', '#8fe8a8']};
const WIDTHS = {pen: [1, 1.8, 3], line: [.6, 1.1, 2], lead: [.8, 1.5, 3], hi: [9, 14, 20], rub: [5, 10, 22]};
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
export const isStroke = s => (s?.t === 'pen' || s?.t === 'hi') && /^#[0-9a-f]{6}$/i.test(s.c) && s.w > 0 && s.w < 100 && (s.o === undefined || s.o > 0 && s.o <= 1) &&
  Array.isArray(s.p) && s.p.length > 0 && s.p.length % 3 === 0 && s.p.every(Number.isFinite);

/** Distance from a point to the line piece from p to q. */
function gap(x, y, p, q) {
  const dx = q[0] - p[0], dy = q[1] - p[1], k = Math.max(0, Math.min(1, ((x - p[0]) * dx + (y - p[1]) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(x - p[0] - k * dx, y - p[1] - k * dy);
}

/** Does a rub from a to b, with this reach, touch the stroke? */
export function touches({w, t, p}, a, b, reach) {
  reach += t === 'hi' ? w / 2 : w;
  const near = (x, y, p, q) => gap(x, y, p, q) <= reach;
  const side = (o, u, v) => (u[0] - o[0]) * (v[1] - o[1]) - (u[1] - o[1]) * (v[0] - o[0]);
  for (let i = 0; i < p.length; i += 3) {
    const c = [p[i], p[i + 1]], d = i + 3 < p.length ? [p[i + 3], p[i + 4]] : c;
    if (near(...c, a, b) || near(...d, a, b) || near(...a, c, d) || near(...b, c, d)) return true;
    if (side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0) return true;  // a quick rub straight across
  }
  return false;
}

/** What is left of a stroke after rubbing out only the part under the eraser: none, one or more strokes. */
export function cut(s, a, b, reach) {
  if (!touches(s, a, b, reach)) return [s];
  const far = q => q.some((v, i) => i && Math.hypot(v[0] - q[i - 1][0], v[1] - q[i - 1][1]) > 2.5);
  let pts = Array.from({length: s.p.length / 3}, (_, i) => s.p.slice(3 * i, 3 * i + 3));
  if (far(pts)) {  // a quick stroke has few points, so fill in its curve first
    pts = smooth(s.p).flatMap((q, i, all) => {
      const o = all[i - 1], n = o ? Math.ceil(Math.hypot(q[0] - o[0], q[1] - o[1]) / 2.4) : 1;
      return Array.from({length: Math.max(1, n)}, (_, k) => o ? q.map((v, j) => o[j] + (v - o[j]) * (k + 1) / Math.max(1, n)) : q);
    });
  }
  const parts = [[]], r = reach + s.w / 2;
  for (const q of pts) gap(q[0], q[1], a, b) <= r ? parts.at(-1).length && parts.push([]) : parts.at(-1).push(q);
  if (parts.length === 1 && parts[0].length === pts.length) return [s];
  return parts.filter(q => q.length > 1).map(q => ({...s, p: q.flatMap(([x, y, f]) => [r1(x), r1(y), Math.round(f * 100) / 100])}));
}

const inside = (x, y, loop) => loop.reduce((on, [a, b], i) => { const [c, d] = loop.at(i - 1); return (b > y) !== (d > y) && x < (c - a) * (y - b) / (d - b) + a ? !on : on; }, false);
const bounds = list => list.reduce((b, {p, w}) => { for (let i = 0; i < p.length; i += 3) b = [Math.min(b[0], p[i] - w), Math.min(b[1], p[i + 1] - w), Math.max(b[2], p[i] + w), Math.max(b[3], p[i + 1] + w)]; return b; }, [1e9, 1e9, -1e9, -1e9]);
const shift = (s, dx, dy) => ({...s, p: s.p.map((v, i) => i % 3 === 0 ? r1(v + dx) : i % 3 === 1 ? r1(v + dy) : v)});

// the chosen tool is remembered between openings
const pref = {tool: 'pen', last: 'pen', part: false, open: true, pen: [0, 1], line: [1, 1], lead: [0, 1], hi: [0, 1], rub: [0, 1]};
try { Object.assign(pref, JSON.parse(localStorage.getItem('ink'))); } catch { /* first use */ }
const paints = t => COLOURS[t === 'hi' ? 'hi' : 'pen'];
const colour = t => paints(t)[pref[t][0]] || pref[t][0];  // a number is one of the four, anything else a colour of the reader's own

const icon = d => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
// each tool is drawn standing up, with its tip and band in the colour it writes
const body = '<path d="M4 23h20v41H4z" fill="#eef2ff"/><path class="tip" d="M4 36h20v6H4z"/>';
const TIPS = {
  pen: ['Pen', body + '<path d="M4 23L14 3l10 20z" fill="#b9c4e6"/><path class="tip" d="M10.5 10L14 3l3.5 7z"/>'],
  line: ['Fine pen', body + '<path d="M8 23V12h12v11z" fill="#b9c4e6"/><path class="tip" d="M12.5 3h3v9h-3z"/>'],
  hi: ['Highlighter', body + '<path d="M6 23v-8h16v8z" fill="#b9c4e6"/><path class="tip" d="M8 15V7l12-4v12z"/>'],
  lead: ['Pencil', body + '<path d="M4 23L14 3l10 20z" fill="#f0cfa0"/><path class="tip" d="M11 9l3-6 3 6z"/>'],
  rub: ['Eraser', '<path d="M4 26h20v38H4z" fill="#eef2ff"/><path d="M4 26V13a8 8 0 0 1 8-8h4a8 8 0 0 1 8 8v13z" fill="#ff9cc0"/><path d="M4 26h20v6H4z" fill="#b9c4e6"/>'],
  lasso: ['Lasso: select writing', '<path d="M4 28h20v36H4z" fill="#eef2ff"/><path d="M14 28v-7" stroke="#b9c4e6" stroke-width="4"/><ellipse cx="14" cy="12" rx="10" ry="8" fill="none" stroke="#7cc8ff" stroke-width="2.5" stroke-dasharray="4 2.5"/>'],
};
const tall = d => `<svg viewBox="0 0 28 60" aria-hidden="true">${d}</svg>`;
export const TOOLS = `<div class="inks"><button data-p aria-label="Writing tools" aria-expanded="false">${icon('<path d="M4 20l1-5L16 4l4 4L9 19zM13 7l4 4"/>')}</button>
 <button data-swap></button>
 <button data-u="undo" aria-label="Undo">${icon('<path d="M8 5L4 9l4 4M4 9h10a5 5 0 0 1 0 10h-3"/>')}</button>
 <button data-u="redo" aria-label="Redo">${icon('<path d="M16 5l4 4-4 4M20 9H10a5 5 0 0 0 0 10h3"/>')}</button></div>`;
export const PALETTE = `<div class="ruler" hidden><output></output></div>
 <div class="palette" role="group" aria-label="Writing tools" hidden><div class="stand">${Object.entries(TIPS).map(([t, [name, d]]) => `<button data-t="${t}" aria-label="${name}">${tall(d)}</button>`).join('')}
 <button data-r aria-label="Ruler" aria-pressed="false">${tall('<path d="M5 4h18v60H5z" fill="#ffe04a"/><path d="M5 12h8M5 20h5M5 28h8M5 36h5M5 44h8M5 52h5" stroke="#14213a" stroke-width="1.6"/>')}</button></div>
 <div class="cols">${[1, 2, 3, 4].map((n, i) => `<button data-c="${i}" aria-label="Colour ${n}"><i></i></button>`).join('')}<label class="own"><input type="color" aria-label="Your own colour"></label></div>
 <div class="wide">${['Thin', 'Medium', 'Thick'].map((n, i) => `<button data-w="${i}" aria-label="${n}"><i></i></button>`).join('')}</div>
 <div class="how"><button data-e="">Whole stroke</button><button data-e="1">Part</button></div>
 <div class="sel"><button data-s="copy">Duplicate</button><button data-s="drop">Delete</button></div></div>`;

/** Ink on one open book. `pages` is a Map of page index to strokes, `save(i, strokes)` stores one page. */
export function inkLayer({root, scroll, els, sizes, pages, save}) {
  const live = document.createElement('canvas'), g = live.getContext('2d'), shown = new Set(), off = new AbortController();
  live.className = 'live'; live.setAttribute('aria-hidden', 'true'); scroll.after(live);
  let undo = [], redo = [], now = null, frame = 0, sel = null, timer = 0;
  const $ = q => root.querySelector(q), $$ = q => root.querySelectorAll(q), palette = $('.palette'), ruler = $('.ruler'), drawn = new WeakMap();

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
    if (s.o) path.setAttribute('opacity', s.o);
    svg.append(path); drawn.set(s, path);
  };
  const hide = i => { if (sel?.i === i) pick(null); shown.delete(i); els[i].querySelectorAll('svg.ink').forEach(x => x.remove()); };
  const show = i => { hide(i); shown.add(i); for (const s of pages.get(i) || []) add(i, s); };
  const put = (i, list) => { list.length ? pages.set(i, list) : pages.delete(i); save(i, list); };
  const commit = (i, before, after) => { put(i, after); undo.push({i, before, after}); undo = undo.slice(-100); redo = []; };
  const step = (from, to, key) => {
    const x = now ? null : from.pop(); if (!x) return;
    pick(null); to.push(x); put(x.i, x[key]); if (shown.has(x.i)) show(x.i); paint();
  };

  // ---------- the stroke being drawn: a canvas over the screen, so it keeps up with the Pencil ----------
  const wipe = () => { g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, live.width, live.height); };
  function redraw() {
    frame = 0; wipe();
    if (!now || now.rub || now.move) return;
    const {i, s, loop} = now, a = els[i].getBoundingClientRect(), b = scroll.getBoundingClientRect(), k = live.width / b.width, z = a.width / sizes[i][0], path = new Path2D(loop ? 'M' + loop.map(q => q.join(' ')).join('L') : shape(s));
    g.setTransform(z * k, 0, 0, z * k, (a.left - b.left) * k, (a.top - b.top) * k);
    g.save(); g.beginPath(); g.rect(0, 0, ...sizes[i]); g.clip();
    if (loop) { g.strokeStyle = '#1f5fe0'; g.lineWidth = 1.5; g.setLineDash([5, 4]); g.stroke(path); } else if (s.t === 'hi') { g.strokeStyle = s.c; g.lineWidth = s.w; g.lineCap = g.lineJoin = 'round'; g.stroke(path); } else { g.globalAlpha = s.o || 1; g.fillStyle = s.c; g.fill(path); }
    g.restore();
  }
  const point = ([x, y], box, [w, h]) => [r1((x - box.left) / box.width * w), r1((y - box.top) / box.height * h)];
  function extend(e) {
    const {i, s} = now, box = els[i].getBoundingClientRect(), all = e.getCoalescedEvents?.() || [];
    for (const x of all.length ? all : [e]) {
      const spot = [x.clientX, x.clientY], [px, py] = point(now.edge ? along(spot, now.edge) : spot, box, sizes[i]);
      if (Math.hypot(spot[0] - now.down[0], spot[1] - now.down[1]) > 5) clearTimeout(timer);
      if (now.rub) {
        const from = now.at || [px, py], reach = (pref.part ? WIDTHS.rub[pref.rub[1]] : 9) * sizes[i][0] / box.width;
        const keep = pref.part ? now.list.flatMap(q => cut(q, from, [px, py], reach)) : now.list.filter(q => !touches(q, from, [px, py], reach));
        now.at = [px, py];
        if (keep.length !== now.list.length || keep.some((q, n) => q !== now.list[n])) { now.list = keep; pages.set(i, keep); show(i); }
        continue;
      }
      if (now.move) {
        const [x0, y0, x1, y1] = now.box, [w, h] = sizes[i], fit = (d, a, b, m) => Math.max(Math.min(0, -a), Math.min(Math.max(0, m - b), d));  // stays on its page
        now.by = [r1(fit(px - now.from[0], x0, x1, w)), r1(fit(py - now.from[1], y0, y1, h))];
        for (const q of sel.list) drawn.get(q)?.setAttribute('transform', `translate(${now.by.join(' ')})`);
        frameSel(now.by);
        continue;
      }
      if (now.loop) { now.loop.push([px, py]); continue; }
      const p = s.p, n = p.length;
      if (!n || Math.hypot(px - p[n - 3], py - p[n - 2]) >= .5) p.push(px, py, now.even ? 1 : Math.round((x.pressure || .5) * 100) / 100);
    }
  }
  function end() {
    if (!now) return;
    clearTimeout(timer);
    const {i, s, before, rub, loop, move, by} = now;
    now = null; cancelAnimationFrame(frame); frame = 0; wipe();
    if (rub) { if (changed(before, pages.get(i) || [])) commit(i, before, pages.get(i) || []); }
    else if (loop) {
      const list = loop.length < 3 ? [] : before.filter(({p}) => { let n = 0; for (let k = 0; k < p.length; k += 3) n += inside(p[k], p[k + 1], loop); return n * 6 >= p.length; });
      pick(list.length ? {i, list} : null);
    } else if (move) {
      if (by && (by[0] || by[1])) swapSel(q => shift(q, ...by)); else pick(sel);
    } else { if (shown.has(i)) add(i, s); commit(i, before, [...before, s]); }
    paint();
  }
  const changed = (a, b) => a.length !== b.length || a.some((q, n) => q !== b[n]);

  // ---------- lasso: the chosen strokes can be moved, recoloured, copied or deleted ----------
  const mark = document.createElement('div'); mark.className = 'chosen';
  function frameSel([dx, dy] = [0, 0]) {
    const b = bounds(sel.list), [w, h] = sizes[sel.i];
    mark.style.cssText = `left:${(b[0] + dx - 4) / w * 100}%;top:${(b[1] + dy - 4) / h * 100}%;width:${(b[2] - b[0] + 8) / w * 100}%;height:${(b[3] - b[1] + 8) / h * 100}%`;
  }
  function pick(next) {
    sel = next; mark.remove();
    if (sel) { els[sel.i].append(mark); frameSel(); const r = mark.getBoundingClientRect(); if (!docked()) openAt(r.left + r.width / 2, r.bottom); }
    paint();
  }
  function swapSel(f, copy) {
    const {i, list} = sel, before = pages.get(i) || [], made = list.map(f).filter(Boolean), of = new Map(list.map((q, n) => [q, made[n]]));
    commit(i, before, copy ? [...before, ...made] : before.flatMap(q => of.has(q) ? of.get(q) || [] : q));
    sel = null; if (shown.has(i)) show(i); pick(made.length ? {i, list: made} : null);
  }

  // ---------- ruler: one finger moves it, two turn it, and the Pencil follows its edge ----------
  const HALF = 34, fingers = new Map(), rule = {x: 0, y: 0, a: -20};
  const place = () => { ruler.style.transform = `translate(${rule.x}px,${rule.y}px) translate(-50%,-50%) rotate(${rule.a}deg)`; const d = Math.round(Math.abs(((rule.a % 180) + 180) % 180)); ruler.firstChild.textContent = (d > 90 ? 180 - d : d) + '°'; };
  function edgeAt([x, y]) {
    if (ruler.hidden) return null;
    const r = root.getBoundingClientRect(), a = rule.a * Math.PI / 180, n = [-Math.sin(a), Math.cos(a)], c = [r.left + rule.x, r.top + rule.y], d = (x - c[0]) * n[0] + (y - c[1]) * n[1];
    if (Math.abs(d) > HALF + 16) return null;
    const k = d < 0 ? -HALF : HALF;
    return {at: [c[0] + n[0] * k, c[1] + n[1] * k], dir: [n[1], -n[0]]};
  }
  const along = ([x, y], {at, dir}) => { const k = (x - at[0]) * dir[0] + (y - at[1]) * dir[1]; return [at[0] + dir[0] * k, at[1] + dir[1] * k]; };
  const pose = () => { const [a, b] = [...fingers.values()]; return b ? {x: (a[0] + b[0]) / 2, y: (a[1] + b[1]) / 2, a: Math.atan2(b[1] - a[1], b[0] - a[0]) * 180 / Math.PI} : {x: a[0], y: a[1], a: 0}; };

  const on = (el, type, f, more) => el.addEventListener(type, f, {signal: off.signal, ...more});
  on(ruler, 'pointerdown', e => { if (e.pointerType !== 'pen' && fingers.size < 2) { fingers.set(e.pointerId, [e.clientX, e.clientY]); try { ruler.setPointerCapture(e.pointerId); } catch { /* already lifted */ } } });
  on(ruler, 'pointermove', e => {
    if (!fingers.has(e.pointerId)) return;
    const a = pose(); fingers.set(e.pointerId, [e.clientX, e.clientY]); const b = pose();
    rule.x = Math.max(0, Math.min(root.clientWidth, rule.x + b.x - a.x)); rule.y = Math.max(0, Math.min(root.clientHeight, rule.y + b.y - a.y)); rule.a += ((b.a - a.a + 540) % 360) - 180; place();
  });
  for (const type of ['pointerup', 'pointercancel']) on(ruler, type, e => fingers.delete(e.pointerId));
  on(root, 'pointerdown', e => {
    const sheet = e.pointerType === 'pen' && e.button <= 0 && (e.target.closest('.sheet') || e.target.closest('.ruler') && document.elementsFromPoint(e.clientX, e.clientY).find(x => x.matches('.sheet')));
    if (!sheet || now) return;
    const i = +sheet.dataset.i, tool = pref.tool, before = pages.get(i) || [], b = scroll.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    if (live.width !== Math.round(b.width * dpr) || live.height !== Math.round(b.height * dpr)) { live.width = Math.round(b.width * dpr); live.height = Math.round(b.height * dpr); }
    live.classList.toggle('hi', tool === 'hi');
    if (!docked()) palette.hidden = true;
    const down = [e.clientX, e.clientY], at = point(down, els[i].getBoundingClientRect(), sizes[i]);
    now = {id: e.pointerId, i, before, down};
    if (tool === 'rub') Object.assign(now, {rub: true, list: before});
    else if (tool === 'lasso') {
      const box = sel?.i === i && bounds(sel.list);
      if (box && at[0] > box[0] - 6 && at[0] < box[2] + 6 && at[1] > box[1] - 6 && at[1] < box[3] + 6) Object.assign(now, {move: true, from: at, box}); else { pick(null); now.loop = []; }
    } else Object.assign(now, {edge: edgeAt(down), even: tool === 'line', s: {t: tool === 'hi' ? 'hi' : 'pen', c: colour(tool), w: WIDTHS[tool][pref[tool][1]], ...(tool === 'lead' && {o: .6}), p: []}});
    clearTimeout(timer); timer = setTimeout(() => {  // held still: this is not a stroke, it asks for the palette
      if (!now) return;
      if (now.rub && changed(now.before, now.list)) return;  // it is already rubbing something out
      now = null; wipe(); openAt(...down);
    }, 550);
    extend(e); redraw();
  });
  on(window, 'pointermove', e => { if (now?.id === e.pointerId) { extend(e); frame ||= requestAnimationFrame(redraw); } });
  on(window, 'pointerup', e => { if (now?.id === e.pointerId) end(); });
  on(window, 'pointercancel', e => { if (now?.id === e.pointerId) end(); });  // keep what was drawn so far
  // the Pencil must not scroll the page, and neither may the hand resting on it while writing.
  // Safari also drops quick strokes unless touchmove is refused
  for (const type of ['touchstart', 'touchmove']) on(root, type, e => {
    if (e.cancelable && (now || [...e.changedTouches].some(t => t.touchType === 'stylus')) && e.target.closest?.('.sheet,.ruler')) e.preventDefault();
  }, {passive: false});
  on(document, 'visibilitychange', () => document.hidden && end());  // leaving the app mid-stroke keeps it
  on(window, 'pagehide', end);

  // ---------- buttons ----------
  const docked = () => !palette.hidden && palette.classList.contains('dock');
  function openAt(x, y) {  // beside the Pencil's tip, inside the page area
    const r = root.getBoundingClientRect();
    palette.classList.remove('dock'); palette.hidden = false; paint();
    const w = palette.offsetWidth, h = palette.offsetHeight, up = y - r.top - h - 18;
    palette.style.left = Math.max(8, Math.min(r.width - w - 8, x - r.left - w / 2)) + 'px';
    palette.style.top = Math.max(8, up > 8 ? up : Math.min(r.height - h - 8, y - r.top + 18)) + 'px';
  }
  function dock(open) { palette.classList.add('dock'); palette.style.cssText = ''; palette.hidden = !open; }
  function paint() {
    const t = pref.tool, rub = t === 'rub', lasso = t === 'lasso', from = lasso ? 'pen' : t;
    $$('[data-t]').forEach(b => {
      b.setAttribute('aria-pressed', b.dataset.t === t);
      if (paints(b.dataset.t) && pref[b.dataset.t]) b.style.setProperty('--tip', b.dataset.t === 'rub' ? '' : colour(b.dataset.t));
    });
    $('.cols').hidden = rub || lasso && !sel; $('.wide').hidden = lasso || rub && !pref.part; $('.how').hidden = !rub; $('.sel').hidden = !lasso || !sel;
    if (!rub) {
      const c = lasso ? sel?.list[0].c : colour(t), own = !paints(from).includes(c);
      $$('[data-c]').forEach((b, n) => { b.firstChild.style.background = paints(from)[n]; b.setAttribute('aria-pressed', paints(from)[n] === c); });
      $('.own').classList.toggle('on', own); if (c) $('.own input').value = c;
    }
    if (!lasso) $$('[data-w]').forEach((b, n) => { b.firstChild.style.height = (rub ? [8, 14, 24] : [3, 7, 12])[n] + 'px'; b.setAttribute('aria-pressed', n === pref[t][1]); });
    $$('[data-e]').forEach(b => b.setAttribute('aria-pressed', !!b.dataset.e === pref.part));
    $('[data-r]').setAttribute('aria-pressed', !ruler.hidden);
    $('[data-p]').setAttribute('aria-expanded', !palette.hidden);
    const other = rub ? pref.last : 'rub', swap = $('[data-swap]');
    if (swap.dataset.swap !== other) { swap.dataset.swap = other; swap.innerHTML = tall(TIPS[other][1]); swap.setAttribute('aria-label', 'Switch to ' + TIPS[other][0].toLowerCase().split(':')[0]); }
    if (other !== 'rub' && pref[other]) swap.style.setProperty('--tip', colour(other));
    $('[data-u=undo]').disabled = !undo.length; $('[data-u=redo]').disabled = !redo.length;
  }
  const keep = () => { try { localStorage.setItem('ink', JSON.stringify(pref)); } catch { /* the choice just is not remembered */ } paint(); };
  const use = t => { if (t === 'rub' && pref.tool !== 'rub') pref.last = pref.tool; pref.tool = t; if (sel) pick(null); keep(); };
  const tint = c => { if (pref.tool === 'lasso') { if (sel) swapSel(q => ({...q, c: typeof c === 'number' ? COLOURS[q.t][c] : c})); } else { pref[pref.tool][0] = c; keep(); } };
  $$('[data-t]').forEach(b => b.onclick = () => use(b.dataset.t));
  $('[data-swap]').onclick = () => use(pref.tool === 'rub' ? pref.last : 'rub');
  $$('[data-c]').forEach(b => b.onclick = () => tint(+b.dataset.c));
  $('.own input').onchange = e => tint(e.target.value);
  $$('[data-w]').forEach(b => b.onclick = () => { pref[pref.tool][1] = +b.dataset.w; keep(); });
  $$('[data-e]').forEach(b => b.onclick = () => { pref.part = !!b.dataset.e; keep(); });
  $('[data-r]').onclick = () => { ruler.hidden = !ruler.hidden; if (!ruler.hidden) { rule.x = root.clientWidth / 2; rule.y = root.clientHeight * .4; place(); } paint(); };
  $('[data-p]').onclick = () => { pref.open = !docked(); dock(pref.open); keep(); };
  $('[data-s=copy]').onclick = () => swapSel(q => shift(q, 14, 14), true);
  $('[data-s=drop]').onclick = () => swapSel(() => null);
  $('[data-u=undo]').onclick = () => step(undo, redo, 'before');
  $('[data-u=redo]').onclick = () => step(redo, undo, 'after');
  const bar = new ResizeObserver(() => root.style.setProperty('--bar', $('.tools').offsetHeight + 'px')); bar.observe($('.tools'));  // it takes two rows when space is short
  dock(pref.open); paint();

  // undo steps from before a backup was loaded would remove what it brought back
  const reset = (i, list) => { pick(null); pages.set(i, list); undo = []; redo = []; if (shown.has(i)) show(i); paint(); };
  return {show, hide, reset, busy: () => !!now, stop() { end(); clearTimeout(timer); bar.disconnect(); off.abort(); live.width = 0; }};
}
