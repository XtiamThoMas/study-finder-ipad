// Port of the book reader, search and highlight code in ../app.py. Change both together; test.mjs compares them.
const STOP = new Set('a an the of and or in on for to its is are vs with by from'.split(' '));
const CONTENTS = /\.{5,}/;  // dotted lines are the contents list, not the topic itself

// some PDFs mark a space between words with two invisible characters, and use single ones for nothing
export const clean = s => s.replace(/\u200b\u200b/g, ' ').replace(/\u200b/g, '').normalize('NFKC').replace(/\p{Co}/gu, ' ').replace(/\s+/g, ' ').trim();
const words = s => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) || [];
const uniq = a => [...new Set(a)];

/** Counts, and the most common key (first seen wins a tie, as in Python's Counter). */
class Counter extends Map {
  add(k, n = 1) { this.set(k, (this.get(k) || 0) + n); }
  top() { let best = [undefined, 0]; for (const e of this) if (e[1] > best[1]) best = e; return best; }
}

// ---------- books ----------
/** Visible lines as {text, size, x0, y0, x1, y1}, measured from the page's top left. */
export function pageLines(content, viewport) {
  const [a, b, c, d, e, f] = viewport.transform, parts = [];
  for (const it of content.items) {
    if (!it.str) continue;
    const t = it.transform, x = a * t[4] + c * t[5] + e, y = b * t[4] + d * t[5] + f;
    const size = Math.hypot(t[2], t[3]), st = content.styles[it.fontName] || {};
    const up = Math.min(1.1, Math.max(.7, st.ascent || .8)), down = Math.min(.4, Math.max(.15, -(st.descent || -.2)));
    parts.push({y, x0: x, x1: x + it.width, y0: y - up * size, y1: y + down * size, text: it.str, size});
  }
  parts.sort((p, q) => p.y - q.y || p.x0 - q.x0);
  const rows = [];
  for (const p of parts) rows.length && p.y - rows.at(-1)[0].y < 2 ? rows.at(-1).push(p) : rows.push([p]);
  const out = [];
  for (const cells of rows) {
    cells.sort((p, q) => p.x0 - q.x0);
    let text = '', last = null;
    for (const p of cells) { text += (last === null || p.x0 - last < 1.5 ? '' : ' ') + p.text; last = p.x1; }
    if (!(text = clean(text))) continue;
    const ink = cells.filter(p => p.text.trim()), pick = (g, k) => g(...ink.map(p => p[k]));
    out.push({text, size: pick(Math.max, 'size'), x0: pick(Math.min, 'x0'), y0: pick(Math.min, 'y0'), x1: pick(Math.max, 'x1'), y1: pick(Math.max, 'y1')});
  }
  return out;
}

const isHeading = (text, size, body) => text.length < 160 && /[\p{L}\p{Nl}\p{No}_]{2}/u.test(text) &&
  (size > body * 1.15 || /^\d+(\.\d+)+[^\p{L}\p{N}_]/u.test(text));

/** Per page: headings and body text. Also the shift from PDF page to printed page, and page sizes. */
export async function readPdf(doc, progress = () => {}) {
  const raw = [], sizes = new Counter(), dims = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n), vp = page.getViewport({scale: 1});
    const lines = pageLines(await page.getTextContent(), vp);
    for (const l of lines) sizes.add(Math.round(l.size), l.text.length);
    raw.push(lines); dims.push([Math.round(vp.width), Math.round(vp.height)]);
    page.cleanup(); progress(n, doc.numPages);
  }
  const body = sizes.top()[0] ?? 10, shifts = new Counter();
  const pages = raw.map((lines, i) => {
    const m = lines.slice(-3).map(l => l.text).join(' ').match(/Page[^\p{L}\p{N}_]*(\d{1,4})[^\p{L}\p{N}_]*$/u) || (lines.at(-1)?.text || '').match(/^(\d{1,4})$/);
    if (m) shifts.add(m[1] - (i + 1));
    lines = lines.filter(l => !CONTENTS.test(l.text));
    return {h: lines.filter(l => isHeading(l.text, l.size, body)).map(l => l.text), t: lines.map(l => l.text).join(' ')};
  });
  const [shift, votes] = shifts.top();
  return {pages, shift: votes > pages.length / 2 ? shift : 0, sizes: dims};
}

const source = f => /^KALIA/i.test(f) ? 'KALIA' : 'MRUNAL';  // whose notes a book is

// ---------- search ----------
/** Python's difflib.SequenceMatcher(None, a, b).ratio() for short words. */
export function ratio(a, b) {
  const same = (al, ah, bl, bh) => {
    let bi = al, bj = bl, bs = 0;
    for (let i = al; i < ah; i++) for (let j = bl; j < bh; j++) {
      let k = 0; while (i + k < ah && j + k < bh && a[i + k] === b[j + k]) k++;
      if (k > bs) { bi = i; bj = j; bs = k; }
    }
    return bs ? bs + same(al, bi, bl, bj) + same(bi + bs, ah, bj + bs, bh) : 0;
  };
  return 2 * same(0, a.length, 0, b.length) / (a.length + b.length);
}
const close = (a, b) => 2 * Math.min(a.length, b.length) / (a.length + b.length) >= .84 && ratio(a, b) >= .84;

