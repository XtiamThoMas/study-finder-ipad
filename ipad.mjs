// What app.py does on the PC, done inside the iPad: storage, topics, adding books, and the page viewer.
import * as pdfjs from './pdfjs/pdf.min.mjs';
import {inkLayer, isStroke, TOOLS, PALETTE} from './ink.mjs';
import {clean, Index, readPdf, pageLines, findLine} from './engine.mjs';

const at = p => new URL('pdfjs/' + p, import.meta.url).href, $ = id => document.getElementById(id);
pdfjs.GlobalWorkerOptions.workerSrc = at('pdf.worker.min.mjs');
const openPdf = data => pdfjs.getDocument({data, cMapUrl: at('cmaps/'), cMapPacked: true, standardFontDataUrl: at('standard_fonts/'), wasmUrl: at('wasm/'), iccUrl: at('iccs/')}).promise;

// In the installed iPad app (native/App.swift) files are kept, pages drawn and the Pencil handled by the app itself
const app = window.webkit?.messageHandlers?.app, call = (op, more) => app.postMessage({op, ...more});
const stored = async path => { const r = await fetch('/data/' + path.split('/').map(encodeURIComponent).join('/')); if (!r.ok) throw Error('This book is missing on the iPad. Add it again.'); return r; };
const base64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result.slice(r.result.indexOf(',') + 1)); r.onerror = () => no(r.error); r.readAsDataURL(blob); });

// ---------- storage ----------
let db, topics = [], books = [], index;
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const run = async (stores, work) => {
  const tx = db.transaction(stores, 'readwrite');
  const done = new Promise((ok, no) => { tx.oncomplete = ok; tx.onabort = () => no(tx.error?.name === 'QuotaExceededError' ? Error('The iPad is out of storage space.') : tx.error || Error('Could not save.')); });
  work(...stores.map(s => tx.objectStore(s))); tx.commit?.();  // now, so closing the app this instant loses nothing
  await done;
};
const ready = (async () => {
  if (app) {
    const has = await call('list');
    // shortcut: topics that come with the app are used until the first change here, so new ones reach the iPad as a study pack
    [topics, books] = await Promise.all([has.topics ? stored('topics.json').then(r => r.json()) : [], Promise.all(has.books.map(f => stored(`books/${f}.json`).then(r => r.json())))]);
    index = new Index(books); return;
  }
  const r = indexedDB.open('study-finder', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('books', {keyPath: 'file'}); r.result.createObjectStore('pdfs'); r.result.createObjectStore('kv'); };
  db = await req(r);
  const tx = db.transaction(['books', 'kv']);
  [books, topics] = await Promise.all([req(tx.objectStore('books').getAll()), req(tx.objectStore('kv').get('topics')).then(t => t || [])]);
  index = new Index(books);
})();
const writeTopics = async items => { await (app ? call('write', {path: 'topics.json', text: JSON.stringify(items)}) : run(['kv'], kv => kv.put(items, 'topics'))); topics = items; };
async function addBook(book, data) {
  if (app) {
    const size = 3 << 20, blob = new Blob([data]);
    for (let at = 0; at < blob.size; at += size) await call('write', {path: 'books/' + book.file, b64: await base64(blob.slice(at, at + size)), first: !at, last: at + size >= blob.size});
    await call('write', {path: `books/${book.file}.json`, text: JSON.stringify(book)});
  } else await run(['books', 'pdfs'], (b, p) => { b.put(book); p.put(data, book.file); });
  books = [...books.filter(b => b.file !== book.file), book].sort((a, b) => a.file < b.file ? -1 : 1);
}

// handwriting: one record per page, kept apart from books and topics, so loading a pack again never touches it
const loadInk = async file => {
  const range = IDBKeyRange.bound(['ink', file], ['ink', file, []]), kv = db.transaction('kv').objectStore('kv');
  const [keys, lists] = await Promise.all([req(kv.getAllKeys(range)), req(kv.getAll(range))]);
  return new Map(keys.map((k, n) => [k[2], lists[n]]));
};
let asked = false;
async function saveInk(file, i, strokes) {
  if (!asked) { asked = true; navigator.storage?.persist?.(); }
  try { await run(['kv'], kv => strokes.length ? kv.put(strokes, ['ink', file, i]) : kv.delete(['ink', file, i])); }
  catch (e) { const m = $('msg'); m.textContent = 'Your writing was not saved. ' + e.message; m.className = 'bad'; m.hidden = false; }
}

// ---------- backup of the writing ----------
const INK = 'SFINK1\n', INK2 = 'SFINK2\n';  // 2 = Apple's own drawings, made by the installed app
const allInk = async () => {
  const range = IDBKeyRange.bound(['ink'], ['ink', []]), kv = db.transaction('kv').objectStore('kv');
  const [keys, lists] = await Promise.all([req(kv.getAllKeys(range)), req(kv.getAll(range))]);
  return keys.map(([, file, i], n) => [file, i, lists[n]]);
};
/** Hands one file to the iPad's share sheet. Returns what to tell the reader, or nothing if they cancelled. */
export async function backup() {
  await ready;
  const day = `Study Finder writing ${new Date().toLocaleDateString('sv')}.json`;
  if (app) {
    const ink = await call('ink'), n = Object.keys(ink).length;
    if (!n) throw Error('There is no writing to back up yet.');
    return await call('export', {name: day, text: INK2 + JSON.stringify({ink, topics})}) ? `Backup made: writing in ${n} ${n === 1 ? 'book' : 'books'}.` : undefined;
  }
  const ink = await allInk();
  if (!ink.length) throw Error('There is no writing to back up yet.');
  const name = day;
  const file = new File([INK + JSON.stringify({ink, topics})], name, {type: 'application/json'});
  if (navigator.canShare?.({files: [file]})) {
    try { await navigator.share({files: [file]}); } catch (e) { if (e.name === 'AbortError') return; throw Error('The backup was not saved. Tap the button again.'); }
  } else {
    const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  return `Backup made: ${ink.length} ${ink.length === 1 ? 'page' : 'pages'} of writing.`;
}
async function addTopics(more, n) {
  await writeTopics([...topics, ...more.filter(t => !topics.some(x => x.id === t.id))]);
  return {note: `Writing loaded: ${n} ${n === 1 ? 'book' : 'books'}.`};
}
async function restore2(data) {
  if (!app) throw Error('This backup is from the installed app, and only opens there.');
  let d;
  try { d = JSON.parse(data); if (!d.topics.every(t => t.id && t.name && t.folder && t.group) || !Object.values(d.ink).every(x => typeof x === 'string')) throw 0; } catch { throw Error('This backup file is damaged.'); }
  for (const [file, drawing] of Object.entries(d.ink)) await call('merge', {file, data: drawing});
  return addTopics(d.topics, Object.keys(d.ink).length);
}
/** Adds a backup's writing to what is here. Nothing on the iPad is replaced or removed. */
async function restore(data) {
  let d;
  try {
    d = JSON.parse(data);
    if (!d.ink.every(([f, i, s]) => typeof f === 'string' && Number.isInteger(i) && i >= 0 && s.length && s.every(isStroke)) || !d.topics.every(t => t.id && t.name && t.folder && t.group)) throw 0;
  } catch { throw Error('This backup file is damaged.'); }
  if (app) {
    const files = new Map();
    for (const [f, i, s] of d.ink) files.set(f, [...files.get(f) || [], [i, s]]);
    for (const [file, pages] of files) await call('old', {file, pages});
    return addTopics(d.topics, files.size);
  }
  const here = new Map((await allInk()).map(([f, i, s]) => [f + '|' + i, s])), merged = d.ink.map(([f, i, s]) => {
    const old = here.get(f + '|' + i) || [], have = new Set(old.map(x => JSON.stringify(x)));
    return [f, i, [...old, ...s.filter(x => !have.has(JSON.stringify(x)))]];
  });
  await run(['kv'], kv => { for (const [f, i, s] of merged) kv.put(s, ['ink', f, i]); });
  for (const [f, i, s] of merged) if (f === docFile) view?.reset(i, s);
  await writeTopics([...topics, ...d.topics.filter(t => !topics.some(x => x.id === t.id))]);
  return {note: `Writing loaded: ${merged.length} ${merged.length === 1 ? 'page' : 'pages'}.`};
}

// ---------- topics ----------
function place(d) {
  const book = d?.book || null;
  if (!book) return {book, page: null, end: null};
  const b = books.find(b => b.file === book), page = +d.page, end = +(d.end || d.page);
  if (!b) throw Error('That book is not in the app.');
  if (!(Number.isInteger(page) && Number.isInteger(end) && 1 <= page && page <= end && end <= b.pages.length)) throw Error('Those pages are not in this book. Check the From and To numbers.');
  return {book, page, end};
}
async function save(d) {
  const name = clean(String(d.name || '')).slice(0, 200);
  if (!name) throw Error('Give the topic a name.');
  const or = (v, n) => clean(String(v || '')).slice(0, n);
  const item = {id: d.id || [...crypto.getRandomValues(new Uint8Array(4))].map(b => b.toString(16).padStart(2, '0')).join(''), folder: or(d.folder, 100) || 'My topics', group: or(d.group, 100) || 'My topics', name, ...place(d), find: or(d.find, 200) || name};
  if (item.book && d.also?.book) item.also = {...place(d.also), find: or(d.also.find, 200) || name};
  await writeTopics(topics.some(t => t.id === item.id) ? topics.map(t => t.id === item.id ? item : t) : [...topics, item]);
  return item;
}
async function rename({old, new: to}) {
  to = clean(String(to)).slice(0, 100);
  if (!to) throw Error('Give the folder a name.');
  if (to !== old && topics.some(t => t.folder === to)) throw Error('Another folder already has this name.');
  await writeTopics(topics.map(t => t.folder === old ? {...t, folder: to} : t));
  return {folder: to};
}

// ---------- adding books ----------
const isKalia = f => /^KALIA/i.test(f);
const MAGIC = 'SFPACK1\n', text = b => new TextDecoder().decode(b);
async function upload(name, file) {
  navigator.storage?.persist?.();  // ask the iPad not to clear the books when space runs low
  const say = t => $('addT').textContent = t;
  let first;
  if (text(await file.slice(0, INK2.length).arrayBuffer()) === INK2) return restore2(await file.slice(INK2.length).text());
  if (text(await file.slice(0, INK.length).arrayBuffer()) === INK) return restore(await file.slice(INK.length).text());
  if (text(await file.slice(0, 8).arrayBuffer()) === MAGIC) {
    let head, pos;
    try {
      const n = new DataView(await file.slice(8, 12).arrayBuffer()).getUint32(0, true);
      head = JSON.parse(text(await file.slice(12, 12 + n).arrayBuffer())); pos = 12 + n;
      if (pos + head.books.reduce((s, b) => s + b.size, 0) !== file.size) throw 0;
    } catch { throw Error('This study pack is incomplete. Copy it to the iPad again.'); }
    for (const [k, {size, ...book}] of head.books.entries()) {
      say(`Copying book ${k + 1} of ${head.books.length}…`);
      await addBook(book, await file.slice(pos, pos += size).arrayBuffer());
    }
    // topics already on the iPad win, so loading the pack again never undoes your edits. It only fills in what they lack
    const fill = t => {
      const p = head.topics.find(x => x.id === t.id);
      if (!p?.book) return t;
      if (!t.book) return {...t, book: p.book, page: p.page, end: p.end, find: p.find, ...(p.also && {also: p.also})};
      const also = !t.also && [p, p.also].find(x => x?.book && isKalia(x.book) !== isKalia(t.book));
      return also ? {...t, also: {book: also.book, page: also.page, end: also.end, find: also.find}} : t;
    };
    await writeTopics([...topics.map(fill), ...head.topics.filter(t => !topics.some(x => x.id === t.id))]);
    first = head.books[0].file;
  } else {
    if (!/\.pdf$/i.test(name)) throw Error('Only PDF files and study packs can be added.');
    if (books.some(b => b.file === name)) throw Error('A book with this file name is already in the app.');
    const data = await file.arrayBuffer();
    let doc, info;
    try { doc = await openPdf(data.slice(0)); info = await readPdf(doc, (n, of) => n % 10 || say(`Reading page ${n} of ${of}…`)); }
    catch { throw Error('This PDF is damaged or password protected.'); }
    finally { doc?.loadingTask.destroy(); }
    await addBook({file: name, ...info}, data);
    first = name;
  }
  index = new Index(books);
  return {file: first};
}

export async function api(path, body) {
  await ready;
  const url = new URL(path, location.origin), q = url.searchParams;
  switch (url.pathname) {
    case '/api/state': return {topics, books: books.map(b => ({file: b.file, pages: b.pages.length, shift: b.shift, searchable: b.pages.reduce((s, p) => s + p.t.length, 0) > 40 * b.pages.length}))};
    case '/api/search': return index.search(q.get('q').slice(0, 200));
    case '/api/save': return save(body);
    case '/api/rename-folder': return rename(body);
    case '/api/delete': await writeTopics(topics.filter(t => t.id !== body.id)); return {ok: true};
    case '/api/upload': return upload(q.get('name'), body);
  }
  throw Error('Not found');
}

// ---------- page viewer: Safari cannot open a PDF at a page or mark a line, so pages are drawn here ----------
let doc = null, docFile = '', turn = 0, view = null;
const narrow = () => innerWidth < 900;
const page = document.body.classList;
const wide = on => { page.toggle('wide', on); page.remove('full'); };

const layout = () => {
  const r = $('pane').getBoundingClientRect(), typing = document.activeElement?.matches('input,select') || false;
  return call('layout', {x: r.left, y: r.top, w: r.width, h: r.height, modal: !!document.querySelector('dialog[open]'), typing, list: page.contains('full') || page.contains('wide')});
};
if (app) {
  page.add('native');
  new ResizeObserver(layout).observe($('pane'));
  const changes = new MutationObserver(layout);
  document.querySelectorAll('dialog').forEach(d => changes.observe(d, {attributeFilter: ['open']}));
  changes.observe(document.body, {attributeFilter: ['class']});
  addEventListener('focusin', layout); addEventListener('focusout', () => setTimeout(layout));
  window.sfList = () => wide(false);
  window.sfPage = n => { const b = books.find(b => b.file === docFile); if (b) $('where').textContent = $('where').textContent.replace(/p\. -?\d+$/, 'p. ' + (n + b.shift)); };
  window.sfFail = t => { const m = $('msg'); m.textContent = t; m.className = 'bad'; m.hidden = false; };
}

export function close() { if (app) call('close'); turn++; view?.stop(); view = null; wide(false); }

export async function open(file, page, find) {
  const n = ++turn, book = books.find(b => b.file === file);
  if (docFile !== file) {
    view?.stop(); view = null;
    const old = doc; doc = null; docFile = ''; old?.loadingTask.destroy();
    const data = app ? await (await stored('books/' + file)).arrayBuffer() : await req(db.transaction('pdfs').objectStore('pdfs').get(file));
    if (!data) throw Error('This book is missing on the iPad. Add it again.');
    const d = await openPdf(data);
    if (n !== turn) return d.loadingTask.destroy();
    doc = d; docFile = file;
  }
  if (app) {
    document.activeElement?.blur();
    if (narrow()) wide(true);
    const p = await doc.getPage(page), line = findLine(pageLines(await p.getTextContent(), p.getViewport({scale: 1})), find);
    if (n !== turn) return;
    $('pane').replaceChildren(); await layout(); await call('open', {file, page});
    if (line) await call('mark', {page, x0: line.x0, y0: line.y0, x1: line.x1, y1: line.y1});
    return;
  }
  view?.stop(); view = null;
  const pages = await loadInk(file);
  if (n !== turn) return;
  if (narrow()) wide(true);
  view = viewer(doc, book, page, find, pages);
  $('pane').replaceChildren(view.root);
  await view.start();
}

function viewer(doc, book, target, find, pages) {
  const root = document.createElement('div'); root.className = 'pv';
  root.innerHTML = `<div class="scroll" tabindex="0" role="region" aria-label="Book pages"><div class="sheets"></div></div>
   <div class="tools"><button id="side" aria-label="Show or hide the topic list"><svg class="i" viewBox="0 0 24 24"><path d="M4 5h16v14H4zM10 5v14"/></svg></button>
   <button data-z="-1" aria-label="Zoom out"><svg class="i" viewBox="0 0 24 24"><path d="M5 12h14"/></svg></button><output></output>
   <button data-z="1" aria-label="Zoom in"><svg class="i" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button>${TOOLS}</div>${PALETTE}`;
  const scroll = root.querySelector('.scroll'), sheets = root.querySelector('.sheets'), out = root.querySelector('output');
  const near = new Set(), jobs = new Map();
  let zoom = 1, width = 0, spot = {p: target - 1, f: 0}, dead = false, timer, pinch, lastY = 0;
  const els = book.sizes.map(([w, h], i) => {
    const e = document.createElement('div'); e.className = 'sheet'; e.dataset.i = i; e.style.aspectRatio = `${w}/${h}`; sheets.append(e); return e;
  });

  const ink = inkLayer({root, scroll, els, sizes: book.sizes, pages, save: (i, strokes) => saveInk(book.file, i, strokes)});

  async function draw(i) {
    const e = els[i], dpr = devicePixelRatio || 1, [w, h] = book.sizes[i];
    // shortcut: 8 million pixels a page keeps iPad memory safe, raise it if zoomed text looks soft
    const px = Math.round(Math.min(e.clientWidth * dpr, Math.sqrt(8e6 * w / h)));
    if (!px || e.dataset.px == px || jobs.get(i)?.px === px) return;
    jobs.get(i)?.task?.cancel();
    const job = {px}; jobs.set(i, job);
    try {
      const page = await doc.getPage(i + 1);
      if (dead || jobs.get(i) !== job) return;
      const vp = page.getViewport({scale: px / page.getViewport({scale: 1}).width}), c = document.createElement('canvas');
      c.width = px; c.height = Math.round(vp.height);
      job.task = page.render({canvas: c, viewport: vp}); await job.task.promise;
      if (dead || jobs.get(i) !== job) { c.width = 0; return; }
      drop(e); e.prepend(c); e.dataset.px = px;
    } catch (x) { if (x?.name !== 'RenderingCancelledException') console.error(x); }
    finally { if (jobs.get(i) === job) jobs.delete(i); }
  }
  // Safari frees canvas memory only once its size is zero
  const drop = e => { const c = e.querySelector('canvas'); if (c) { c.width = 0; c.remove(); } delete e.dataset.px; };
  const seen = new IntersectionObserver(list => {
    for (const x of list) {
      const i = +x.target.dataset.i;
      if (x.isIntersecting) { near.add(i); draw(i); ink.show(i); } else { near.delete(i); ink.hide(i); jobs.get(i)?.task?.cancel(); jobs.delete(i); drop(x.target); }
    }
  }, {root: scroll, rootMargin: '60% 0px'});

  const pageAt = y => {
    let lo = 0, hi = els.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; els[m].offsetTop <= y ? lo = m : hi = m - 1; }
    return lo;
  };
  const where = () => {  // the page, and how far down it, at a third of the screen
    const y = scroll.scrollTop + scroll.clientHeight / 3, lo = pageAt(y);
    spot = {p: lo, f: (y - els[lo].offsetTop) / els[lo].offsetHeight};
    out.textContent = 'p. ' + (lo + 1 + book.shift);
  };
  const back = () => { scroll.scrollTop = lastY = els[spot.p].offsetTop + spot.f * els[spot.p].offsetHeight - scroll.clientHeight / 3; };
  const redraw = () => { clearTimeout(timer); timer = setTimeout(() => near.forEach(draw), 180); };
  function zoomTo(z, cx = scroll.clientWidth / 2, cy = scroll.clientHeight / 2) {
    // keep the same spot of the same page under the fingers
    const e = els[pageAt(scroll.scrollTop + cy)], fx = (scroll.scrollLeft + cx - e.offsetLeft) / e.offsetWidth, fy = (scroll.scrollTop + cy - e.offsetTop) / e.offsetHeight;
    zoom = Math.min(4, Math.max(1, z)); sheets.style.width = zoom * 100 + '%';
    scroll.scrollLeft = e.offsetLeft + fx * e.offsetWidth - cx; scroll.scrollTop = e.offsetTop + fy * e.offsetHeight - cy; lastY = scroll.scrollTop; redraw();
  }
  scroll.addEventListener('scroll', () => {
    if (scroll.clientWidth === width) where();
    // reading on hides the controls in full page; scrolling back a little brings them back
    const move = scroll.scrollTop - lastY;
    if (Math.abs(move) > 12) { root.classList.toggle('quiet', move > 0); lastY = scroll.scrollTop; }
  }, {passive: true});
  scroll.addEventListener('click', () => root.classList.toggle('quiet'));  // a tap on the page does the same
  const size = new ResizeObserver(() => { if (scroll.clientWidth !== width) { width = scroll.clientWidth; root.classList.remove('quiet'); back(); redraw(); } });

  root.querySelectorAll('[data-z]').forEach(b => b.onclick = () => zoomTo(zoom * (b.dataset.z > 0 ? 1.25 : .8)));
  root.querySelector('#side').onclick = () => page.contains('full') || page.contains('wide') ? wide(false) : page.add('full');
  // Safari's own pinch events: stretch the picture while fingers move, then draw it sharp
  scroll.addEventListener('gesturestart', e => { e.preventDefault(); if (ink.busy()) return; const r = scroll.getBoundingClientRect(); pinch = {x: e.clientX - r.left, y: e.clientY - r.top}; sheets.style.transformOrigin = `${scroll.scrollLeft + pinch.x}px ${scroll.scrollTop + pinch.y}px`; });
  scroll.addEventListener('gesturechange', e => { e.preventDefault(); if (pinch) { pinch.k = Math.min(4 / zoom, Math.max(1 / zoom, e.scale)); sheets.style.transform = `scale(${pinch.k})`; } });
  scroll.addEventListener('gestureend', e => { e.preventDefault(); sheets.style.transform = ''; if (pinch?.k) zoomTo(zoom * pinch.k, pinch.x, pinch.y); pinch = null; });

  return {
    root, reset: ink.reset,
    async start() {
      width = scroll.clientWidth;
      const page = await doc.getPage(target), vp = page.getViewport({scale: 1}), line = findLine(pageLines(await page.getTextContent(), vp), find), e = els[target - 1];
      if (dead) return;
      let top = 0;
      if (line) {
        const m = document.createElement('i'), pc = (v, of) => v / of * 100 + '%';
        m.className = 'hit'; m.style.cssText = `left:${pc(line.x0 - 3, vp.width)};top:${pc(line.y0, vp.height)};width:${pc(line.x1 - line.x0 + 6, vp.width)};height:${pc(line.y1 - line.y0, vp.height)}`;
        e.append(m); top = Math.max(0, line.y0 - 60) / vp.height * e.offsetHeight;
      }
      scroll.scrollTop = lastY = e.offsetTop + top; where();
      await draw(target - 1);
      if (dead) return;
      els.forEach(x => seen.observe(x)); size.observe(scroll);
    },
    stop() { ink.stop(); dead = true; clearTimeout(timer); seen.disconnect(); size.disconnect(); jobs.forEach(j => j.task?.cancel()); els.forEach(drop); },
  };
}

// ---------- first run ----------
document.addEventListener('touchstart', () => {}, {passive: true});  // lets buttons show their pressed look in Safari
if (!app && navigator.standalone === false && navigator.maxTouchPoints > 1) document.body.classList.add('browser');
const hello = $('hello');  // kept, because an open page takes its place on screen
export const welcome = () => {
  const empty = !books.length;
  hello.querySelector('h1').innerHTML = empty ? 'Add your <mark>study pack</mark>' : 'Open a folder, then <mark>tap a topic</mark>';
  hello.querySelector('p').textContent = empty ? 'Tap “Add a book, pack or backup”, choose Files, then pick “Study Finder.studypack”.' : 'To add a topic, type it in the search box, open the right result, then press Save topic.';
};
if (navigator.serviceWorker) navigator.serviceWorker.register('sw.js').catch(e => console.error(e));