export class Index {
  constructor(books) {
    this.rows = []; this.vocab = new Set();
    for (const {file, pages} of books) pages.forEach((p, i) => {
      const ws = words(p.t), body = new Counter();
      for (const w of ws) { body.add(w); this.vocab.add(w); }
      this.rows.push({file, page: i + 1, text: p.t, flat: ws.join(' '), body, heads: p.h.map(h => { const w = words(h); return {h, flat: w.join(' '), set: new Set(w)}; })});
    });
  }
  /** Word -> weight. Covers plurals, endings and spelling slips (Phillips / Philip). */
  variants(w) {
    const out = new Map([[w, 1]]);
    if (w.length < 4) return out;
    const stem = w.endsWith('s') ? w.slice(0, -1) : w, near = [];
    for (const v of this.vocab) {
      if (v !== w && v.startsWith(stem) && v.length <= stem.length + 4) out.set(v, .9);
      if (close(v, w)) near.push([ratio(v, w), v]);
    }
    near.sort((p, q) => q[0] - p[0] || (q[1] > p[1] ? 1 : -1));
    for (const [, v] of near.slice(0, 6)) if (!out.has(v)) out.set(v, .7);
    return out;
  }
  search(q, limit = 12) {
    q = clean(q);
    const ws = uniq(words(q)).filter(w => !STOP.has(w)).slice(0, 12);
    if (!ws.length) return [];
    const vs = ws.map(w => this.variants(w)), phrase = words(q).join(' '), hits = [], sum = a => a.reduce((x, y) => x + y, 0);
    const weight = (v, has) => { let m = 0; for (const [x, wt] of v) if (wt > m && has.has(x)) m = wt; return m; };
    // rare words matter more than words found on every page
    const idf = vs.map(v => Math.log(1 + this.rows.length / (1 + this.rows.filter(r => weight(v, r.body)).length)));
    for (const r of this.rows) {
      const found = vs.map(v => weight(v, r.body));
      if (!found.some(Boolean)) continue;
      let score = sum(vs.map((v, k) => idf[k] * found[k] * (1 + .15 * Math.log1p(sum([...v.keys()].map(x => r.body.get(x) || 0))))));
      if (ws.length > 1 && r.flat.includes(phrase)) score *= 2;
      let best = 0, heading = '';
      for (const {h, flat, set} of r.heads) {
        const got = vs.map(v => weight(v, set));
        let s = sum(got.map((g, k) => g * idf[k])) * 3 * (.6 + .4 * Math.min(1, ws.length / Math.max(1, [...set].filter(w => !STOP.has(w)).length)));
        s *= got.filter(Boolean).length / ws.length;  // half a match is weak
        if (ws.length > 1 && flat.includes(phrase)) s *= 1.4;
        if (s > best) { best = s; heading = h; }
      }
      const coverage = found.filter(Boolean).length / ws.length;
      hits.push({rank: (score + best) * coverage ** 2, book: r.file, page: r.page, heading, text: r.text, all: coverage === 1});
    }
    hits.sort((p, q) => q.rank - p.rank || (p.book < q.book ? -1 : p.book > q.book ? 1 : p.page - q.page));
    // the best hits, plus the other teacher's best page if all of them are from one teacher
    const top = hits.slice(0, limit), have = new Set(top.map(h => source(h.book)));
    const other = hits.slice(limit).find(h => h.all && !have.has(source(h.book)));
    return (other ? [...top, other] : top).map(({book, page, heading, text, all}) => ({book, page, heading, all, snippet: this.snippet(text, vs)}));
  }
  snippet(text, vs) {
    for (const v of vs) for (const [w] of [...v].sort((p, q) => q[1] - p[1])) {
      const m = new RegExp(`(?<![\\p{L}\\p{N}_])${w}(?![\\p{L}\\p{N}_])`, 'iu').exec(text);
      if (m) return text.slice(Math.max(0, m.index - 60), m.index + w.length + 90).trim();
    }
    return text.slice(0, 150);
  }
}

// ---------- highlight ----------
/** The line on this page that best matches the topic, or null. */
export function findLine(all, find) {
  const want = uniq(words(find)).filter(w => !STOP.has(w)), phrase = words(find).join('');
  const lines = all.slice(0, -1).filter(l => !CONTENTS.test(l.text));  // last line is the footer
  if (!want.length || !lines.length) return null;
  const sizes = new Counter(); for (const l of lines) sizes.add(Math.round(l.size), l.text.length);
  const body = sizes.top()[0];
  let best = 0, line = null;
  for (const l of lines) {
    const have = words(l.text);
    if (!have.length) continue;
    const hit = want.filter(w => have.some(h => h === w || w.length > 3 && (h.startsWith(w.replace(/s+$/, '')) || close(w, h)))).length / want.length;
    const whole = have.join('').includes(phrase);
    if (hit < .5 && !whole) continue;
    const score = hit + whole + .3 * isHeading(l.text, l.size, body) + .2 * Math.min(1, want.length / have.length);
    if (score > best) { best = score; line = l; }
  }
  return line;
}
