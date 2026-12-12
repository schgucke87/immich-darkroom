import { Renderer, parseProxy } from './shader.js';
import { buildQuickProxy, loadImage } from './quickproxy.js';
import { initTools } from './tools.js';
import { outToSrc, srcToOut, geoMatrix, applyH } from './geo.js';
import { initLocal } from './local.js';
import { initManage, renderKeywords, keywordsDialog, exportDialog, compareView, mergeDialog, denoiseDialog, loadTags, tagName } from './manage.js';
import {
  defaultRecipe, mergeRecipe, clone, curveLut, wbMult, wbFromNeutral, isDefaultCurve,
  HSL_NAMES, HSL_COLORS,
} from './recipe.js';

// ====================================================================== utils
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const h = (tag, attrs = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === 'class') el.className = v;
    else if (k === 'style') el.style.cssText = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined) el.append(c.nodeType ? c : document.createTextNode(c));
  return el;
};
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

function toLogin() {
  location.href = '/login?next=' + encodeURIComponent(location.pathname + location.hash);
}
/** fetch() that sends the user to the login page when the session expired */
async function authFetch(path, opts) {
  const r = await fetch(path, opts);
  if (r.status === 401) {
    const j = await r.clone().json().catch(() => ({}));
    if (j.login) { toLogin(); throw new Error('Nicht angemeldet'); }
  }
  return r;
}

async function api(path, opts = {}) {
  const o = { ...opts, headers: { ...(opts.headers || {}) } };
  if (o.json !== undefined) { o.body = JSON.stringify(o.json); o.headers['content-type'] = 'application/json'; delete o.json; }
  const r = await authFetch(path, o);
  if (!r.ok) {
    let msg = r.statusText;
    try { const j = await r.json(); msg = j.error || j.detail || msg; } catch { /* ignore */ }
    throw new Error(msg);
  }
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r;
}

function toast(msg, { error = false, ms = 4000, html = false } = {}) {
  const t = $('#toast');
  if (html) t.innerHTML = msg; else t.textContent = msg;
  t.classList.toggle('err', error);
  t.classList.remove('hidden');
  clearTimeout(toast._t);
  toast._t = setTimeout(() => t.classList.add('hidden'), ms);
}

function getPath(o, p) { return p.split('.').reduce((a, k) => a[k], o); }
function setPath(o, p, v) {
  const ks = p.split('.'); const last = ks.pop();
  ks.reduce((a, k) => a[k], o)[last] = v;
}

const H2F = (() => {
  const t = new Float32Array(65536);
  for (let i = 0; i < 65536; i++) {
    const s = i & 0x8000 ? -1 : 1, e = (i >> 10) & 0x1f, f = i & 0x3ff;
    t[i] = e === 0 ? s * 2 ** -14 * (f / 1024) : e === 31 ? (f ? NaN : s * Infinity) : s * 2 ** (e - 15) * (1 + f / 1024);
  }
  return t;
})();

// ====================================================================== state
const S = {
  view: 'library',
  lib: { items: [], page: 1, next: null, loading: false, query: '', albumId: null, fav: false, drafts: false,
    filters: JSON.parse(sessionStorage.getItem('darkroom-filters') || '{}') },
  sel: new Set(), selecting: false, lastPick: null,
  id: null, info: null, mode: 'raw', recipe: null, px: null,
  history: [], hIndex: -1,
  zoom: 'fit', center: [0.5, 0.5],
  tool: null, before: false, status: null,
  presets: [], clipboard: null, clip: 0, hoverId: null,
};
let R = null; // renderer
const coarse = matchMedia('(any-pointer: coarse)'); // a touch screen (also in the desktop layout)
window.__darkroom = S; // for debugging / tests

// ====================================================================== routing
let tools = null;
let local = null; // masks + spot removal (local.js)
function route() {
  const m = location.hash.match(/^#\/edit\/([0-9a-f-]+)/i);
  const t = location.hash.match(/^#\/tools(?:\/([\w-]+))?/);
  const vw = location.hash.match(/^#\/view\/([0-9a-f-]+)/i);
  const al = location.hash.match(/^#\/album\/([\w-]+)/);
  const dm = location.hash.match(/^#\/day\/(\d{4}-\d\d-\d\d)/);
  if (dm) {
    if (S.lib.albumId) { S.lib.albumId = null; renderAlbumChip(); $$('#collections li, #albums li').forEach((x) => x.classList.toggle('active', x.dataset.coll === 'all')); }
    if (S.lib.filters.day !== dm[1]) { setFilters({ day: dm[1] }); renderFilterPanel(); $('#grid-wrap').scrollTop = 0; }
    showView('library');
    return;
  }
  // leaving a memory's day (back gesture, "Fotos"): all photos again
  if (!m && !vw && !t && S.lib.filters.day) { const f = { ...S.lib.filters }; delete f.day; setFilters(f); renderFilterPanel(); }
  if (al) {
    if (S.lib.albumId !== al[1]) selectCollection({ albumId: al[1] }, $(`#albums li[data-album="${al[1]}"]`) || $('#coll-album'));
    showView('library');
    return;
  }
  if (!m && !vw && !t && S.lib.albumId) selectCollection({}, $('#collections li[data-coll="all"]')); // back from an album
  if (m) { if (S.id !== m[1] || S.reload === m[1]) openAsset(m[1]); showView('develop'); }
  else if (vw) { showView('viewer'); openViewer(vw[1]); }
  else if (t) { showView('tools'); tools.open(t[1]); }
  else if (/^#\/albums/.test(location.hash)) showView('albums');
  else showView('library');
}
window.addEventListener('hashchange', route);

function showView(v) {
  if (S.view === 'develop' && v !== 'develop') leaveAsset();
  S.view = v;
  document.body.dataset.view = v;
  $('#library').classList.toggle('hidden', v !== 'library');
  $('#develop').classList.toggle('hidden', v !== 'develop');
  $('#tools').classList.toggle('hidden', v !== 'tools');
  $('#albums-view').classList.toggle('hidden', v !== 'albums');
  $('#viewer').classList.toggle('hidden', v !== 'viewer');
  $('#view-tools').classList.toggle('hidden', v !== 'viewer');
  $('#m-back').title = v === 'develop' ? 'Zurück zur Ansicht' : 'Zur Bibliothek';
  if (v === 'viewer') requestAnimationFrame(vLayout);
  if (v === 'library' && S.vid) revealCell(S.vid);
  if (v === 'albums') renderAlbumsView();
  $('#dev-tools').classList.toggle('hidden', v !== 'develop');
  const nav = v === 'viewer' || v === 'library' ? (S.lib.albumId ? 'albums' : 'library') : v; // inside an album: the Alben tab
  $$('.mode-btn, .m-nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === nav));
  if (v === 'library' || v === 'albums') S.vFromLib = false;
  if (v === 'develop') requestAnimationFrame(() => { layout(); draw(); });
  if (v === 'library' && (!S.lib.items.length || S.lib.stale)) { S.lib.stale = false; loadGrid(true); }
  else if (v === 'library') refreshDraftCount();
  if (v !== 'develop' && updates.ready) updates.apply();
}
$$('.mode-btn, .m-nav-btn').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.view === 'library') {
    if (S.view === 'library') $('#grid-wrap').scrollTo({ top: 0, behavior: 'smooth' }); // like Immich: tap again = back to the top
    if (S.view === 'viewer' && S.vFromLib && libHash() === '#/') { history.back(); return; } // no extra history entry
    location.hash = '#/';
  } else if (b.dataset.view === 'albums') {
    if (S.view === 'viewer' && S.vFromLib && S.lib.albumId) { history.back(); return; } // viewing a photo of an album: back to it
    location.hash = '#/albums';
  } else if (b.dataset.view === 'tools') location.hash = '#/tools';
  else if (S.view === 'viewer' && S.vid) editFromViewer();
  else if (S.id) location.hash = `#/edit/${S.id}`;
  else toast('Wähle zuerst ein Foto in der Bibliothek.');
}));

// ====================================================================== status
async function checkStatus() {
  const c = $('#conn');
  try {
    const s = await api('/api/status');
    S.status = s;
    $('#btn-logout').classList.toggle('hidden', !s.auth);
    c.className = 'conn ' + (s.ok ? 'ok' : 'err');
    c.title = s.ok ? `Immich ${s.immich.major}.${s.immich.minor}.${s.immich.patch} · ${s.user.name}` : `Keine Verbindung: ${s.error}`;
    if (!s.ok) toast('Keine Verbindung zu Immich: ' + s.error, { error: true, ms: 8000 });
  } catch (e) {
    c.className = 'conn err'; c.title = e.message;
  }
}

// ====================================================================== library
async function loadAlbums() {
  try {
    const al = await api('/api/albums');
    S.albums = al;
    if (S.view === 'albums') renderAlbumsView();
    queueMicrotask(renderAlbumChip);
    const ul = $('#albums'); ul.innerHTML = '';
    for (const a of al) {
      const li = h('li', { 'data-album': a.id }, h('span', {}, a.name || '(ohne Name)'), h('span', { class: 'count' }, String(a.count ?? '')));
      li.addEventListener('click', () => openAlbum(a.id));
      ul.append(li);
    }
  } catch (e) { /* ignore */ }
}

// ---------------------------------------------------------------- albums view (own tab, like the Immich app)
function renderAlbumsView() {
  const grid = $('#album-grid');
  if (!S.albums) { grid.innerHTML = '<div class="grid-more"><span class="spinner"></span></div>'; loadAlbums(); return; }
  const q = ($('#album-search').value || '').trim().toLowerCase();
  const list = S.albums.filter((a) => !q || (a.name || '').toLowerCase().includes(q));
  $('#albums-count').textContent = S.albums.length ? String(S.albums.length) : '';
  grid.innerHTML = '';
  if (!list.length) { grid.append(h('div', { class: 'grid-more' }, S.albums.length ? 'Kein Album gefunden' : 'Noch keine Alben in Immich')); return; }
  for (const a of list) {
    const card = h('button', { class: 'album-card' + (S.lib.albumId === a.id ? ' active' : ''), 'data-album': a.id, title: a.name || '' },
      h('span', { class: 'album-cover' }, a.thumb ? h('img', { src: thumbSrc(a.thumb, 'album'), alt: '', loading: 'lazy' }) : null),
      h('span', { class: 'album-name' }, a.name || '(ohne Name)'),
      h('span', { class: 'album-count muted' }, `${a.count ?? 0} ${a.count === 1 ? 'Foto' : 'Fotos'}`));
    card.addEventListener('click', () => openAlbum(a.id));
    grid.append(card);
  }
}
$('#album-search').addEventListener('input', debounce(renderAlbumsView, 150));
function openAlbum(id) {
  location.hash = `#/album/${id}`; // own history entry: the back gesture returns to where the album was opened
}
/** the library view to go back to: the open album or all photos */
const libHash = () => (S.lib.albumId ? `#/album/${S.lib.albumId}` : S.lib.filters.day ? `#/day/${S.lib.filters.day}` : '#/');
/** viewer -> library: step back in the history when we came from there (keeps album vs. photos, no extra entry) */
function backToLibrary() {
  if (S.vFromLib) history.back();
  else location.hash = libHash();
}

function renderAlbumChip() {
  const id = S.lib.albumId;
  const chip = $('#coll-album');
  const al = id && (S.albums || []).find((a) => a.id === id);
  chip.classList.toggle('hidden', !id);
  chip.innerHTML = '';
  if (!id) return;
  const x = h('span', { class: 'chip-x', title: 'Album schließen', role: 'button' }, '×');
  x.addEventListener('click', (e) => { e.stopPropagation(); location.hash = '#/'; });
  chip.append(h('span', {}, '▣ ' + (al?.name || 'Album')), x);
  chip.classList.add('active');
  const li = $(`#albums li[data-album="${id}"]`);
  if (li) { $$('#collections li, #albums li').forEach((y) => y.classList.toggle('active', y === li || y === chip)); }
}
function selectCollection(opts, li) {
  $$('#collections li, #albums li').forEach((x) => x.classList.remove('active'));
  li.classList.add('active');
  // the album being shown, as a chip (on the phone the album list is in the Alben tab)
  S.lib.albumId = opts.albumId || null;
  renderAlbumChip();
  S.lib.fav = !!opts.fav;
  S.lib.drafts = !!opts.drafts;
  loadGrid(true);
}
$$('#collections li').forEach((li) => li.addEventListener('click', () => {
  if (li.id === 'coll-album') return;
  if (S.lib.albumId && /^#\/album\//.test(location.hash)) history.replaceState(null, '', '#/'); // no hashchange: just leave the album route
  selectCollection({ fav: li.dataset.coll === 'fav', drafts: li.dataset.coll === 'drafts' }, li);
}));
$('#search').addEventListener('input', debounce((e) => { S.lib.query = e.target.value; loadGrid(true); }, 400));

async function loadGrid(reset) {
  const L = S.lib;
  if (L.loading) { if (reset) L.pendingReset = true; return; }
  if (reset) { L.items = []; L.page = 1; L.next = null; clearGrid(); refreshDraftCount(); renderMemories(); }
  else if (!L.next) return;
  L.loading = true;
  $('#grid-more').innerHTML = '<span class="spinner"></span>';
  try {
    const res = await api('/api/search', { method: 'POST', json: { page: L.page, size: 120, query: L.query, albumId: L.albumId, favorites: L.fav, drafts: L.drafts, filters: L.filters } });
    const start = L.items.length;
    L.items.push(...res.items);
    L.next = res.nextPage;
    L.page += 1;
    appendItems(res.items);
    $('#grid-more').textContent = L.items.length ? (L.next ? '' : `${L.items.length} ${L.items.length === 1 ? 'Foto' : 'Fotos'}`) : L.drafts ? 'Keine ungespeicherten Entwürfe' : activeFilters() ? 'Keine Fotos für diese Filter' : 'Keine Fotos gefunden';
    updateSelBar();
  } catch (e) {
    $('#grid-more').textContent = 'Fehler: ' + e.message;
  } finally {
    L.loading = false;
    if (L.pendingReset) { L.pendingReset = false; loadGrid(true); }
  }
}

// ---------------------------------------------------------------- library: grid or timeline (by day, like Immich)
// views: timeline (by day) or grid; either one in the photos' aspect ratio (rows) or square
const timelineOn = () => settings.libView === 'timeline' && !S.lib.query;
function clearGrid() {
  const g = $('#grid');
  g.innerHTML = '';
  const ar = settings.libAspect !== false;
  g.classList.toggle('timeline', timelineOn());
  // search results are sorted by relevance: never grouped by day
  g.classList.toggle('justified', ar && !timelineOn());
  g.classList.toggle('square', !ar);
}
/** re-lay the loaded photos (after switching the view in the settings) */
function relayGrid() {
  clearGrid();
  appendItems(S.lib.items);
  syncPicked();
}
const localDay = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dayDate = (key) => new Date(`${key}T12:00:00Z`);
function dayLabel(key) {
  if (key === 'unknown') return 'Ohne Datum';
  const today = localDay();
  if (key === today) return 'Heute';
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (key === localDay(y)) return 'Gestern';
  const opts = { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' };
  if (key.slice(0, 4) !== today.slice(0, 4)) opts.year = 'numeric';
  return dayDate(key).toLocaleDateString('de-DE', opts);
}
const monthLabel = (key) => (key === 'unknown' ? 'Ohne Datum' : dayDate(key).toLocaleDateString('de-DE', { month: 'long', year: 'numeric', timeZone: 'UTC' }));
function appendItems(items) {
  if (S.revealId) requestAnimationFrame(() => revealNow());
  const g = $('#grid');
  if (g.classList.contains('justified')) { items.forEach((a) => g.append(tlCell(a))); return; }
  if (!g.classList.contains('timeline')) { items.forEach((a) => g.append(cell(a))); return; }
  for (const a of items) {
    const key = /^\d{4}-\d{2}-\d{2}/.test(a.date || '') ? a.date.slice(0, 10) : 'unknown';
    let day = g.lastElementChild?.dataset.day === key ? g.lastElementChild : g.querySelector(`.day[data-day="${key}"]`);
    if (!day) {
      const mon = key.slice(0, 7);
      if (!g.querySelector(`.month-head[data-month="${mon}"]`)) g.append(h('h2', { class: 'month-head', 'data-month': mon }, monthLabel(key)));
      day = dayGroup(key);
      g.append(day);
    }
    day.querySelector('.day-cells').append(tlCell(a));
  }
}
function dayGroup(key) {
  const pick = h('button', { class: 'day-pick', title: 'Alle Fotos dieses Tages auswählen', 'aria-label': 'Tag auswählen' });
  const sec = h('section', { class: 'day', 'data-day': key },
    h('div', { class: 'day-head' }, pick, h('span', {}, dayLabel(key))),
    h('div', { class: 'day-cells' }));
  pick.addEventListener('click', () => {
    const ids = [...sec.querySelectorAll('.cell')].map((c) => c.dataset.id);
    const all = ids.every((id) => S.sel.has(id));
    ids.forEach((id) => (all ? S.sel.delete(id) : S.sel.add(id)));
    S.lastPick = ids[ids.length - 1];
    S.selecting = true;
    syncPicked();
  });
  return sec;
}
function tlCell(a) {
  const c = cell(a);
  const ar = (x) => Math.min(3, Math.max(0.5, x));
  c.style.setProperty('--ar', a.w && a.h ? ar(a.w / a.h).toFixed(3) : '1');
  const img = c.querySelector('img');
  // the stored size can ignore the EXIF orientation: the thumbnail knows better
  img.addEventListener('load', () => {
    if (!img.naturalWidth || !img.naturalHeight) return;
    const r = ar(img.naturalWidth / img.naturalHeight);
    if (Math.abs(r / parseFloat(c.style.getPropertyValue('--ar')) - 1) > 0.03) c.style.setProperty('--ar', r.toFixed(3));
  }, { once: true });
  return c;
}

// ---------------------------------------------------------------- library: "Vor … Jahren" (memories)
let memCache = null;
async function renderMemories() {
  const box = $('#memories');
  const L = S.lib;
  if (L.filters.day && !L.query) { // one day picked (from a memory): a way back
    const d = L.filters.day, n = +localDay().slice(0, 4) - +d.slice(0, 4);
    const back = h('button', { class: 'small' }, '← Zurück');
    back.addEventListener('click', () => {
      if (S.dayPushed && /^#\/day\//.test(location.hash)) history.back(); // same as the back gesture
      else location.hash = '#/';
    });
    box.innerHTML = '';
    box.classList.remove('hidden', 'collapsed');
    box.append(h('div', { class: 'mem-back' }, back, h('span', {}, `Fotos vom ${dayDate(d).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`),
      n > 0 ? h('span', { class: 'muted' }, n === 1 ? 'vor 1 Jahr' : `vor ${n} Jahren`) : null));
    return;
  }
  const show = settings.memories !== false && !L.query && !L.albumId && !L.fav && !L.drafts && !activeFilters();
  if (!show) { box.classList.add('hidden'); return; }
  const today = localDay();
  if (!memCache || memCache.date !== today) memCache = { date: today, p: api(`/api/memories?date=${today}`).catch(() => []) };
  const list = await memCache.p;
  const still = settings.memories !== false && !S.lib.query && !S.lib.albumId && !S.lib.fav && !S.lib.drafts && !activeFilters();
  if (!list.length || !still) { box.classList.add('hidden'); return; }
  box.innerHTML = '';
  box.classList.remove('hidden');
  const collapsed = localStorage.getItem('darkroom-mem-collapsed') === '1';
  box.classList.toggle('collapsed', collapsed);
  const head = h('button', { class: 'mem-head', 'aria-expanded': String(!collapsed), title: 'Ein-/ausklappen' },
    h('span', { class: 'chev' }, '▾'), 'Rückblick',
    h('span', { class: 'muted' }, `${dayDate(today).toLocaleDateString('de-DE', { day: 'numeric', month: 'long', timeZone: 'UTC' })} · ${list.length} ${list.length === 1 ? 'Jahr' : 'Jahre'}`));
  head.addEventListener('click', () => {
    const c = !box.classList.contains('collapsed');
    box.classList.toggle('collapsed', c);
    head.setAttribute('aria-expanded', String(!c));
    localStorage.setItem('darkroom-mem-collapsed', c ? '1' : '0');
  });
  const row = h('div', { class: 'mem-row' }, ...list.map((m) => {
    const card = h('button', { class: 'mem-card', title: `Fotos vom ${dayDate(m.day).toLocaleDateString('de-DE', { timeZone: 'UTC' })} zeigen` },
      h('img', { src: `/api/thumb/${m.cover}`, alt: '', loading: 'lazy' }),
      h('span', { class: 'mem-label' }, h('b', {}, m.years === 1 ? 'Vor 1 Jahr' : `Vor ${m.years} Jahren`),
        h('span', {}, `${m.day.slice(0, 4)} · ${m.count} ${m.count === 1 ? 'Foto' : 'Fotos'}`)));
    card.addEventListener('click', () => { S.dayPushed = true; location.hash = `#/day/${m.day}`; });
    return card;
  }));
  box.append(head, row);
}

function cell(a) {
  const c = h('div', { class: 'cell' + (a.id === (S.vid || S.id) ? ' selected' : '') + (S.sel.has(a.id) ? ' picked' : ''), title: a.name, 'data-id': a.id },
    h('span', { class: 'pick', 'aria-hidden': 'true' }),
    h('img', { src: thumbSrc(a.id, 'thumb'), loading: 'lazy', alt: '' }),
    h('div', { class: 'tags' }, a.raw ? h('span', { class: 'tag raw' }, 'RAW') : null, a.stack ? h('span', { class: 'tag' }, `▤ ${a.stack}`) : null,
      a.draft ? h('span', { class: 'tag draft', title: 'Ungespeicherte Änderungen (Entwurf)' }, '✎ Entwurf') : null,
      gpsTag(a.gps)),
    a.favorite ? h('span', { class: 'fav', title: 'Favorit' }, '♥') : null,
    ratingTag(a.rating));
  if (a.rating === -1) c.classList.add('rejected');
  c.addEventListener('mouseenter', () => { S.hoverId = a.id; });
  c.addEventListener('mouseleave', () => { if (S.hoverId === a.id) S.hoverId = null; });
  c.addEventListener('click', (e) => {
    if (gridTouch.longPressed) { gridTouch.longPressed = false; e.preventDefault(); return; } // the long press already picked it
    if (S.selecting || e.ctrlKey || e.metaKey || e.shiftKey) { pickCell(a.id, e.shiftKey); return; }
    if (settings.openIn === 'editor') { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${a.id}`; }
    else { S.vFromLib = true; location.hash = `#/view/${a.id}`; }
  });
  // long press (touch) or right click starts selecting, like Lightroom mobile. Touch uses our own timer:
  // some browsers (older iPad Safari) send contextmenu for a plain tap, others never send it on touch.
  c.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    if (gridTouch.recent()) return;
    if (!S.sel.has(a.id)) pickCell(a.id, false);
  });
  c.addEventListener('pointerdown', (e) => gridTouch.down(e, a.id));
  return c;
}
/** touch long press on library cells (500 ms without moving) */
const gridTouch = {
  t: null, x: 0, y: 0, at: -1e9, longPressed: false,
  recent() { return performance.now() - this.at < 1500; },
  down(e, id) {
    if (e.pointerType !== 'touch') return;
    this.cancel();
    this.at = performance.now();
    this.longPressed = false;
    this.x = e.clientX; this.y = e.clientY;
    this.t = setTimeout(() => {
      this.t = null;
      this.longPressed = true;
      setTimeout(() => { this.longPressed = false; }, 800); // no click follows on some devices
      if (!S.sel.has(id)) pickCell(id, false);
      navigator.vibrate?.(15);
    }, 500);
  },
  cancel() { if (this.t) { clearTimeout(this.t); this.t = null; } },
};
addEventListener('pointermove', (e) => {
  if (gridTouch.t && e.pointerType === 'touch' && Math.hypot(e.clientX - gridTouch.x, e.clientY - gridTouch.y) > 10) gridTouch.cancel();
  if (e.pointerType === 'touch') gridTouch.at = performance.now();
}, { passive: true });
['pointerup', 'pointercancel'].forEach((t) => addEventListener(t, (e) => {
  if (e.pointerType === 'touch') { gridTouch.cancel(); gridTouch.at = performance.now(); }
}, { passive: true }));
$('#grid-wrap').addEventListener('scroll', () => gridTouch.cancel(), { passive: true });

// ---------------------------------------------------------------- stars / pick / reject (stored in Immich)
function ratingTag(r) {
  if (r === -1) return h('span', { class: 'stars rej', title: 'Abgelehnt' }, '✕');
  if (r > 0) return h('span', { class: 'stars', title: `${r} ${r === 1 ? 'Stern' : 'Sterne'}` }, '★'.repeat(r));
  return null;
}
function refreshCell(a) {
  const c = $(`#grid .cell[data-id="${a.id}"]`);
  if (!c) return;
  c.querySelector('.stars')?.remove(); c.querySelector('.fav')?.remove();
  const t = ratingTag(a.rating); if (t) c.append(t);
  if (a.favorite) c.append(h('span', { class: 'fav', title: 'Favorit' }, '♥'));
  c.classList.toggle('rejected', a.rating === -1);
}
const flagLabel = (p) => p.favorite !== undefined ? (p.favorite ? '♥ Favorit' : 'kein Favorit')
  : p.rating === -1 ? '✕ Abgelehnt' : p.rating ? '★'.repeat(p.rating) : 'ohne Bewertung';
/** patch = { rating } (1-5, -1 rejected, null) or { favorite } */
async function setFlags(ids, patch) {
  if (!ids.length) return;
  try {
    await api('/api/flags', { method: 'POST', json: { ids, ...patch } });
  } catch (e) { toast('Bewertung fehlgeschlagen: ' + e.message, { error: true }); return; }
  const set = new Set(ids);
  for (const a of S.lib.items) if (set.has(a.id)) { Object.assign(a, patch); refreshCell(a); }
  if (S.info && set.has(S.id)) { Object.assign(S.info.asset, patch); renderRating(); }
  if (S.vAsset && set.has(S.vid)) { Object.assign(S.vAsset, patch); renderViewerBar(); }
  toast(ids.length > 1 ? `${flagLabel(patch)} · ${ids.length} Fotos` : flagLabel(patch), { ms: 1200 });
}
/** keys shared by library and develop: 0-5 stars, P favourite, X reject, U clear */
function flagKey(e, ids, cur) {
  const k = e.key.toLowerCase();
  if (/^[0-5]$/.test(k)) setFlags(ids, { rating: +k || null });
  else if (k === 'p') setFlags(ids, { favorite: !cur?.favorite });
  else if (k === 'x') setFlags(ids, { rating: cur?.rating === -1 ? null : -1 });
  else if (k === 'u') { setFlags(ids, { rating: null }); if (cur?.favorite) setFlags(ids, { favorite: false }); }
  else return false;
  return true;
}
function renderRating() {
  const el = $('#rating');
  const a = S.info?.asset;
  el.innerHTML = '';
  if (!a) return;
  $('#m-rate').classList.toggle('active', a.rating > 0 || !!a.favorite);
  $('#m-rate').title = a.rating === -1 ? 'Abgelehnt' : a.rating > 0 ? `${a.rating} Sterne` : 'Bewerten';
  for (let i = 1; i <= 5; i++) {
    el.append(h('button', { class: 'star' + (a.rating >= i ? ' on' : ''), title: `${i} ${i === 1 ? 'Stern' : 'Sterne'} (${i})`,
      onclick: () => setFlags([S.id], { rating: a.rating === i ? null : i }) }, '★'));
  }
  el.append(
    h('button', { class: 'flag fav' + (a.favorite ? ' on' : ''), title: 'Favorit (P)', onclick: () => setFlags([S.id], { favorite: !a.favorite }) }, '♥'),
    h('button', { class: 'flag rej' + (a.rating === -1 ? ' on' : ''), title: 'Ablehnen (X)', onclick: () => setFlags([S.id], { rating: a.rating === -1 ? null : -1 }) }, '✕'));
}
function rateMenu(ids) {
  const box = h('div', { class: 'rate-menu' },
    h('h3', {}, `${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} bewerten`),
    h('div', { class: 'row gap wrap' }, ...[1, 2, 3, 4, 5].map((n) => h('button', { onclick: () => { modal(null); setFlags(ids, { rating: n }); } }, '★'.repeat(n)))),
    h('div', { class: 'row gap wrap' },
      h('button', { onclick: () => { modal(null); setFlags(ids, { favorite: true }); } }, '♥ Favorit'),
      h('button', { onclick: () => { modal(null); setFlags(ids, { favorite: false }); } }, 'Kein Favorit'),
      h('button', { onclick: () => { modal(null); setFlags(ids, { rating: -1 }); } }, '✕ Ablehnen'),
      h('button', { onclick: () => { modal(null); setFlags(ids, { rating: null }); } }, 'Bewertung entfernen')),
    h('div', { class: 'hint' }, 'Tastatur: 1–5 Sterne · 0 keine · P Favorit · X ablehnen · U zurücksetzen'),
    h('div', { class: 'btnrow' }, h('span', { style: 'flex:1' }), h('button', { onclick: () => modal(null) }, 'Schließen')));
  modal([box]);
}

const PIN = '<svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z"/><circle cx="12" cy="10" r="2.5"/></svg>';
const PIN_OFF = '<svg viewBox="0 0 24 24"><path d="M12 22s7-6.2 7-12a7 7 0 10-14 0c0 5.8 7 12 7 12z"/><path d="M3 3l18 18"/></svg>';
function gpsTag(gps) {
  if (gps == null) return null;
  const t = h('span', { class: 'tag ' + (gps ? 'gps' : 'nogps'), title: gps ? 'Standort vorhanden' : 'Kein Standort' });
  t.innerHTML = gps ? PIN : PIN_OFF;
  return t;
}
function markGps(ids, on) {
  const set = new Set(ids);
  for (const a of S.lib.items) {
    if (!set.has(a.id)) continue;
    a.gps = on;
    const c = $(`#grid .cell[data-id="${a.id}"] .tags`);
    if (!c) continue;
    c.querySelector('.gps, .nogps')?.remove();
    const t = gpsTag(on); if (t) c.append(t);
  }
}

// ---------------------------------------------------------------- develop: location (Dawarich geotagging)
const osm = (lat, lon) => `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=16/${lat}/${lon}`;
/** small OSM map tile with a marker at lat/lon */
function mapTile(lat, lon) {
  const z = 14, n = 2 ** z;
  const x = ((lon + 180) / 360) * n;
  const r = (lat * Math.PI) / 180;
  const y = ((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n;
  const tx = Math.floor(x), ty = Math.floor(y);
  const wrap = h('a', { class: 'loc-map', href: osm(lat, lon), target: '_blank', rel: 'noopener', title: 'Auf der Karte öffnen' });
  const fx = (x - tx) * 256, fy = (y - ty) * 256;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const img = h('img', { src: `https://tile.openstreetmap.org/${z}/${(tx + dx + n) % n}/${ty + dy}.png`, alt: '', loading: 'lazy',
        style: `left:calc(50% - ${(fx - dx * 256).toFixed(1)}px);top:calc(50% - ${(fy - dy * 256).toFixed(1)}px)` });
      if (dx === 0 && dy === 0) img.addEventListener('error', () => wrap.classList.add('hidden'));
      wrap.append(img);
    }
  }
  const pin = h('span', { class: 'loc-pin' }); pin.innerHTML = PIN;
  wrap.append(pin, h('span', { class: 'loc-attr' }, '© OpenStreetMap'));
  return wrap;
}
function renderLocation(sugg) {
  const body = $('#loc-body');
  if (!body || !S.info) return;
  const ex = S.info.exif || {};
  body.innerHTML = '';
  const has = ex.latitude != null && ex.longitude != null;
  if (has) {
    const place = [ex.city, ex.country].filter(Boolean).join(', ');
    body.append(mapTile(ex.latitude, ex.longitude),
      h('div', { class: 'loc-line' }, h('span', { class: 'gps-dot' }), place || 'Standort vorhanden'),
      h('a', { href: osm(ex.latitude, ex.longitude), target: '_blank', rel: 'noopener', class: 'muted small-text' }, `${(+ex.latitude).toFixed(5)}, ${(+ex.longitude).toFixed(5)}`));
  } else body.append(h('div', { class: 'loc-line muted' }, 'Kein Standort gespeichert.'));
  if (!S.info.geotag) {
    if (!has) body.append(h('div', { class: 'muted small-text' }, 'Zum Taggen Dawarich einrichten (Werkzeuge → Geotagging).'));
    return;
  }
  if (sugg === 'loading') { body.append(h('div', { class: 'muted small-text' }, h('span', { class: 'spinner' }), ' Frage Dawarich…')); return; }
  if (sugg) {
    const m = sugg.match || sugg.nearest;
    const when = new Date(sugg.taken).toLocaleString('de-DE');
    if (m) {
      const mins = Math.round(m.dt / 60);
      const take = h('button', { class: 'small primary' }, has ? 'Standort ersetzen' : 'Standort übernehmen');
      take.addEventListener('click', () => setLocation(m.lat, m.lon, take));
      body.append(h('div', { class: 'loc-sugg' + (sugg.match ? '' : ' far') },
        h('div', { class: 'small-text' }, h('b', {}, 'Dawarich: '), `${m.method}, ${mins < 1 ? '< 1' : mins} min Abstand`),
        sugg.match ? null : h('div', { class: 'warn small-text' }, sugg.reason),
        mapTile(m.lat, m.lon),
        h('div', { class: 'muted small-text' }, `Aufnahme ${when} (${sugg.zone})`),
        take));
    } else body.append(h('div', { class: 'warn small-text' }, sugg.reason || 'Kein passender Punkt.'), h('div', { class: 'muted small-text' }, `Aufnahme ${when} (${sugg.zone})`));
    return;
  }
  const btn = h('button', { class: 'small' + (has ? '' : ' primary') }, has ? 'Mit Dawarich vergleichen' : 'Mit Dawarich taggen');
  btn.addEventListener('click', () => suggestLocation());
  body.append(h('div', { class: 'row gap' }, btn));
}
async function suggestLocation() {
  const id = S.id;
  renderLocation('loading');
  try {
    const res = await api(`/api/geotag/suggest/${id}`);
    if (S.id === id) renderLocation(res);
  } catch (e) {
    if (S.id === id) { renderLocation(); toast('Dawarich: ' + e.message, { error: true }); }
  }
}
async function setLocation(lat, lon, btn) {
  const id = S.id;
  if (btn) { btn.disabled = true; btn.textContent = 'Speichert…'; }
  try {
    const res = await api(`/api/geotag/asset/${id}`, { method: 'PUT', json: { lat, lon } });
    if (S.id === id) { Object.assign(S.info.exif, { latitude: lat, longitude: lon, city: null, country: null }); renderLocation(); }
    markGps([id, ...res.tagged, S.openedVia].filter(Boolean), true);
    pre.delete(id);
    toast(`Standort gespeichert${res.tagged.length > 1 ? ` (Original + ${res.tagged.length - 1} ${res.tagged.length === 2 ? 'Version' : 'Versionen'})` : ''}.`);
  } catch (e) {
    toast('Standort speichern fehlgeschlagen: ' + e.message, { error: true });
    if (btn) { btn.disabled = false; btn.textContent = 'Standort übernehmen'; }
  }
}

// ---------------------------------------------------------------- library: filters
const FILTER_LABELS = {
  gps: { yes: 'mit Standort', no: 'ohne Standort' }, kind: { raw: 'RAW', other: 'kein RAW' },
  edited: { yes: 'bearbeitet', no: 'unbearbeitet' },
  flag: { pick: '♥ Favoriten', rejected: '✕ abgelehnt', notrejected: 'ohne abgelehnte' },
};
function activeFilters() { return Object.values(S.lib.filters).filter((v) => v !== '' && v != null && v !== false).length; }
function filterSummary() {
  const f = S.lib.filters, out = [];
  for (const k of ['gps', 'kind', 'edited', 'flag']) if (f[k]) out.push(FILTER_LABELS[k][f[k]]);
  if (f.rating) out.push(f.rating === '5' ? '★★★★★' : `ab ${'★'.repeat(+f.rating)}`);
  if (f.unrated) out.push('unbewertet');
  for (const k of ['make', 'model', 'lensModel', 'country']) if (f[k]) out.push(f[k]);
  if (f.from || f.to) out.push(`${f.from ? new Date(f.from).toLocaleDateString('de-DE') : '…'} – ${f.to ? new Date(f.to).toLocaleDateString('de-DE') : '…'}`);
  if (f.day) out.push(`am ${dayDate(f.day).toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })}`);
  if (f.notInAlbum) out.push('in keinem Album');
  if (f.tag) out.push('# ' + (tagName(f.tag) || 'Stichwort'));
  return out;
}
function updateFilterUi() {
  const n = activeFilters();
  $('#filter-count').textContent = String(n);
  $('#filter-count').classList.toggle('hidden', !n);
  $('#btn-filter').classList.toggle('active', !!n);
  const sum = $('#filter-sum');
  sum.innerHTML = '';
  if (n) {
    const clear = h('a', { href: '#', class: 'clear' }, 'zurücksetzen');
    clear.addEventListener('click', (e) => { e.preventDefault(); setFilters({}); renderFilterPanel(); });
    sum.append(filterSummary().join(' · '), ' · ', clear);
  }
}
function setFilters(f) {
  S.lib.filters = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== '' && v != null && v !== false));
  sessionStorage.setItem('darkroom-filters', JSON.stringify(S.lib.filters));
  updateFilterUi();
  loadGrid(true);
}
const suggestCache = new Map();
async function suggest(type, params = {}) {
  const key = type + JSON.stringify(params);
  if (!suggestCache.has(key)) suggestCache.set(key, api(`/api/suggestions?${new URLSearchParams({ type, ...params })}`).catch(() => []));
  return suggestCache.get(key);
}
function renderFilterPanel() {
  const panel = $('#filter-panel');
  const f = { ...S.lib.filters };
  panel.innerHTML = '';
  const sel = (key, label, opts) => {
    const s = h('select', {}, ...opts.map(([v, t]) => h('option', { value: v }, t)));
    s.value = f[key] || '';
    s.addEventListener('change', () => { f[key] = s.value; if (key === 'make') delete f.model; setFilters(f); renderFilterPanel(); });
    return h('label', {}, h('span', {}, label), s);
  };
  const dyn = (key, label, type, params) => {
    const s = h('select', {}, h('option', { value: '' }, 'Alle'));
    if (f[key]) s.append(h('option', { value: f[key] }, f[key]));
    s.value = f[key] || '';
    suggest(type, params).then((list) => {
      for (const v of list) if (v !== f[key]) s.append(h('option', { value: v }, v));
    });
    s.addEventListener('change', () => { f[key] = s.value; if (key === 'make') delete f.model; setFilters(f); renderFilterPanel(); });
    return h('label', {}, h('span', {}, label), s);
  };
  const tagSel = () => {
    const s = h('select', {}, h('option', { value: '' }, 'Alle'));
    loadTags().then((list) => {
      for (const t of list) s.append(h('option', { value: t.id }, t.value));
      s.value = f.tag || '';
    });
    s.addEventListener('change', () => { f.tag = s.value; setFilters(f); });
    return h('label', {}, h('span', {}, 'Stichwort'), s);
  };
  const date = (key, label) => {
    const i = h('input', { type: 'date', value: f[key] || '' });
    i.addEventListener('change', () => { f[key] = i.value; setFilters(f); });
    return h('label', {}, h('span', {}, label), i);
  };
  const na = h('input', { type: 'checkbox', checked: !!f.notInAlbum });
  na.addEventListener('change', () => { f.notInAlbum = na.checked; setFilters(f); });
  const rating = h('select', {},
    ...[['', 'Alle'], ['1', 'ab ★'], ['2', 'ab ★★'], ['3', 'ab ★★★'], ['4', 'ab ★★★★'], ['5', '★★★★★'], ['u', 'Unbewertet']].map(([v, t]) => h('option', { value: v }, t)));
  rating.value = f.unrated ? 'u' : f.rating || '';
  rating.addEventListener('change', () => {
    if (rating.value === 'u') { f.unrated = true; delete f.rating; } else { f.rating = rating.value; delete f.unrated; }
    setFilters(f);
  });
  const reset = h('button', { class: 'small', disabled: !activeFilters() }, 'Alle Filter zurücksetzen');
  reset.addEventListener('click', () => { setFilters({}); renderFilterPanel(); });
  panel.append(
    sel('gps', 'Standort', [['', 'Alle'], ['no', 'Ohne Standort'], ['yes', 'Mit Standort']]),
    sel('kind', 'Dateityp', [['', 'Alle'], ['raw', 'Nur RAW'], ['other', 'Kein RAW (JPEG, HEIC …)']]),
    sel('edited', 'Darkroom', [['', 'Alle'], ['yes', 'Mit Darkroom bearbeitet'], ['no', 'Noch nicht bearbeitet']]),
    h('label', {}, h('span', {}, 'Bewertung'), rating),
    sel('flag', 'Markierung', [['', 'Alle'], ['notrejected', 'Ohne abgelehnte'], ['pick', '♥ Nur Favoriten'], ['rejected', '✕ Nur abgelehnte']]),
    dyn('make', 'Kamera-Hersteller', 'camera-make', {}),
    dyn('model', 'Kamera-Modell', 'camera-model', f.make ? { make: f.make } : {}),
    dyn('lensModel', 'Objektiv', 'camera-lens-model', f.make ? { make: f.make } : {}),
    dyn('country', 'Land', 'country', {}),
    tagSel(),
    date('from', 'Aufgenommen ab'),
    date('to', 'Aufgenommen bis'),
    h('label', { class: 'check' }, na, h('span', {}, 'In keinem Album')),
    h('div', { class: 'fp-actions' }, reset));
}
$('#sel-rate').addEventListener('click', () => rateMenu([...S.sel]));
$('#m-rate').addEventListener('click', () => { if (S.id) rateMenu([S.id]); });
$('#btn-filter').addEventListener('click', () => {
  const p = $('#filter-panel');
  const open = p.classList.toggle('hidden') === false;
  if (open) renderFilterPanel();
});
updateFilterUi();

// ---------------------------------------------------------------- albums: add photos (library selection / develop)
async function albumPicker(ids, { withVersions = false, onDone } = {}) {
  let list = [];
  const search = h('input', { type: 'search', placeholder: 'Album suchen oder neuen Namen eingeben…' });
  const ul = h('ul', { class: 'album-pick' });
  const status = h('div', { class: 'hint' });
  const n = ids.length;
  const add = async (body, label) => {
    status.innerHTML = '<span class="spinner"></span> Wird hinzugefügt…';
    ul.querySelectorAll('button').forEach((b) => { b.disabled = true; });
    try {
      const res = await api('/api/albums/add', { method: 'POST', json: { ids, withVersions, ...body } });
      modal(null);
      toast(res.created ? `Album „${label}“ angelegt mit ${res.count} ${res.count === 1 ? 'Foto' : 'Fotos'}.`
        : `${res.count} ${res.count === 1 ? 'Foto' : 'Fotos'} zu „${label}“ hinzugefügt${res.already ? ` (${res.already} waren schon drin)` : ''}.`);
      loadAlbums();
      onDone?.();
    } catch (e) {
      status.textContent = 'Fehler: ' + e.message;
      ul.querySelectorAll('button').forEach((b) => { b.disabled = false; });
    }
  };
  const render = () => {
    const q = search.value.trim().toLowerCase();
    ul.innerHTML = '';
    const exact = list.some((a) => (a.name || '').toLowerCase() === q);
    if (q && !exact) {
      const b = h('button', { class: 'new' }, `+ Neues Album „${search.value.trim()}“`);
      b.addEventListener('click', () => add({ albumName: search.value.trim() }, search.value.trim()));
      ul.append(h('li', {}, b));
    }
    for (const a of list.filter((x) => !q || (x.name || '').toLowerCase().includes(q))) {
      const b = h('button', {}, h('span', {}, a.name || '(ohne Name)'), h('span', { class: 'muted' }, String(a.count ?? '')));
      b.addEventListener('click', () => add({ albumId: a.id }, a.name));
      ul.append(h('li', {}, b));
    }
    if (!ul.children.length) ul.append(h('li', { class: 'muted' }, 'Noch keine Alben – Namen eingeben, um eines anzulegen.'));
  };
  search.addEventListener('input', render);
  search.addEventListener('keydown', (e) => { if (e.key === 'Enter') ul.querySelector('button')?.click(); });
  modal([
    h('h3', {}, `Zu Album hinzufügen (${n} ${n === 1 ? 'Foto' : 'Fotos'}${withVersions ? ' + Versionen' : ''})`),
    search, ul, status,
    h('div', { class: 'actions' }, h('button', { onclick: () => modal(null) }, 'Abbrechen')),
  ]);
  setTimeout(() => search.focus(), 50);
  ul.append(h('li', { class: 'muted' }, h('span', { class: 'spinner' }), ' Lädt Alben…'));
  try { list = await api('/api/albums'); } catch { list = []; }
  render();
}
$('#sel-album').addEventListener('click', () => albumPicker([...S.sel], { onDone: () => setSelecting(false) }));

async function renderAlbums() {
  const body = $('#album-body');
  if (!body || !S.id) return;
  const id = S.id;
  let al = [];
  try { al = await api(`/api/asset-albums/${id}`); } catch { /* ignore */ }
  if (S.id !== id) return;
  body.innerHTML = '';
  const chips = h('div', { class: 'album-chips' });
  for (const a of al) {
    const x = h('button', { class: 'x', title: 'Aus diesem Album entfernen' }, '×');
    x.addEventListener('click', async () => {
      if (!confirm(`Foto (mit seinen Versionen) aus „${a.name}“ entfernen?`)) return;
      try { await api('/api/albums/remove', { method: 'POST', json: { albumId: a.id, ids: [id], withVersions: true } }); loadAlbums(); renderAlbums(); }
      catch (e) { toast(e.message, { error: true }); }
    });
    chips.append(h('span', { class: 'album-chip' }, a.name || '(ohne Name)', x));
  }
  if (!al.length) chips.append(h('span', { class: 'muted small-text' }, 'In keinem Album.'));
  const add = h('button', { class: 'small' }, '+ Zu Album hinzufügen…');
  add.addEventListener('click', () => albumPicker([id], { withVersions: true, onDone: renderAlbums }));
  body.append(chips, h('div', { class: 'row gap' }, add));
}

// ---------------------------------------------------------------- library: selection, drafts, sync
function pickCell(id, range) {
  const ids = S.lib.items.map((a) => a.id);
  if (range && S.lastPick && ids.includes(S.lastPick)) {
    const [i, j] = [ids.indexOf(S.lastPick), ids.indexOf(id)].sort((x, y) => x - y);
    ids.slice(i, j + 1).forEach((x) => S.sel.add(x));
  } else if (S.sel.has(id)) S.sel.delete(id);
  else S.sel.add(id);
  S.lastPick = id;
  S.selecting = true;
  syncPicked();
}
function syncPicked() {
  $$('#grid .cell').forEach((c) => c.classList.toggle('picked', S.sel.has(c.dataset.id)));
  $$('#grid .day').forEach((d) => d.classList.toggle('all-picked', [...d.querySelectorAll('.cell')].every((c) => S.sel.has(c.dataset.id))));
  updateSelBar();
}
function setSelecting(on) {
  S.selecting = on;
  if (!on) { S.sel.clear(); S.lastPick = null; }
  syncPicked();
}
function updateSelBar() {
  const n = S.sel.size;
  document.body.classList.toggle('selecting', S.selecting);
  $('#sel-bar').classList.toggle('hidden', !S.selecting);
  $('#btn-select').textContent = S.selecting ? 'Fertig' : 'Auswählen';
  $('#sel-count').textContent = n ? `${n} ausgewählt` : 'Fotos antippen zum Auswählen';
  const drafts = S.lib.items.filter((a) => S.sel.has(a.id) && a.draft).length;
  $('#sel-save').disabled = !drafts;
  $('#sel-save').textContent = drafts ? `${drafts} speichern` : 'Speichern';
  $('#sel-save').title = drafts ? 'Ungespeicherte Änderungen der ausgewählten Fotos in Immich speichern' : 'Keines der ausgewählten Fotos hat ungespeicherte Änderungen';
  $('#sel-sync').disabled = !n;
  $('#sel-kw').disabled = !n;
  $('#sel-export').disabled = !n;
  $('#sel-merge').disabled = n < 2;
  $('#sel-denoise').disabled = !n;
  $('#sel-compare').disabled = n < 2 || n > 4;
  $('#sel-compare').title = n > 4 ? 'Bis zu 4 Fotos vergleichen' : 'Ausgewählte Fotos nebeneinander vergleichen (C)';
}
async function refreshDraftCount() {
  try {
    const d = await api('/api/drafts');
    S.draftCount = d.count;
    const b = $('#btn-drafts-save');
    b.classList.toggle('hidden', !d.count);
    b.textContent = `✎ ${d.count} ${d.count === 1 ? 'Entwurf' : 'Entwürfe'} speichern`;
    $('#coll-drafts-count').textContent = d.count ? String(d.count) : '';
  } catch { /* ignore */ }
}
function markDrafts(ids, on) {
  const set = new Set(ids);
  for (const a of S.lib.items) {
    if (!set.has(a.id)) continue;
    a.draft = on;
    const c = $(`#grid .cell[data-id="${a.id}"] .tags`);
    if (!c) continue;
    c.querySelector('.draft')?.remove();
    if (on) c.append(h('span', { class: 'tag draft', title: 'Ungespeicherte Änderungen (Entwurf)' }, '✎ Entwurf'));
  }
  updateSelBar();
}
$('#btn-select').addEventListener('click', () => setSelecting(!S.selecting));
$('#sel-cancel').addEventListener('click', () => setSelecting(false));
$('#sel-all').addEventListener('click', () => { S.lib.items.forEach((a) => S.sel.add(a.id)); syncPicked(); });
$('#sel-save').addEventListener('click', () => {
  const ids = S.lib.items.filter((a) => S.sel.has(a.id) && a.draft).map((a) => a.id);
  if (ids.length) { jobs.add(ids); setSelecting(false); }
});
$('#btn-drafts-save').addEventListener('click', () => {
  const n = S.draftCount || 0;
  if (n > 1 && !confirm(`${n} Fotos mit ungespeicherten Änderungen jetzt in Immich speichern?`)) return;
  jobs.add('all');
});
$('#sel-sync').addEventListener('click', () => openSync([...S.sel]));
$('#sel-compare').addEventListener('click', () => { if (S.sel.size >= 2) compareView([...S.sel]); });
$('#sel-kw').addEventListener('click', () => { if (S.sel.size) keywordsDialog([...S.sel]); });
$('#sel-export').addEventListener('click', () => { if (S.sel.size) exportDialog([...S.sel]); });
$('#sel-merge').addEventListener('click', () => { if (S.sel.size >= 2) mergeDialog([...S.sel]); });
$('#sel-denoise').addEventListener('click', () => { if (S.sel.size) denoiseDialog([...S.sel]); });
initManage({
  api, h, $, modal, toast, setFlags, items: () => S.lib.items, saveDraft: () => saveDraftNow(), reload: () => loadGrid(true),
  openEdit: (id) => { S.navDir = 1; S.openedVia = null; location.hash = `#/edit/${id}`; },
});
if (S.lib.filters?.tag) loadTags().then(updateFilterUi);

// Lightroom-like "Synchronisieren": copy chosen setting groups to many photos
const SYNC_GROUPS = [
  ['wb', 'Weißabgleich', ['temp', 'tint']],
  ['tone', 'Tonwert (Belichtung, Kontrast, Lichter, Tiefen, Weiß, Schwarz)', ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks']],
  ['presence', 'Präsenz (Struktur, Klarheit, Dunst, Dynamik, Sättigung)', ['texture', 'clarity', 'dehaze', 'vibrance', 'saturation']],
  ['curve', 'Gradationskurve', ['curve']],
  ['hsl', 'HSL / Farbe', ['hsl']],
  ['grading', 'Color Grading', ['grading']],
  ['detail', 'Details (Schärfen, Rauschreduzierung)', ['sharpen', 'nr']],
  ['effects', 'Effekte (Vignette, Körnung)', ['vignette', 'grain']],
  ['lens', 'Objektivkorrekturen', ['lens']],
  ['lensBlur', 'Objektivunschärfe', ['lensBlur']],
  ['masks', 'Masken', ['masks']],
  ['spots', 'Reparieren (Bereichsreparatur)', ['spots']],
];
async function sourceRecipe(id) {
  let info = await api(`/api/asset/${id}`);
  if (info.redirect) info = await api(`/api/asset/${info.redirect}`);
  const r = info.draft || info.saved;
  return r ? { recipe: mergeRecipe(r, E_mode(info)), name: info.asset.name } : { recipe: null, name: info.asset.name };
}
function E_mode(info) { return info.asset.raw ? 'raw' : 'display'; }
async function openSync(ids) {
  if (!ids.length) return;
  const clip = S.clipboard || JSON.parse(localStorage.getItem('darkroom-clipboard') || 'null');
  const first = S.lib.items.find((a) => a.id === ids[0]);
  const srcs = [];
  if (clip) srcs.push({ key: 'clip', label: 'Kopierte Einstellungen', sub: 'aus „Einstellungen kopieren“ (Strg+Umschalt+C)', get: async () => clip });
  if (first && ids.length > 1) srcs.push({ key: 'first', label: `Erstes ausgewähltes Foto`, sub: first.name, get: async () => (await sourceRecipe(first.id)).recipe });
  if (S.recipe && S.info) srcs.push({ key: 'last', label: 'Zuletzt bearbeitetes Foto', sub: S.info.asset.name, get: async () => clone(S.recipe) });
  if (!srcs.length) { toast('Kopiere zuerst Einstellungen (Entwickeln → Kopieren) oder wähle mehrere Fotos – das erste dient dann als Vorlage.', { ms: 7000 }); return; }
  const radios = srcs.map((x, i) => h('input', { type: 'radio', name: 'sync-src', checked: i === 0 }));
  const checks = SYNC_GROUPS.map(([k]) => h('input', { type: 'checkbox', checked: k === 'masks' || k === 'spots' ? false : k !== 'wb' || ids.length > 0 }));
  const go = h('button', { class: 'primary' }, 'Übertragen');
  go.addEventListener('click', async () => {
    const src = srcs[radios.findIndex((r) => r.checked)];
    const keys = SYNC_GROUPS.filter((_, i) => checks[i].checked).flatMap((g) => g[2]);
    if (!keys.length) { toast('Keine Einstellungen gewählt.'); return; }
    go.disabled = true; go.textContent = 'Überträgt…';
    try {
      const rec = await src.get();
      if (!rec) throw new Error('Das Vorlagenfoto hat noch keine Bearbeitung.');
      const part = Object.fromEntries(keys.map((k) => [k, rec[k]]));
      const targets = src.key === 'first' ? ids.slice(1) : ids;
      const res = await api('/api/sync', { method: 'POST', json: { ids: targets, recipe: part, replace: false } });
      modal(null);
      markDrafts(targets, true);
      refreshDraftCount();
      if (targets.includes(S.id) || res.ids.includes(S.id)) S.reload = S.id;
      [...res.ids, ...targets].forEach((i) => pre.delete(i));
      toast(`Einstellungen auf ${res.count} ${res.count === 1 ? 'Foto' : 'Fotos'} übertragen (als Entwurf). Mit „Speichern“ landen sie in Immich.`, { ms: 7000 });
    } catch (e) {
      toast('Übertragen fehlgeschlagen: ' + e.message, { error: true, ms: 8000 });
      go.disabled = false; go.textContent = 'Übertragen';
    }
  });
  modal([
    h('h3', {}, `Einstellungen übertragen (${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'})`),
    h('div', { class: 'settings' },
      h('h4', {}, 'Vorlage'),
      h('div', { class: 'save-mode' }, ...srcs.map((x, i) => h('label', { class: 'check' }, radios[i], h('span', {}, h('b', {}, x.label), h('br'), h('span', { class: 'muted' }, x.sub))))),
      h('h4', {}, 'Was übertragen?'),
      h('div', { class: 'sync-groups' }, ...SYNC_GROUPS.map(([, label], i) => h('label', { class: 'check' }, checks[i], h('span', {}, label)))),
      h('div', { class: 'hint' }, 'Zuschnitt und Drehung bleiben bei jedem Foto erhalten. Die Fotos bekommen die Einstellungen als Entwurf – gespeichert wird erst mit „Speichern“.')),
    h('div', { class: 'actions' }, h('button', { onclick: () => modal(null) }, 'Abbrechen'), go),
  ]);
}

// ---------------------------------------------------------------- background saves
const jobs = {
  state: null, timer: null, seq: -1, announced: 0,
  sending: new Map(), // photo -> number of saves on their way to the server (not in state yet)
  pendingFor(id) { return this.sending.has(id) || (!!this.state && (this.state.running === id || this.state.queue.includes(id))); },
  /** mark at once, before the draft and the job reach the server: reopening the
   *  photo meanwhile must wait instead of loading the old draft */
  hold(ids) { ids.forEach((i) => this.sending.set(i, (this.sending.get(i) || 0) + 1)); },
  release(ids) { ids.forEach((i) => { const n = (this.sending.get(i) || 1) - 1; if (n > 0) this.sending.set(i, n); else this.sending.delete(i); }); },
  async add(ids, held = false) {
    try {
      this.state = await api('/api/batch', { method: 'POST', json: { ids, format: settings.format, quality: settings.quality, stack: settings.stack } });
      this.render(); this.poll();
    } catch (e) { toast('Speichern fehlgeschlagen: ' + e.message, { error: true }); }
    finally { if (held) this.release(ids); }
  },
  poll() {
    clearTimeout(this.timer);
    this.timer = setTimeout(async () => {
      try { this.state = await api('/api/batch'); } catch { /* try again */ }
      this.render();
      if (this.state?.pending) this.poll();
    }, 1500);
  },
  async waitFor(id) {
    while (this.pendingFor(id)) {
      await new Promise((r) => setTimeout(r, 700));
      try { this.state = await api('/api/batch'); } catch { /* retry */ }
      this.render();
    }
  },
  render() {
    const st = this.state;
    if (!st) return;
    const el = $('#jobs');
    const total = st.pending + st.done + st.failed.length;
    el.classList.toggle('hidden', !st.pending);
    el.innerHTML = `<span class="spinner"></span>${S.mobile ? '' : 'Speichert '}${st.done + st.failed.length + 1}/${total}`;
    el.title = `${st.pending} Foto(s) werden im Hintergrund in Immich gespeichert`;
    if (st.seq !== this.seq) {
      this.seq = st.seq;
      markDrafts(st.saved, false);
      st.saved.forEach((i) => { pre.delete(i); if (i === S.id && S.view !== 'develop') S.reload = i; });
      S.lib.stale = true;
    }
    if (!st.pending && total && this.announced !== st.seq) {
      this.announced = st.seq;
      refreshDraftCount();
      if (S.lib.drafts && S.view === 'library') loadGrid(true);
      if (st.failed.length) toast(`${st.done} gespeichert, ${st.failed.length} fehlgeschlagen: ${st.failed.map((f) => `${f.name} (${f.error})`).join('; ')}`, { error: true, ms: 12000 });
      else toast(`${st.done} ${st.done === 1 ? 'Foto' : 'Fotos'} in Immich gespeichert.`);
    }
  },
};
api('/api/batch').then((st) => { jobs.state = st; jobs.seq = st.seq; jobs.announced = st.seq; jobs.render(); if (st.pending) jobs.poll(); }).catch(() => {});

new IntersectionObserver((ents) => { if (ents.some((e) => e.isIntersecting)) loadGrid(false); }, { root: $('#grid-wrap'), rootMargin: '600px' })
  .observe($('#grid-more'));

// ====================================================================== develop: open
async function openAsset(id) {
  if (S.id && S.id !== id) leaveAsset();
  S.reload = null;
  S.id = id;
  S.px = null;
  S.tool = null; S.before = false; S.zoom = 'fit'; S.center = [0.5, 0.5];
  if (S.mcat === 'crop') setCat(S.prevCat || 'light');
  updateToolButtons();
  $('#tile').classList.add('hidden');
  stageMsg('<span class="spinner"></span>Foto wird geladen…');
  const ctx = (S.openToken = Symbol());
  if (!S.peeking && !pre.has(id)) showInstant(id);
  try {
    if (jobs.pendingFor(id)) {
      stageMsg('<span class="spinner"></span>Wird gerade im Hintergrund gespeichert…');
      await jobs.waitFor(id);
      if (ctx !== S.openToken) return;
      pre.delete(id);
    }
    const ready = takePrefetched(id);
    let info = (ready && await ready.info) || await api(`/api/asset/${id}`);
    if (info.redirect) {
      toast('Das ist eine gespeicherte Bearbeitung – das Original wird mit dieser Version geöffnet.');
      S.pendingVersion = info.version;
      S.openedVia = id;
      location.replace(`#/edit/${info.redirect}`);
      return;
    }
    if (ctx !== S.openToken) return;
    S.info = info;
    $('#file-name').textContent = info.asset.name;
    renderRating();
    const ex = info.exif || {};
    $('#exif').innerHTML = '';
    $('#exif').append(
      h('span', {}, [ex.make, ex.model].filter(Boolean).join(' ')),
      h('span', {}, [ex.focalLength ? `${Math.round(ex.focalLength)} mm` : '', ex.fNumber ? `f/${ex.fNumber}` : '', ex.exposureTime ? `${ex.exposureTime}s` : '', ex.iso ? `ISO ${ex.iso}` : ''].filter(Boolean).join(' · ')),
    );
    stageMsg(`<span class="spinner"></span>${info.asset.raw ? 'RAW wird entwickelt…' : 'Bild wird geladen…'}`);
    const fetchProxy = async () => {
      const r = await authFetch(proxyUrl(id));
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText);
      return r.arrayBuffer();
    };
    let buf = ready && (settings.source !== 'immich' || ready.bufDone) ? await ready.buf : null;
    let px = null;
    if (!buf && settings.source === 'immich') {
      // Immich's preview: editable at once; the server loads the original for zooming
      try {
        px = buildQuickProxy(await loadImage(peekSrc(id), peekCache.get(id)), info.asset.raw, [info.asset.w, info.asset.h]);
      } catch (e) { px = null; }
      if (ctx !== S.openToken) return;
      if (px) {
        authFetch(`/api/prefetch/${id}?full=1`, { method: 'POST' }).catch(() => {});
        if (info.asset.raw) { // the real development replaces it when it is ready
          const wait = (ready && ready.buf) || fetchProxy();
          quickBadge(true);
          Promise.resolve(wait).then((b) => { if (b && ctx === S.openToken) swapProxy(parseProxy(b)); })
            .catch(() => {}).finally(() => { if (ctx === S.openToken) quickBadge(false); });
        }
      }
    }
    if (!px) {
      if (!buf) buf = await fetchProxy();
      if (ctx !== S.openToken) return;
      px = parseProxy(buf);
    }
    S.px = px; S.mode = px.mode;
    R.setProxy(px);
    R.setLens(null); S.lens = null;
    R.setDepth(null); S.depth = null; S.depthId = null; S.depthErr = null; S.showDepth = false; S.depthReveal = null;
    local.reset();
    let recipe = null, note = '';
    const vs = info.versions || [];
    const wanted = vs.find((v) => v.editId === S.pendingVersion);
    S.pendingVersion = null;
    S.target = info.editId; // the saved version this editor session updates (null = new version)
    if (info.note) note = info.note;
    if (info.draft) {
      recipe = info.draft;
      S.target = vs.some((v) => v.editId === info.draftEditId) ? info.draftEditId : null;
      note = 'Ungespeicherte Änderungen wiederhergestellt.';
    } else if (wanted) { recipe = wanted.recipe; S.target = wanted.editId; note = `${wanted.name} geladen.`; }
    else if (info.saved) { recipe = info.saved; note = vs.length > 1 ? `${targetVersion()?.name || 'Bearbeitung'} geladen (${vs.length} Versionen).` : 'Gespeicherte Bearbeitung geladen.'; }
    S.recipe = mergeRecipe(recipe, S.mode);
    if (info.draft) {
      const key = JSON.stringify(S.recipe);
      const same = vs.find((v) => v.editId === S.target && JSON.stringify(mergeRecipe(v.recipe, S.mode)) === key)
        || (!S.target && [...vs].reverse().find((v) => JSON.stringify(mergeRecipe(v.recipe, S.mode)) === key));
      if (same) { // e.g. reopened while the draft was being saved: nothing unsaved
        S.target = same.editId; info.draft = null; recipe = same.recipe;
        note = `${same.name} geladen.`;
        api(`/api/draft/${id}`, { method: 'PUT', json: { recipe: null } }).then(() => markDrafts([id], false)).catch(() => {});
      }
    }
    S.history = []; S.hIndex = -1;
    rememberCrop();
    pushHistory(recipe ? (info.draft ? 'Entwurf' : targetVersion()?.name || 'Gespeicherte Bearbeitung') : 'Geöffnet');
    renderVersions();
    refreshControls();
    updateSaveInfo();
    renderLocation();
    renderAlbums();
    renderKeywords($('#kw-body'), S.id, S.info);
    local.renderMasks(); local.renderSpots();
    loadLens();
    stageMsg(null);
    layout(); draw();
    if (!recipe && info.merged?.options?.autoTone) autoTone(); // like Lightroom's HDR "Auto settings"
    endPeek();
    if (note) toast(note);
    setTimeout(() => { if (S.id === id) { prefetchNext(); preloadPeeks(); } }, 500);
  } catch (e) {
    endPeek();
    stageMsg('Fehler: ' + e.message);
  }
}

/** the editable preview from Immich's preview -> the real one (RAW development) */
function swapProxy(px) {
  S.px = px;
  R.setProxy(px);
  if (S.lens) { S.lensKey = null; loadLens(); }
  layout(); draw();
}
function quickBadge(on) {
  const b = $('#quick-badge');
  b.classList.toggle('hidden', !on);
}

function targetVersion() { return S.info?.versions?.find((v) => v.editId === S.target) || null; }
function nextVersionNo() { return Math.max(0, ...(S.info?.versions || []).map((v) => v.n || 1)) + 1; }
const fmtDate = (d) => new Date(d).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: '2-digit', hour: '2-digit', minute: '2-digit' });

// ---------------------------------------------------------------- prefetch the next photo
const pre = new Map(); // asset id -> { t, info: Promise, buf: Promise<ArrayBuffer|null> }
function previewSize() { return settings.preview === 'auto' ? (S.mobile ? 1280 : 2048) : +settings.preview; }
function proxyUrl(id) { return `/api/proxy/${id}?size=${previewSize()}`; }
function prefetchMode() { return settings.prefetch === 'auto' ? (S.mobile ? 'server' : 'full') : settings.prefetch; }
function takePrefetched(id) {
  const e = pre.get(id);
  pre.delete(id);
  return e && Date.now() - e.t < 3 * 60 * 1000 ? e : null;
}
function prefetchAsset(id, follow = true) {
  if (pre.has(id) || id === S.id) return;
  const e = { t: Date.now() };
  pre.set(id, e);
  e.info = api(`/api/asset/${id}`).catch(() => null);
  e.buf = e.info.then(async (inf) => {
    if (!inf) return null;
    if (inf.redirect) { pre.delete(id); if (follow) prefetchAsset(inf.redirect, false); return null; }
    const r = await authFetch(proxyUrl(id));
    return r.ok ? r.arrayBuffer() : null;
  }).catch(() => null);
  e.buf.then((b) => { e.bufDone = !!b; });
  while (pre.size > 3) pre.delete(pre.keys().next().value);
}
function prefetchNext() {
  const mode = prefetchMode();
  if (mode === 'off' || S.view !== 'develop') return;
  const items = S.lib.items;
  const i = items.findIndex((a) => a.id === S.id || a.id === S.openedVia);
  const next = i >= 0 ? items[i + (S.navDir || 1)] : null;
  if (!next) return;
  if (mode === 'server') {
    authFetch(`/api/prefetch/${next.id}?size=${previewSize()}`, { method: 'POST' }).catch(() => {});
  } else prefetchAsset(next.id);
}

function updateSaveInfo() {
  const v = targetVersion();
  $('#save-info').innerHTML = v
    ? `Du bearbeitest <b>${v.name}</b> (gespeichert ${fmtDate(v.savedAt)}).<br>Das Original bleibt unverändert, die Versionen liegen im Stapel darüber.`
    : S.info?.versions?.length
      ? `Neue Version – wird als Version ${nextVersionNo()} gespeichert. Das Original bleibt unverändert.`
      : 'Noch nicht gespeichert. Das Original bleibt immer unverändert.';
  updateSaveButton();
  renderPhotoInfo();
  const name = S.info?.asset?.name || '';
  $('#file-name').textContent = v && S.info.versions.length > 1 ? `${name} · ${v.name}` : name;
}

/** list of saved versions ("duplicates") of the open original */
/** edit a saved version (v) or start again from the unedited original (v = null); undoable */
function switchTarget(v, label) {
  S.target = v ? v.editId : null;
  S.recipe = v ? mergeRecipe(v.recipe, S.mode) : defaultRecipe(S.mode);
  if (S.tool === 'crop') setTool(null);
  rememberCrop();
  if (S.maskSel >= (S.recipe.masks || []).length) S.maskSel = -1;
  if (S.spotSel >= (S.recipe.spots || []).length) S.spotSel = -1;
  local.renderMasks(); local.renderSpots();
  pushHistory(label || (v ? `${v.name} geladen` : 'Neue Version'));
  refreshControls(); layout(); draw(); renderVersions(); saveDraftSoon(); updateDiscard();
}
function renderVersions() {
  const ul = $('#versions');
  ul.innerHTML = '';
  const vs = S.info?.versions || [];
  $('#versions-panel').classList.toggle('hidden', !vs.length);
  const dirty = () => {
    const base = targetVersion()?.recipe;
    return JSON.stringify(S.recipe) !== JSON.stringify(base ? mergeRecipe(base, S.mode) : defaultRecipe(S.mode));
  };
  const pick = (v) => {
    if ((v?.editId ?? null) === S.target) return;
    if (dirty() && !confirm('Ungespeicherte Änderungen verwerfen?\n(Sie bleiben im Verlauf, bis du ein anderes Foto öffnest.)')) return;
    switchTarget(v);
  };
  for (const v of [...vs].reverse()) {
    const li = h('li', { class: v.editId === S.target ? 'current' : '', title: 'Diese Version bearbeiten' },
      h('span', {}, v.name, h('span', { class: 'muted' }, ` · ${fmtDate(v.savedAt)}${v.stacked === false ? ' · eigenständig' : ''}`)),
      h('span', { class: 'v-acts' },
        S.status?.publicUrl ? h('a', { class: 'x', href: `${S.status.publicUrl}/photos/${v.editId}`, target: '_blank', rel: 'noopener', title: 'In Immich öffnen', onclick: (e) => e.stopPropagation() }, '↗') : null,
        h('button', { class: 'v-del', title: `${v.name} löschen`, 'aria-label': `${v.name} löschen`, onclick: (e) => { e.stopPropagation(); deleteVersion(v); } }, '🗑')));
    li.addEventListener('click', () => pick(v));
    ul.append(li);
  }
  const fresh = h('li', { class: S.target ? '' : 'current', title: 'Mit den Standardwerten neu beginnen und als weitere Version speichern' }, h('span', {}, '＋ Neue Version vom Original'));
  fresh.addEventListener('click', () => pick(null));
  ul.append(fresh);
  updateSaveInfo();
  updateDiscard();
}

// ====================================================================== viewer
// Library -> look at the photo (Immich's preview, zoom loads the full size) ->
// "Bearbeiten" opens the editor. Arrow keys / swipe go through the list.
const vImg = $('#v-img'), vPeek = $('#v-peek'), vStage = $('#v-stage');
const V = { z: 1, x: 0, y: 0, base: [0, 0], nat: [0, 0], ptrs: new Map(), g: null, lastTap: null };
function vItems() { return S.lib.items; }
function vNeighbourItem(dir) {
  const items = vItems();
  const i = items.findIndex((a) => a.id === S.vid);
  return i >= 0 ? items[i + dir] || null : null;
}
function openViewer(id) {
  const same = S.vid === id;
  S.vid = id;
  const it = vItems().find((a) => a.id === id);
  if (!same) {
    S.vAsset = it ? { ...it } : null;
    S.vInfo = null;
    vReset();
    vImg.dataset.full = '';
    if (vImg.dataset.id !== id) {
      vImg.classList.add('loading');
      vImg.dataset.id = id;
      vImg.src = peekSrc(id);
    }
    $('#v-msg').classList.add('hidden');
  }
  renderViewerBar(); renderViewerInfo();
  api(`/api/exif/${id}`).then((r) => {
    if (S.vid !== id) return;
    S.vInfo = r; S.vAsset = { ...(S.vAsset || {}), ...r.asset };
    renderViewerBar(); renderViewerInfo();
  }).catch(() => {});
  // neighbours: previews ready for swiping
  for (const d of [1, -1]) {
    const n = vNeighbourItem(d);
    if (n && !peekCache.has(n.id)) { const im = new Image(); im.src = peekSrc(n.id); peekCache.set(n.id, im); }
  }
  while (peekCache.size > 8) peekCache.delete(peekCache.keys().next().value);
  // looked at for a moment: get it ready for editing in the background
  clearTimeout(S.vPre);
  S.vPre = setTimeout(() => {
    if (S.vid !== id || S.view !== 'viewer' || settings.prefetch === 'off') return;
    const q = settings.source === 'immich' ? 'full=1' : `size=${previewSize()}`;
    authFetch(`/api/prefetch/${id}?${q}`, { method: 'POST' }).catch(() => {});
  }, 1500);
}
vImg.addEventListener('load', () => {
  vImg.classList.remove('loading');
  if (vImg.dataset.full) return; // the full size has the same shape
  V.nat = [vImg.naturalWidth, vImg.naturalHeight];
  vLayout();
});
vImg.addEventListener('error', () => {
  if (vImg.dataset.full) return;
  vImg.classList.remove('loading');
  const m = $('#v-msg'); m.textContent = 'Vorschau nicht verfügbar.'; m.classList.remove('hidden');
});
function renderViewerBar() {
  const a = S.vAsset;
  $('#v-name').textContent = a?.name || '';
  const el = $('#v-rating');
  el.replaceChildren();
  const i = vItems().findIndex((x) => x.id === S.vid);
  $('#v-prev').disabled = i <= 0;
  $('#v-next').disabled = i < 0 || i >= vItems().length - 1;
  const dr = S.vInfo?.darkroom;
  const badge = $('#v-badge');
  badge.textContent = dr?.edit ? `✎ Bearbeitung${dr.version ? ` · Version ${dr.version}` : ''}` : dr?.versions ? `${dr.versions} ${dr.versions === 1 ? 'Version' : 'Versionen'} gespeichert` : '';
  badge.classList.toggle('hidden', !badge.textContent || !!settings.photoInfo);
  if (!a) return;
  $('#v-rate').classList.toggle('active', a.rating > 0 || !!a.favorite);
  for (let n = 1; n <= 5; n++) {
    el.append(h('button', { class: 'star' + (a.rating >= n ? ' on' : ''), title: `${n} ${n === 1 ? 'Stern' : 'Sterne'} (${n})`,
      onclick: () => setFlags([S.vid], { rating: a.rating === n ? null : n }) }, '★'));
  }
  el.append(
    h('button', { class: 'flag fav' + (a.favorite ? ' on' : ''), title: 'Favorit (P)', onclick: () => setFlags([S.vid], { favorite: !a.favorite }) }, '♥'),
    h('button', { class: 'flag rej' + (a.rating === -1 ? ' on' : ''), title: 'Ablehnen (X)', onclick: () => setFlags([S.vid], { rating: a.rating === -1 ? null : -1 }) }, '✕'));
}
function renderViewerInfo() {
  const box = $('#v-info');
  const on = !!settings.photoInfo && !!S.vAsset;
  box.classList.toggle('hidden', !on);
  $('#v-badge').classList.toggle('hidden', !$('#v-badge').textContent || !!settings.photoInfo);
  if (!on) return;
  const dr = S.vInfo?.darkroom;
  const edit = dr?.edit ? [`Bearbeitung${dr.version ? ` (Version ${dr.version})` : ''}`, dr.savedAt ? `gespeichert ${fmtWhen(dr.savedAt)}` : '']
    : dr?.versions ? [`${dr.versions} ${dr.versions === 1 ? 'Version' : 'Versionen'} gespeichert`, ''] : null;
  box.replaceChildren(...infoContent(S.vAsset, S.vInfo?.exif || {}, edit, S.vid));
}
function editFromViewer() {
  if (!S.vid) return;
  S.navDir = 1; S.openedVia = null; S.fromViewer = S.vid;
  location.hash = `#/edit/${S.vid}`;
}
function vGo(dir) {
  const n = vNeighbourItem(dir);
  if (!n) { toast(dir > 0 ? 'Letztes Foto der Liste.' : 'Erstes Foto der Liste.', { ms: 1500 }); return false; }
  location.replace(`#/view/${n.id}`); // "back" leads to the library, not through every photo
  return true;
}
/** back to the library: show the photo that was looked at (also once the list is reloaded) */
function revealCell(id) {
  S.revealId = id;
  requestAnimationFrame(() => revealNow());
}
function revealNow() {
  const id = S.revealId;
  if (!id || S.view !== 'library') return;
  const c = $(`#grid .cell[data-id="${id}"]`);
  if (!c) return;
  S.revealId = null;
  $$('#grid .cell.selected').forEach((x) => x.classList.remove('selected'));
  c.classList.add('selected');
  c.scrollIntoView({ block: 'nearest' });
}
// --- zoom and pan (CSS transform of the preview; the full size is loaded when zooming in)
function vReset() { V.z = 1; V.x = 0; V.y = 0; vApply(); }
function vLayout() {
  if (S.view !== 'viewer' || !V.nat[0]) return;
  const sw = vStage.clientWidth, sh = vStage.clientHeight;
  const f = Math.min(sw / V.nat[0], sh / V.nat[1]);
  V.base = [V.nat[0] * f, V.nat[1] * f];
  vImg.style.width = `${V.base[0]}px`; vImg.style.height = `${V.base[1]}px`;
  vApply();
}
function vMaxZ() {
  const W = S.vAsset?.w || V.nat[0];
  return Math.max(4, (W / (window.devicePixelRatio || 1)) / (V.base[0] || 1) * 2);
}
function vClamp() {
  const sw = vStage.clientWidth, sh = vStage.clientHeight;
  const mx = Math.max(0, (V.base[0] * V.z - sw) / 2), my = Math.max(0, (V.base[1] * V.z - sh) / 2);
  V.x = Math.max(-mx, Math.min(mx, V.x)); V.y = Math.max(-my, Math.min(my, V.y));
}
function vApply(anim) {
  vClamp();
  vImg.style.transition = anim ? 'transform .22s ease-out' : 'none';
  vImg.style.transform = `translate(-50%,-50%) translate(${V.x}px,${V.y}px) scale(${V.z})`;
  vStage.classList.toggle('zoomed', V.z > 1.01);
  // sharper than the preview is needed: load the full size once
  if (V.z > 1.01 && !vImg.dataset.full && S.vid && V.base[0] * V.z * (window.devicePixelRatio || 1) > V.nat[0] * 1.15) {
    const id = S.vid;
    vImg.dataset.full = 'loading';
    const im = new Image();
    im.onload = () => { if (S.vid === id && vImg.dataset.id === id) { vImg.dataset.full = '1'; vImg.src = im.src; } };
    im.onerror = () => { if (S.vid === id) vImg.dataset.full = 'none'; };
    im.src = `/api/thumb/${id}?size=fullsize`;
  }
}
function vZoomAt(nz, cx, cy, anim) {
  const r = vStage.getBoundingClientRect();
  const px = cx - r.left - r.width / 2, py = cy - r.top - r.height / 2;
  nz = Math.max(1, Math.min(vMaxZ(), nz));
  V.x = px - (px - V.x) * (nz / V.z); V.y = py - (py - V.y) * (nz / V.z);
  V.z = nz;
  vApply(anim);
}
function vToggleZoom(cx, cy) {
  if (V.z > 1.01) { V.z = 1; V.x = 0; V.y = 0; vApply(true); return; }
  const r = vStage.getBoundingClientRect();
  const W = S.vAsset?.w || V.nat[0];
  const one = Math.max(2, W / (window.devicePixelRatio || 1) / (V.base[0] || 1));
  vZoomAt(Math.min(one, vMaxZ()), cx ?? r.left + r.width / 2, cy ?? r.top + r.height / 2, true);
}
vStage.addEventListener('wheel', (e) => { e.preventDefault(); vZoomAt(V.z * Math.exp(-e.deltaY * 0.0015), e.clientX, e.clientY); }, { passive: false });
vStage.addEventListener('dblclick', (e) => { if (e.target.closest('button')) return; if (performance.now() - (V.touchT || 0) > 800) vToggleZoom(e.clientX, e.clientY); });
vStage.addEventListener('pointerdown', (e) => {
  if (e.target.closest('button, a') || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if (e.pointerType !== 'mouse') V.touchT = performance.now();
  V.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  try { vStage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  if (V.ptrs.size === 2) {
    const [a, b] = [...V.ptrs.values()];
    V.g = { type: 'pinch', d0: Math.hypot(a.x - b.x, a.y - b.y) || 1, z0: V.z };
  } else V.g = { type: 'one', x: e.clientX, y: e.clientY, vx: V.x, vy: V.y, moved: false, t: performance.now() };
});
vStage.addEventListener('pointermove', (e) => {
  if (!V.ptrs.has(e.pointerId) || !V.g) return;
  V.ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (V.g.type === 'pinch' && V.ptrs.size >= 2) {
    const [a, b] = [...V.ptrs.values()];
    vZoomAt(V.g.z0 * Math.hypot(a.x - b.x, a.y - b.y) / V.g.d0, (a.x + b.x) / 2, (a.y + b.y) / 2);
    return;
  }
  if (V.g.type !== 'one') return;
  const dx = e.clientX - V.g.x, dy = e.clientY - V.g.y;
  if (!V.g.moved && Math.hypot(dx, dy) > 6) V.g.moved = true;
  if (!V.g.moved) return;
  if (V.z > 1.01) { V.x = V.g.vx + dx; V.y = V.g.vy + dy; vApply(); return; }
  if (e.pointerType !== 'mouse' || Math.abs(dx) > Math.abs(dy)) vSwipeMove(dx);
});
function vPointerEnd(e) {
  if (!V.ptrs.has(e.pointerId)) return;
  V.ptrs.delete(e.pointerId);
  const g = V.g;
  if (V.ptrs.size === 1 && g?.type === 'pinch') { const [p] = [...V.ptrs.values()]; V.g = { type: 'one', x: p.x, y: p.y, vx: V.x, vy: V.y, moved: true, t: performance.now() }; return; }
  if (V.ptrs.size) return;
  V.g = null;
  if (!g || g.type !== 'one') return;
  const dx = e.clientX - g.x;
  if (g.moved && V.z <= 1.01) {
    const fast = Math.abs(dx) / Math.max(1, performance.now() - g.t) > 0.5 && Math.abs(dx) > 30;
    if ((Math.abs(dx) > vStage.clientWidth * 0.22 || fast) && vNeighbourItem(dx < 0 ? 1 : -1)) vSwipeCommit(dx < 0 ? 1 : -1);
    else vSwipeCancel();
  } else if (!g.moved && e.pointerType !== 'mouse') { // double tap: zoom
    const now = performance.now();
    if (V.lastTap && now - V.lastTap.t < 320 && Math.hypot(e.clientX - V.lastTap.x, e.clientY - V.lastTap.y) < 40) { V.lastTap = null; vToggleZoom(e.clientX, e.clientY); }
    else V.lastTap = { t: now, x: e.clientX, y: e.clientY };
  }
}
vStage.addEventListener('pointerup', vPointerEnd);
vStage.addEventListener('pointercancel', vPointerEnd);
const vShift = (el, x, anim) => {
  el.style.transition = anim ? `transform ${anim}ms cubic-bezier(.2,.7,.3,1)` : 'none';
  el.style.transform = `translate(-50%,-50%) translate(${x}px,0)`;
};
function vSwipeMove(dx) {
  const dir = dx < 0 ? 1 : -1;
  const n = vNeighbourItem(dir);
  if (!n) dx *= 0.3;
  vShift(vImg, dx);
  if (n) {
    if (vPeek.dataset.id !== n.id) { vPeek.src = peekSrc(n.id); vPeek.dataset.id = n.id; }
    const f = (im) => { const sw = vStage.clientWidth, sh = vStage.clientHeight, w = im.naturalWidth || 1, hh = im.naturalHeight || 1, k = Math.min(sw / w, sh / hh); vPeek.style.width = `${w * k}px`; vPeek.style.height = `${hh * k}px`; };
    if (vPeek.complete) f(vPeek); else vPeek.onload = () => f(vPeek);
    vPeek.classList.remove('hidden');
    vShift(vPeek, dx + dir * (vStage.clientWidth + SWIPE_GAP));
  } else vPeek.classList.add('hidden');
}
function vSwipeCancel() {
  vShift(vImg, 0, 200);
  if (!vPeek.classList.contains('hidden')) {
    const dir = parseFloat(vPeek.style.transform.split('translate(')[2]) > 0 ? 1 : -1;
    vShift(vPeek, dir * (vStage.clientWidth + SWIPE_GAP), 200);
    setTimeout(() => vPeek.classList.add('hidden'), 210);
  }
}
function vSwipeCommit(dir) {
  const w = vStage.clientWidth + SWIPE_GAP;
  vShift(vImg, -dir * w, 220);
  vShift(vPeek, 0, 220);
  setTimeout(() => {
    // the neighbour's preview becomes the photo; no flash
    const n = vNeighbourItem(dir);
    if (!n) { vSwipeCancel(); return; }
    vImg.dataset.id = n.id; vImg.dataset.full = '';
    V.nat = [vPeek.naturalWidth || V.nat[0], vPeek.naturalHeight || V.nat[1]];
    vImg.src = vPeek.src;
    vPeek.classList.add('hidden');
    V.z = 1; V.x = 0; V.y = 0;
    vLayout();
    vGo(dir);
  }, 230);
}
$('#v-prev').addEventListener('click', () => vGo(-1));
$('#v-next').addEventListener('click', () => vGo(1));
$('#btn-view-edit').addEventListener('click', editFromViewer);
$('#v-btn-info').addEventListener('click', () => togglePhotoInfo());
$('#v-btn-exif').addEventListener('click', () => showExif(S.vid));
$('#v-rate').addEventListener('click', () => { if (S.vid) rateMenu([S.vid]); });
new ResizeObserver(() => vLayout()).observe(vStage);

// ====================================================================== editor: hide the side panels / the editing bar
function togglePanels(off = !S.panelsOff) {
  S.panelsOff = off;
  $('#develop').classList.toggle('panels-off', off);
  for (const b of [$('#btn-panels'), $('#m-panels')]) { b.classList.toggle('active', off); b.classList.toggle('off', off); b.setAttribute('aria-pressed', String(off)); }
  $('#m-panels').title = off ? 'Bearbeitungsleiste einblenden' : 'Bearbeitungsleiste ausblenden';
  requestAnimationFrame(() => { layout(); draw(); });
}
$('#btn-panels').addEventListener('click', () => togglePanels());
$('#m-panels').addEventListener('click', () => togglePanels());

/** delete a saved version (its file goes to Immich's trash) */
async function deleteVersion(v) {
  const id = S.id;
  if (!id || S.saving || jobs.pendingFor(id)) { toast('Bitte warten, bis das Speichern fertig ist.'); return; }
  if (!confirm(`${v.name} löschen?\n\nDie Datei kommt in den Papierkorb von Immich und lässt sich dort wiederherstellen. Das Original bleibt unverändert.`)) return;
  try {
    const res = await api(`/api/version/${id}/${v.editId}`, { method: 'DELETE' });
    S.lib.stale = true;
    pre.delete(id);
    if (S.id !== id) return;
    const wasTarget = S.target === v.editId;
    const dirty = wasTarget && JSON.stringify(S.recipe) !== JSON.stringify(mergeRecipe(v.recipe, S.mode));
    S.info.versions = res.versions; S.info.editId = res.editId;
    if (wasTarget) {
      if (dirty) S.target = null; // keep the changes: they become a new version
      else {
        const nv = res.versions.find((x) => x.editId === res.editId);
        S.target = nv ? nv.editId : null;
        S.recipe = nv ? mergeRecipe(nv.recipe, S.mode) : defaultRecipe(S.mode);
        rememberCrop();
        pushHistory(nv ? `${nv.name} geladen` : 'Original');
        refreshControls(); layout(); draw();
      }
      saveDraftSoon();
    }
    renderVersions();
    toast(`${v.name} gelöscht – in Immichs Papierkorb wiederherstellbar.${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 6000 });
  } catch (e) {
    toast('Löschen fehlgeschlagen: ' + e.message, { error: true });
  }
}

// ---------------------------------------------------------------- photo info overlay (I)
const fmtMB = (b) => (b >= 1e9 ? `${(b / 1e9).toLocaleString('de-DE', { maximumFractionDigits: 2 })} GB` : `${(b / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MB`);
function fmtShutter(t) {
  if (t == null || t === '') return '';
  if (typeof t === 'string' && t.includes('/')) return `${t} s`;
  const v = +t;
  if (!isFinite(v) || v <= 0) return String(t);
  return v >= 0.5 ? `${Math.round(v * 10) / 10} s` : `1/${Math.round(1 / v)} s`;
}
function togglePhotoInfo(on = !settings.photoInfo) {
  settings.photoInfo = on;
  storeSettings();
  renderPhotoInfo();
}
/** rows of the info overlay: a = slim asset, ex = EXIF, edit = [line, sub] */
function infoContent(a, ex, edit, exifId) {
  const rows = [];
  const row = (icon, main, sub) => { if (main) rows.push(h('div', { class: 'pi-row' }, h('span', { class: 'pi-ico', 'aria-hidden': 'true' }, icon), h('div', {}, h('div', {}, main), sub ? h('div', { class: 'pi-sub' }, sub) : null))); };
  // when it was taken (local time of the place)
  const d = a.date && new Date(a.date);
  if (d && !isNaN(d)) {
    row('🕓', d.toLocaleDateString('de-DE', { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }),
      d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' }) + (ex.timeZone ? ` · ${ex.timeZone}` : ''));
  }
  // camera, lens, exposure
  const cam = cameraName(ex);
  const expo = exposureLine(ex);
  if (cam || expo) row('📷', cam || 'Unbekannte Kamera', [ex.lensModel, expo].filter(Boolean).join('\n'));
  // file
  const W = a.w || ex.exifImageWidth, H = a.h || ex.exifImageHeight;
  const ext = (a.name || '').split('.').pop().toUpperCase();
  const size = W && H ? `${W} × ${H} px · ${(W * H / 1e6).toLocaleString('de-DE', { maximumFractionDigits: 1 })} MP` : '';
  row('🖼', size || ext, [a.raw ? `RAW (${ext})` : ext, ex.fileSizeInByte ? fmtMB(ex.fileSizeInByte) : ''].filter(Boolean).join(' · '));
  // place
  const place = [ex.city, ex.state, ex.country].filter(Boolean).filter((x, i, l) => l.indexOf(x) === i).join(', ');
  if (place || ex.latitude != null) row('📍', place || 'Standort gespeichert', ex.latitude != null ? `${(+ex.latitude).toFixed(5)}, ${(+ex.longitude).toFixed(5)}` : '');
  if (edit) row('✎', edit[0], edit[1]);
  return [h('div', { class: 'pi-name', title: a.name || '' }, a.name || ''), ...rows,
    exifId ? h('button', { class: 'small pi-more', onclick: () => showExif(exifId) }, 'Alle EXIF-Daten …') : null];
}
function cameraName(ex) {
  const make = (ex.make || '').trim(), model = (ex.model || '').trim();
  return model && make && model.toLowerCase().startsWith(make.split(' ')[0].toLowerCase()) ? model : [make, model].filter(Boolean).join(' ');
}
function exposureLine(ex) {
  return [ex.focalLength ? `${Math.round(ex.focalLength * 10) / 10} mm` : '', ex.fNumber ? `f/${ex.fNumber}` : '', fmtShutter(ex.exposureTime), ex.iso ? `ISO ${ex.iso}` : ''].filter(Boolean).join(' · ');
}
const fmtWhen = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' });
function renderPhotoInfo() {
  for (const b of [$('#btn-info'), $('#v-btn-info')]) {
    b.classList.toggle('active', !!settings.photoInfo);
    b.setAttribute('aria-pressed', String(!!settings.photoInfo));
  }
  renderViewerInfo();
  renderExifPanel();
  const box = $('#photo-info');
  const on = !!settings.photoInfo && !!S.info;
  box.classList.toggle('hidden', !on);
  if (!on) return;
  const v = targetVersion(), n = S.info.versions?.length || 0;
  const edit = [v ? `${v.name} von ${n}` : n ? `Neue Version (${n} gespeichert)` : 'Noch keine gespeicherte Bearbeitung', v?.savedAt ? `gespeichert ${fmtWhen(v.savedAt)}` : ''];
  box.replaceChildren(...infoContent(S.info.asset || {}, S.info.exif || {}, edit, S.id));
}
/** editor, left: the key EXIF data and a way to all of them */
function renderExifPanel() {
  const body = $('#exif-body');
  if (!body) return;
  if (!S.info) { body.replaceChildren(); return; }
  const a = S.info.asset || {}, ex = S.info.exif || {};
  const kv = [];
  const add = (k, v) => { if (v) kv.push(h('dt', {}, k), h('dd', {}, v)); };
  const d = a.date && new Date(a.date);
  add('Aufnahme', d && !isNaN(d) ? d.toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'medium', timeZone: 'UTC' }) : '');
  add('Kamera', cameraName(ex));
  add('Objektiv', ex.lensModel);
  add('Belichtung', exposureLine(ex));
  add('Größe', a.w && a.h ? `${a.w} × ${a.h} px` : '');
  add('Datei', [a.name, ex.fileSizeInByte ? fmtMB(ex.fileSizeInByte) : ''].filter(Boolean).join(' · '));
  body.replaceChildren(h('dl', { class: 'exif-kv' }, ...kv),
    h('button', { class: 'small', id: 'btn-exif-all', onclick: () => showExif(S.id) }, 'Alle EXIF-Daten …'));
}

// ---------------------------------------------------------------- EXIF dialog (every tag, via exiftool)
const EXIF_LABELS = {
  make: 'Hersteller', model: 'Modell', lensModel: 'Objektiv', fNumber: 'Blende', focalLength: 'Brennweite',
  exposureTime: 'Belichtungszeit', iso: 'ISO', dateTimeOriginal: 'Aufnahmezeit', modifyDate: 'Geändert', timeZone: 'Zeitzone',
  exifImageWidth: 'Breite (px)', exifImageHeight: 'Höhe (px)', orientation: 'Ausrichtung', fileSizeInByte: 'Dateigröße',
  latitude: 'Breitengrad', longitude: 'Längengrad', city: 'Ort', state: 'Region', country: 'Land', description: 'Beschreibung',
  rating: 'Bewertung', projectionType: 'Projektion', colorspace: 'Farbraum', bitsPerSample: 'Bits pro Kanal',
  profileDescription: 'Farbprofil', fps: 'Bilder/s', livePhotoCVID: 'Live-Foto',
};
async function showExif(id) {
  if (!id) return;
  const body = h('div', { class: 'exif-body' }, h('div', { class: 'muted' }, h('span', { class: 'spinner' }), ' Wird gelesen …'));
  const search = h('input', { type: 'search', class: 'exif-search', placeholder: 'Suchen (z. B. Objektiv, ISO, GPS) …', 'aria-label': 'EXIF-Daten durchsuchen' });
  const title = h('h3', {}, 'EXIF-Daten');
  const sub = h('div', { class: 'muted small-text' });
  modal([h('div', { class: 'exif-modal' }, title, sub, search, body),
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => modal(null) }, 'Schließen'))]);
  let r;
  try { r = await api(`/api/exif/${id}?full=1`); } catch (e) { body.replaceChildren(h('div', { class: 'muted' }, 'Fehler: ' + e.message)); return; }
  if (!$('#modal-box').contains(body)) return;
  title.textContent = `EXIF-Daten – ${r.asset?.name || ''}`;
  const n = r.tags ? Object.values(r.tags).reduce((t, g) => t + Object.keys(g).length, 0) : 0;
  sub.textContent = r.tags ? `${n} Einträge aus der Originaldatei` : r.tagsError ? `Ausführliche Daten nicht lesbar: ${r.tagsError}` : 'Ausführliche Daten nicht verfügbar (exiftool fehlt) – hier die Übersicht aus Immich.';
  const table = (obj, label) => h('table', {}, ...Object.entries(obj).map(([k, v]) => h('tr', {}, h('td', {}, label ? label(k) : k), h('td', {}, String(v)))));
  const sections = [];
  const fmtV = { fileSizeInByte: fmtMB, dateTimeOriginal: (v) => fmtWhen(v), modifyDate: (v) => fmtWhen(v), exposureTime: fmtShutter, focalLength: (v) => `${v} mm`, fNumber: (v) => `f/${v}` };
  const ex = Object.fromEntries(Object.entries(r.exif || {}).filter(([, v]) => v != null && v !== '').map(([k, v]) => [k, fmtV[k] ? fmtV[k](v) : v]));
  sections.push(h('details', { open: true }, h('summary', {}, 'Übersicht', h('span', { class: 'muted' }, 'aus Immich')), table(ex, (k) => EXIF_LABELS[k] || k)));
  const order = (g) => { const i = ['IFD0', 'ExifIFD', 'Composite', 'GPS', 'XMP-xmp', 'XMP-dc', 'XMP-exif', 'XMP-tiff', 'XMP-aux', 'IPTC', 'File'].indexOf(g); return i < 0 ? 50 : i; };
  const groups = Object.entries(r.tags || {}).sort(([a], [b]) => order(a) - order(b) || a.localeCompare(b));
  groups.forEach(([g, tags], i) => sections.push(h('details', { open: i < 3 }, h('summary', {}, g, h('span', { class: 'muted' }, `${Object.keys(tags).length}`)), table(tags))));
  body.replaceChildren(...sections);
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const d of body.querySelectorAll('details')) {
      let any = false;
      for (const tr of d.querySelectorAll('tr')) { const hit = !q || tr.textContent.toLowerCase().includes(q); tr.classList.toggle('hide', !hit); any ||= hit; }
      d.classList.toggle('hide', !any);
      if (q && any) d.open = true;
    }
  });
  if (!S.mobile) search.focus();
}

$('#btn-info').addEventListener('click', () => togglePhotoInfo());

function stageMsg(html) {
  const m = $('#stage-msg');
  if (!html) { m.classList.add('hidden'); return; }
  m.innerHTML = html; m.classList.remove('hidden');
}

// ====================================================================== develop: geometry helpers
function orientedDims(geo, w, h) { return geo.rot % 2 ? [h, w] : [w, h]; }
/** output-normalised -> source-normalised uv (mirror of engine.source_coords) */
function displayGeo() {
  const g = S.recipe.geometry;
  return S.tool === 'crop' ? { ...g, crop: [0, 0, 1, 1] } : g;
}

// ====================================================================== develop: layout / draw
const stage = $('#stage');
const canvas = $('#canvas');
let viewRect = [0, 0, 1, 1];

function fitInfo() {
  const geo = displayGeo();
  const [pw, ph] = R.outputSize(geo); // proxy px
  const sc = S.px.fullW / S.px.w;
  const fullW = pw * sc, fullH = ph * sc; // full-res output px
  const sw = stage.clientWidth, sh = stage.clientHeight;
  const pad = S.tool === 'crop' ? 40 : 16;
  return { fullW, fullH, sw, sh, fitZ: Math.min((sw - 2 * pad) / fullW, (sh - 2 * pad) / fullH) };
}
function layout() {
  if (!S.px || S.view !== 'develop') return;
  const { fullW, fullH, sw, sh, fitZ } = fitInfo();
  const dpr = window.devicePixelRatio || 1;
  let cw, chh, left, top;
  const z = S.zoom === 'fit' || S.tool === 'crop' ? fitZ : S.zoom;
  S.curZ = z;
  const dispW = fullW * z, dispH = fullH * z;
  if (dispW <= sw && dispH <= sh) {
    cw = dispW; chh = dispH; left = (sw - cw) / 2; top = (sh - chh) / 2; viewRect = [0, 0, 1, 1];
    S.center = [0.5, 0.5];
  } else {
    cw = Math.min(sw, dispW); chh = Math.min(sh, dispH);
    left = (sw - cw) / 2; top = (sh - chh) / 2;
    const vw = cw / dispW, vh = chh / dispH;
    S.center = [clamp(S.center[0], vw / 2, 1 - vw / 2), clamp(S.center[1], vh / 2, 1 - vh / 2)];
    viewRect = [S.center[0] - vw / 2, S.center[1] - vh / 2, S.center[0] + vw / 2, S.center[1] + vh / 2];
  }
  Object.assign(canvas.style, { left: `${left}px`, top: `${top}px`, width: `${cw}px`, height: `${chh}px` });
  const W = Math.max(1, Math.round(cw * dpr)), Hh = Math.max(1, Math.round(chh * dpr));
  if (canvas.width !== W || canvas.height !== Hh) { canvas.width = W; canvas.height = Hh; }
  $('#zoom-label').textContent = `${Math.round(z * 100)} %`;
  stage.classList.toggle('pan', S.zoom !== 'fit' && S.tool !== 'crop' && (dispW > sw || dispH > sh));
  if (S.tool === 'crop') drawCropOverlay();
}
window.addEventListener('resize', () => { layout(); draw(); });

let rafPending = false;
function draw() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => {
    rafPending = false;
    if (!S.px || S.view !== 'develop') return;
    const rec = S.before ? { ...defaultRecipe(S.mode), geometry: S.recipe.geometry } : S.recipe;
    local.syncBrush();
    if (!S.before && (S.recipe.lensBlur?.amount > 0 || S.showDepth)) loadDepth();
    R.render(rec, S.mode, { view: viewRect, geometry: displayGeo(), bg: S.tool === 'crop' ? [0.06, 0.06, 0.06] : [0, 0, 0], clip: S.clip, showMask: S.before ? -1 : local.showMask(), showDepth: S.showDepth && !S.before });
    if (S.tool === 'mask' || S.tool === 'heal') local.drawOverlay();
    histogramSoon();
    positionTile();
    tileSoon();
  });
}

// ---------------------------------------------------------------- histogram
const histogramSoon = (() => {
  let t = 0, pending = false;
  return () => {
    if (pending) return;
    const wait = Math.max(0, 120 - (performance.now() - t));
    pending = true;
    setTimeout(() => { pending = false; t = performance.now(); drawHistogram(); }, wait);
  };
})();

function drawHistogram() {
  if (!S.px) return;
  const rec = S.before ? { ...defaultRecipe(S.mode), geometry: S.recipe.geometry } : S.recipe;
  const { data } = R.readSmall(rec, S.mode, 220);
  const N = 128;
  const hr = new Uint32Array(N), hg = new Uint32Array(N), hb = new Uint32Array(N);
  for (let i = 0; i < data.length; i += 4) {
    hr[data[i] >> 1]++; hg[data[i + 1] >> 1]++; hb[data[i + 2] >> 1]++;
  }
  const cv = $('#histogram'), g = cv.getContext('2d');
  const W = cv.width, Hh = cv.height;
  g.clearRect(0, 0, W, Hh);
  let max = 1;
  for (let i = 2; i < N - 2; i++) max = Math.max(max, hr[i], hg[i], hb[i]);
  g.globalCompositeOperation = 'lighter';
  for (const [arr, col] of [[hr, 'rgba(220,60,60,0.75)'], [hg, 'rgba(60,200,80,0.75)'], [hb, 'rgba(70,110,235,0.8)']]) {
    g.fillStyle = col;
    g.beginPath(); g.moveTo(0, Hh);
    for (let i = 0; i < N; i++) g.lineTo((i / (N - 1)) * W, Hh - Math.min(1, arr[i] / max) * (Hh - 4));
    g.lineTo(W, Hh); g.closePath(); g.fill();
  }
  g.globalCompositeOperation = 'source-over';
  // clipping indicators
  const tot = data.length / 4;
  const clipHi = (hr[N - 1] + hg[N - 1] + hb[N - 1]) / tot, clipLo = (hr[0] + hg[0] + hb[0]) / tot;
  // like Lightroom: triangles in the corners, lit when something clips, click shows it in the photo
  const tri = (x0, dir, lit, on, col) => {
    g.beginPath(); g.moveTo(x0, 4); g.lineTo(x0 + dir * 22, 4); g.lineTo(x0, 26); g.closePath();
    g.fillStyle = lit ? col : '#3a3f48'; g.fill();
    if (on) { g.lineWidth = 3; g.strokeStyle = '#fff'; g.stroke(); }
  };
  tri(4, 1, clipLo > 0.003, S.clip & 2, '#4aa3ff');
  tri(W - 4, -1, clipHi > 0.003, S.clip & 1, '#ff5050');
  S.histLum = { r: hr, g: hg, b: hb, max };
  if (curveUI) curveUI.draw();
}

/** clipping overlay: bit 1 highlights (red), bit 2 shadows (blue) */
function toggleClip(bits) {
  S.clip = (S.clip & bits) === bits ? S.clip & ~bits : S.clip | bits;
  $('#btn-clip')?.classList.toggle('active', !!S.clip);
  $$('.clip-btn').forEach((b) => b.classList.toggle('on', !!S.clip));
  draw(); drawHistogram();
}
$('#btn-clip').addEventListener('click', () => toggleClip(3));
$('#histogram').addEventListener('click', (e) => {
  const r = e.currentTarget.getBoundingClientRect(), x = (e.clientX - r.left) / r.width;
  if (x < 0.15) toggleClip(2); else if (x > 0.85) toggleClip(1);
});

// ---------------------------------------------------------------- 100% tiles from the server
let tileReq = 0;
let tileState = null; // { key, region, url }
function tileWanted() {
  if (!S.px || S.tool || S.before || S.zoom === 'fit') return null;
  const dpr = window.devicePixelRatio || 1;
  const proxyScale = S.px.w / S.px.fullW;
  const scale = Math.min(1, S.curZ * dpr);
  if (scale <= proxyScale * 1.1) return null;
  return { region: viewRect.slice(), scale, key: JSON.stringify(S.recipe) };
}
const tileSoon = debounce(async () => {
  const want = tileWanted();
  if (!want) { $('#tile').classList.add('hidden'); tileState = null; return; }
  if (tileState && tileState.key === want.key && tileState.scale === want.scale &&
      tileState.region[0] <= want.region[0] + 1e-6 && tileState.region[1] <= want.region[1] + 1e-6 &&
      tileState.region[2] >= want.region[2] - 1e-6 && tileState.region[3] >= want.region[3] - 1e-6) return;
  const my = ++tileReq;
  // ask for a bit more than visible so small pans stay sharp
  const [x0, y0, x1, y1] = want.region, mx = (x1 - x0) * 0.15, my_ = (y1 - y0) * 0.15;
  const region = [clamp(x0 - mx, 0, 1), clamp(y0 - my_, 0, 1), clamp(x1 + mx, 0, 1), clamp(y1 + my_, 0, 1)];
  $('#zoom-label').innerHTML = `${Math.round(S.curZ * 100)} % <span class="spinner" style="width:10px;height:10px"></span>`;
  try {
    const r = await authFetch(`/api/tile/${S.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: S.recipe, region, scale: want.scale }) });
    if (!r.ok) throw new Error(r.statusText);
    const got = JSON.parse(r.headers.get('X-Region'));
    const blob = await r.blob();
    if (my !== tileReq || want.key !== JSON.stringify(S.recipe)) return;
    if (tileState?.url) URL.revokeObjectURL(tileState.url);
    tileState = { key: want.key, scale: want.scale, region: got, url: URL.createObjectURL(blob) };
    $('#tile').src = tileState.url;
    positionTile();
  } catch (e) { /* keep the GPU preview */ }
  finally { if (my === tileReq) $('#zoom-label').textContent = `${Math.round(S.curZ * 100)} %`; }
}, 350);

function positionTile() {
  const img = $('#tile');
  if (!tileState || tileState.key !== JSON.stringify(S.recipe) || !tileWanted()) { img.classList.add('hidden'); return; }
  const [x0, y0, x1, y1] = tileState.region;
  const [v0, w0, v1, w1] = viewRect;
  const cl = parseFloat(canvas.style.left), ct = parseFloat(canvas.style.top);
  const cw = parseFloat(canvas.style.width), chh = parseFloat(canvas.style.height);
  const sx = cw / (v1 - v0), sy = chh / (w1 - w0);
  Object.assign(img.style, {
    left: `${cl + (x0 - v0) * sx}px`, top: `${ct + (y0 - w0) * sy}px`,
    width: `${(x1 - x0) * sx}px`, height: `${(y1 - y0) * sy}px`,
    clipPath: `inset(${Math.max(0, (w0 - y0) * sy)}px ${Math.max(0, (x1 - v1) * sx)}px ${Math.max(0, (y1 - w1) * sy)}px ${Math.max(0, (v0 - x0) * sx)}px)`,
  });
  img.classList.remove('hidden');
}

// ---------------------------------------------------------------- zoom & pan
function setZoom(z, anchor) {
  if (!S.px) return;
  const old = viewRect.slice();
  S.zoom = z;
  if (anchor && z !== 'fit') {
    // keep the point under the cursor fixed
    const [ax, ay, fx, fy] = anchor;
    layout();
    const vw = viewRect[2] - viewRect[0], vh = viewRect[3] - viewRect[1];
    S.center = [ax - (fx - 0.5) * vw, ay - (fy - 0.5) * vh];
  }
  layout(); draw();
  return old;
}
function eventToOut(e) {
  const r = canvas.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  return [viewRect[0] + fx * (viewRect[2] - viewRect[0]), viewRect[1] + fy * (viewRect[3] - viewRect[1]), fx, fy];
}
stage.addEventListener('wheel', (e) => {
  if (!S.px || S.tool === 'crop') return;
  e.preventDefault();
  const cur = S.curZ;
  const nz = clamp(cur * Math.exp(-e.deltaY * 0.0015), 0.02, 8);
  const r = stage.getBoundingClientRect();
  const { fitZ } = fitInfo();
  if (nz <= fitZ * 1.001) { setZoom('fit'); return; }
  const a = eventToOut(e);
  // fraction relative to stage (canvas may be smaller than stage)
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  setZoom(nz, [a[0], a[1], fx, fy]);
}, { passive: false });

// Mouse: drag pans when zoomed, double-click toggles 1:1, wheel zooms.
// Touch: one finger pans (or swipes to the next photo when not zoomed),
// two fingers pinch-zoom, double-tap toggles 1:1, press-and-hold shows "before".
const ptrs = new Map();
let gest = null, lastTap = null, holdTimer = 0;
function setBefore(on) { S.before = on; updateToolButtons(); draw(); }
function stopHold() { clearTimeout(holdTimer); holdTimer = 0; }
function pinchInfo() {
  const [a, b] = [...ptrs.values()];
  return { d: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2 };
}
function startOne(p, moved) {
  gest = { type: 'one', x: p.x, y: p.y, c: S.center.slice(), moved, touch: p.touch, t: performance.now() };
}
stage.addEventListener('pointerdown', (e) => {
  if (!S.px || (e.pointerType === 'mouse' && e.button !== 0)) return;
  if (e.target.closest('button, a')) return; // controls on the photo (info) are not gestures
  if (e.pointerType !== 'mouse') S.lastTouch = performance.now();
  if (S.tool === 'wb') { pickWB(e); return; }
  if (S.tool === 'focus') { pickFocus(e); return; }
  if (S.tool === 'crop') return;
  ptrs.set(e.pointerId, { x: e.clientX, y: e.clientY, touch: e.pointerType !== 'mouse' });
  try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  if (ptrs.size === 2) {
    stopHold();
    if (gest?.hold) setBefore(false);
    const { d, mx, my } = pinchInfo();
    const a = eventToOut({ clientX: mx, clientY: my });
    gest = { type: 'pinch', d0: d, z0: S.curZ, ax: a[0], ay: a[1] };
    return;
  }
  if (ptrs.size > 2) return;
  startOne(ptrs.get(e.pointerId), false);
  if (S.zoom !== 'fit') stage.classList.add('panning');
  if (gest.touch && !S.tool) {
    holdTimer = setTimeout(() => { if (gest?.type === 'one' && !gest.moved) { gest.hold = true; setBefore(true); } }, 380);
  }
});
stage.addEventListener('pointermove', (e) => {
  const p = ptrs.get(e.pointerId);
  if (!p) return;
  p.x = e.clientX; p.y = e.clientY;
  if (gest?.type === 'pinch') {
    if (ptrs.size < 2) return;
    const { d, mx, my } = pinchInfo();
    const { fitZ } = fitInfo();
    const nz = clamp(gest.z0 * (d / gest.d0), 0.02, 8);
    if (nz <= fitZ * 1.02) { if (S.zoom !== 'fit') setZoom('fit'); return; }
    const r = stage.getBoundingClientRect();
    setZoom(nz, [gest.ax, gest.ay, (mx - r.left) / r.width, (my - r.top) / r.height]);
    return;
  }
  if (!gest || gest.type !== 'one' || gest.hold) return;
  const dx = e.clientX - gest.x, dy = e.clientY - gest.y;
  if (!gest.moved) {
    if (Math.hypot(dx, dy) < (gest.touch ? 10 : 3)) return;
    gest.moved = true; stopHold();
    gest.swipe = gest.touch && S.zoom === 'fit' && !S.tool && Math.abs(dx) > Math.abs(dy);
  }
  if (gest.swipe) { swipeMove(dx); return; }
  if (S.zoom === 'fit') return;
  const vw = viewRect[2] - viewRect[0], vh = viewRect[3] - viewRect[1];
  const cw = parseFloat(canvas.style.width), chh = parseFloat(canvas.style.height);
  S.center = [gest.c[0] - (dx / cw) * vw, gest.c[1] - (dy / chh) * vh];
  layout(); draw();
});
function pointerEnd(e) {
  if (!ptrs.has(e.pointerId)) return;
  ptrs.delete(e.pointerId);
  stopHold();
  if (gest?.type === 'pinch') {
    // one finger left: keep panning with it, never treat it as a tap
    if (ptrs.size === 1) startOne([...ptrs.values()][0], true); else gest = null;
    return;
  }
  const g = gest;
  gest = null;
  stage.classList.remove('panning');
  if (!g || ptrs.size) { if (g?.swipe) swipeCancel(); return; }
  if (g.hold) { setBefore(false); return; }
  if (g.swipe) {
    const dx = e.clientX - g.x, dt = performance.now() - g.t;
    const dir = dx < 0 ? 1 : -1;
    const far = Math.abs(dx) > stage.clientWidth * 0.22 || (Math.abs(dx) > 40 && dt < 300);
    if (e.type === 'pointerup' && far && neighbourItem(dir)) swipeCommit(dir); else swipeCancel();
    return;
  }
  if (e.type !== 'pointerup' || !g.touch || S.tool) return;
  const dx = e.clientX - g.x, dy = e.clientY - g.y;
  if (!g.moved) {
    // double-tap: toggle fit / 1:1 at the tapped point
    const now = performance.now();
    if (lastTap && now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 40) {
      lastTap = null; toggleZoom(e);
    } else lastTap = { t: now, x: e.clientX, y: e.clientY };
  }
}

// ---------------------------------------------------------------- swipe: the photo follows the finger,
// the neighbour slides in (its preview is preloaded; the full photo is prefetched)
const peek = $('#peek');
const peekCache = new Map(); // id -> Image (preloaded previews)
const SWIPE_GAP = 28;
function peekSrc(id) { return `/api/thumb/${id}?size=preview`; }
function preloadPeeks() {
  for (const d of [1, -1]) {
    const it = neighbourItem(d);
    if (it && !peekCache.has(it.id)) { const im = new Image(); im.src = peekSrc(it.id); peekCache.set(it.id, im); }
  }
  while (peekCache.size > 6) peekCache.delete(peekCache.keys().next().value);
}
function setX(el, x, anim) {
  el.style.transition = anim ? `transform ${anim}ms cubic-bezier(.2,.7,.3,1)` : 'none';
  el.style.transform = x ? `translate3d(${x}px,0,0)` : '';
}
function swipeMove(dx) {
  const dir = dx < 0 ? 1 : -1;
  const it = neighbourItem(dir);
  if (!it) dx *= 0.3; // rubber band at the end of the list
  $('#tile').classList.add('hidden');
  setX(canvas, dx);
  if (it) {
    if (peek.dataset.id !== it.id) { peek.src = peekSrc(it.id); peek.dataset.id = it.id; }
    peek.classList.remove('hidden');
    peek.dataset.dir = dir;
    setX(peek, dx + dir * (stage.clientWidth + SWIPE_GAP));
  } else peek.classList.add('hidden');
}
function swipeCancel() {
  setX(canvas, 0, 220);
  if (!peek.classList.contains('hidden')) {
    setX(peek, +peek.dataset.dir * (stage.clientWidth + SWIPE_GAP), 220);
    setTimeout(() => { if (!S.peeking) peek.classList.add('hidden'); }, 230);
  }
}
function swipeCommit(dir) {
  const w = stage.clientWidth + SWIPE_GAP;
  S.peeking = true;
  setX(canvas, -dir * w, 240);
  setX(peek, 0, 240);
  stage.classList.add('peeking');
  setTimeout(() => {
    canvas.style.visibility = 'hidden';
    setX(canvas, 0);
    neighbour(dir);
  }, 250);
  setTimeout(() => { if (S.peeking) endPeek(); }, 15000); // safety net
}
/** show Immich's ready-made preview at once while the editable photo loads */
function showInstant(id) {
  S.peeking = true;
  canvas.style.visibility = 'hidden';
  $('#tile').classList.add('hidden');
  stage.classList.add('peeking');
  setX(peek, 0);
  if (peek.dataset.id !== id) { peek.src = peekSrc(id); peek.dataset.id = id; }
  peek.classList.remove('hidden');
}
function endPeek() {
  if (!S.peeking && peek.classList.contains('hidden')) return;
  S.peeking = false;
  canvas.style.visibility = '';
  setX(canvas, 0);
  stage.classList.remove('peeking');
  peek.classList.add('hidden');
  setX(peek, 0);
}
stage.addEventListener('pointerup', pointerEnd);
stage.addEventListener('pointercancel', pointerEnd);
stage.addEventListener('dblclick', (e) => {
  if (!S.px || S.tool || performance.now() - (S.lastTouch || 0) < 1000) return;
  toggleZoom(e);
});
stage.addEventListener('contextmenu', (e) => { if (S.lastTouch && performance.now() - S.lastTouch < 1500) e.preventDefault(); });
function neighbourItem(dir) {
  const items = S.lib.items;
  const i = items.findIndex((a) => a.id === S.id || a.id === S.openedVia);
  return i >= 0 ? items[i + dir] || null : null;
}
function neighbour(dir) {
  const items = S.lib.items;
  const i = items.findIndex((a) => a.id === S.id || a.id === S.openedVia);
  const j = i + dir;
  if (i >= 0 && j >= 0 && j < items.length) { S.navDir = dir; S.openedVia = null; location.hash = `#/edit/${items[j].id}`; }
  else if (i >= 0) toast(dir > 0 ? 'Letztes Foto der Liste.' : 'Erstes Foto der Liste.', { ms: 1500 });
}
function toggleZoom(e) {
  if (S.zoom === 'fit') {
    const a = e ? eventToOut(e) : [0.5, 0.5, 0.5, 0.5];
    S.center = [a[0], a[1]];
    setZoom(1 / (window.devicePixelRatio || 1));
  } else setZoom('fit');
}
$('#btn-fit').addEventListener('click', () => setZoom('fit'));
$('#btn-100').addEventListener('click', () => setZoom(1 / (window.devicePixelRatio || 1)));

// ====================================================================== recipe changes / history
function onChange() { angleWatcher(); draw(); updateAutoButtons(); updateDiscard(); }
const GEO_LABELS = new Set(['Winkel', 'Vertikal', 'Horizontal', 'Drehen', 'Seitenverhältnis', 'Skalieren', 'X-Versatz', 'Y-Versatz', 'Upright']);
function rememberCrop() {
  if (S.recipe) { angleWatcher.baseCrop = S.recipe.geometry.crop.slice(); angleWatcher.baseFor = S.id; }
}
function commit(label) {
  if (!GEO_LABELS.has(label)) rememberCrop();
  pushHistory(label);
  saveDraftSoon();
}
function pushHistory(label) {
  const snap = clone(S.recipe);
  const cur = S.history[S.hIndex];
  if (cur && cur.target === S.target && JSON.stringify(cur.recipe) === JSON.stringify(snap)) return;
  S.history = S.history.slice(0, S.hIndex + 1);
  // merge consecutive edits of the same control
  if (cur && cur.label === label && S.hIndex > 0 && performance.now() - cur.t < 1500) S.history.pop();
  S.history.push({ label, recipe: snap, target: S.target, t: performance.now() });
  if (S.history.length > 200) S.history.shift();
  S.hIndex = S.history.length - 1;
  renderHistory();
}
function gotoHistory(i) {
  if (i < 0 || i >= S.history.length) return;
  S.hIndex = i;
  S.recipe = clone(S.history[i].recipe);
  const tgt = S.history[i].target;
  if (tgt !== undefined && tgt !== S.target) { S.target = tgt; renderVersions(); }
  rememberCrop();
  if (S.maskSel >= (S.recipe.masks || []).length) S.maskSel = -1;
  if (S.spotSel >= (S.recipe.spots || []).length) S.spotSel = -1;
  local.renderMasks(); local.renderSpots();
  refreshControls(); renderHistory(); layout(); draw(); saveDraftSoon();
}
function renderHistory() {
  const ul = $('#history'); ul.innerHTML = '';
  S.history.forEach((e, i) => {
    const li = h('li', { class: i === S.hIndex ? 'current' : i > S.hIndex ? 'future' : '' }, e.label);
    li.addEventListener('click', () => gotoHistory(i));
    ul.prepend(li);
  });
  updateDiscard();
  $('#btn-undo').disabled = S.hIndex <= 0;
  $('#btn-redo').disabled = S.hIndex >= S.history.length - 1;
  updateAutoButtons();
}
$('#btn-undo').addEventListener('click', () => gotoHistory(S.hIndex - 1));
$('#btn-redo').addEventListener('click', () => gotoHistory(S.hIndex + 1));

function isUnchanged() {
  const base = targetVersion()?.recipe;
  return JSON.stringify(base ? mergeRecipe(base, S.mode) : defaultRecipe(S.mode)) === JSON.stringify(S.recipe);
}
function saveDraftNow() {
  if (!S.id || !S.recipe || !S.px) return Promise.resolve();
  const unchanged = isUnchanged();
  const id = S.id;
  return api(`/api/draft/${id}`, { method: 'PUT', keepalive: true, json: { recipe: unchanged ? null : S.recipe, editId: S.target } })
    .then(() => markDrafts([id, S.openedVia].filter(Boolean), !unchanged)).catch(() => {});
}
const saveDraftSoon = debounce(saveDraftNow, 1200);

/** Leaving a photo (next photo, library …): keep the draft and, with
 *  "automatisch speichern", hand it to the background save queue. */
function leaveAsset() {
  quickBadge(false);
  if (!S.id || !S.recipe || !S.px || S.saving) return;
  const id = S.id;
  const dirty = !isUnchanged();
  const done = saveDraftNow();
  if (dirty && settings.autosave) {
    S.reload = id; // reopen fresh after the background save
    jobs.hold([id]);
    done.then(() => jobs.add([id], true));
  }
}

// ====================================================================== controls
const controls = []; // { path, refresh() }
const controlsByPath = {};
const panelsEl = $('#panels');

function fmtNum(v, step) {
  const d = step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const s = Number(v).toFixed(d);
  return v > 0 && !s.startsWith('+') ? `+${s}` : s;
}

function slider(path, label, min, max, step = 1, opts = {}) {
  const def = () => opts.def ?? getPath(defaultRecipe(S.mode), path);
  const range = h('input', { type: 'range', min, max, step });
  const val = h('input', { type: 'text', class: 'val' });
  const lab = h('label', { title: 'Doppelklick: zurücksetzen' }, label);
  const row = h('div', { class: 'slider' }, lab, range, val);
  const ctl = { path, refresh, row, local: !!opts.local };
  row.__ctl = ctl;
  if (opts.track) range.style.setProperty('--track', opts.track);
  const fmt = opts.fmt || ((v) => (opts.signed === false ? String(Math.round(v * 100) / 100) : fmtNum(v, step)));
  const set = (v, label2) => {
    setPath(S.recipe, path, v);
    ctl.refresh();
    onChange();
    if (label2) commit(label2);
  };
  range.addEventListener('input', () => set(parseFloat(range.value)));
  range.addEventListener('change', () => commit(label));
  const reset = () => set(def(), `${label} zurückgesetzt`);
  lab.addEventListener('dblclick', reset);
  range.addEventListener('dblclick', reset);
  val.addEventListener('focus', () => val.select());
  val.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.stopPropagation(); val.blur(); }
    if (e.key === 'Escape') { e.stopPropagation(); refresh(); val.blur(); }
  });
  val.addEventListener('change', () => {
    const v = parseFloat(val.value.replace(',', '.'));
    if (Number.isFinite(v)) set(clamp(v, opts.hardMin ?? min, opts.hardMax ?? max), label); else refresh();
  });
  // Mobile: drag horizontally anywhere on the row (relative, like a jog wheel);
  // vertical drags scroll the sheet; double-tap resets.
  let lastTap = 0;
  row.addEventListener('pointerdown', (e) => {
    if (!(S.mobile || e.pointerType === 'touch') || !S.recipe || e.target === val || (!S.mobile && e.target === range)) return;
    const st = { id: e.pointerId, x: e.clientX, y: e.clientY, v: getPath(S.recipe, path), w: S.mobile ? range.getBoundingClientRect().width || row.clientWidth : Math.max(320, row.clientWidth * 1.5), moved: false };
    const move = (ev) => {
      if (ev.pointerId !== st.id) return;
      const dx = ev.clientX - st.x;
      if (!st.moved) {
        if (Math.abs(dx) < 6 || Math.abs(ev.clientY - st.y) > Math.abs(dx)) return;
        st.moved = true; row.classList.add('dragging');
        try { row.setPointerCapture(st.id); } catch { /* ignore */ }
      }
      const v = clamp(Math.round((st.v + (dx / st.w) * (max - min)) / step) * step, Math.min(min, st.v), Math.max(max, st.v));
      set(+v.toFixed(4));
    };
    const end = (ev) => {
      if (ev.pointerId !== st.id) return;
      row.removeEventListener('pointermove', move);
      row.removeEventListener('pointerup', end);
      row.removeEventListener('pointercancel', end);
      row.classList.remove('dragging');
      if (st.moved) { commit(label); return; }
      if (ev.type !== 'pointerup') return;
      const now = performance.now();
      if (now - lastTap < 320) { lastTap = 0; reset(); } else lastTap = now;
    };
    row.addEventListener('pointermove', move);
    row.addEventListener('pointerup', end);
    row.addEventListener('pointercancel', end);
  });
  function refresh() {
    if (!S.recipe) return;
    let v;
    try { v = getPath(S.recipe, path); } catch { return; }
    if (v === undefined) return;
    range.value = v;
    if (document.activeElement !== val) val.value = fmt(v);
    row.classList.toggle('changed', Math.abs(v - def()) > 1e-9);
    if (opts.onRefresh) opts.onRefresh(v, range);
  }
  controls.push(ctl);
  if (!opts.local) controlsByPath[path] = ctl;
  return row;
}

function refreshControls() {
  for (let i = controls.length - 1; i >= 0; i--) if (controls[i].local && !controls[i].row.isConnected) controls.splice(i, 1);
  controls.forEach((c) => c.refresh());
  renderHistory();
  if (curveUI) curveUI.draw();
}

function panelDefaultOpen(id) {
  const open = localStorage.getItem('panel-' + id);
  return open === null ? id === 'basic' || id === 'crop' : open === '1';
}
/** tag an element with the mobile categories it belongs to */
const M = (el, cats) => { el.dataset.m = cats; return el; };
function panel(id, title, body, actions) {
  const d = h('details', { class: 'panel', 'data-pid': id, open: S.mobile || panelDefaultOpen(id) },
    h('summary', {}, title, actions ? h('span', { class: 'sum-actions', onclick: (e) => e.stopPropagation() }, actions) : null),
    h('div', { class: 'panel-body' }, body));
  d.addEventListener('toggle', () => { if (!S.mobile) localStorage.setItem('panel-' + id, d.open ? '1' : '0'); });
  return d;
}

function tabs(names, onSelect, initial = 0) {
  const wrap = h('div', { class: 'tabs' });
  const btns = names.map((n, i) => {
    const b = h('button', { class: i === initial ? 'active' : '' }, n);
    b.addEventListener('click', () => { btns.forEach((x) => x.classList.remove('active')); b.classList.add('active'); onSelect(i); });
    wrap.append(b);
    return b;
  });
  return wrap;
}

function resetGroupNow(paths, label) {
  const d = defaultRecipe(S.mode);
  paths.forEach((p) => setPath(S.recipe, p, clone(getPath(d, p))));
  refreshControls(); layout(); draw(); commit(label);
}
function resetGroup(paths, label) {
  return h('button', {
    class: 'small', title: 'Bereich zurücksetzen', onclick: (e) => { e.preventDefault(); resetGroupNow(paths, label); },
  }, '↺');
}

/** checkbox bound to a recipe path */
function check(path, label, after, isLocal = false) {
  const box = h('input', { type: 'checkbox' });
  const row = h('label', { class: 'check-row' }, box, h('span', {}, label));
  const ctl = { path, row, local: isLocal, refresh: () => { if (S.recipe) { try { box.checked = !!getPath(S.recipe, path); } catch { /* gone */ } } } };
  row.__ctl = ctl;
  box.addEventListener('change', () => {
    setPath(S.recipe, path, box.checked);
    onChange(); commit(`${label}: ${box.checked ? 'an' : 'aus'}`);
    after?.();
  });
  controls.push(ctl);
  if (!isLocal) controlsByPath[path] = ctl;
  return row;
}

// ---------------------------------------------------------------- lens profile (lensfun, from the server)
async function loadLens() {
  const id = S.id, px = S.px;
  if (!id || !px) return;
  const lensId = S.recipe.lens.lensId || '';
  const key = `${id}:${lensId}`;
  if (S.lensKey === key && S.lens) { renderLensInfo(); return; }
  try {
    const res = await api(`/api/lens/${id}?${new URLSearchParams({ w: px.fullW || px.w, h: px.fullH || px.h, lensId })}`);
    if (S.id !== id) return;
    S.lens = res; S.lensKey = key;
    R.setLens(res.profile);
    renderLensInfo();
    draw();
  } catch (e) { S.lens = { error: e.message }; renderLensInfo(); }
}
function renderLensInfo() {
  const el = $('#lens-info');
  if (!el) return;
  el.innerHTML = '';
  const L = S.lens;
  if (!L) { el.textContent = 'Objektivdaten werden geladen…'; return; }
  if (L.error || L.available === false) { el.textContent = L.error || 'Die Objektivdatenbank (lensfun) ist auf dem Server nicht verfügbar.'; return; }
  const p = L.profile;
  const pick = h('a', { href: '#' }, p ? 'anderes Objektiv…' : 'Objektiv wählen…');
  pick.addEventListener('click', (e) => { e.preventDefault(); lensPicker(); });
  if (p) {
    const what = [p.distortion && 'Verzeichnung', p.tca && 'Farbsäume', p.vignetting && 'Vignettierung'].filter(Boolean).join(', ');
    el.append(h('div', {}, h('b', {}, p.lens), S.recipe.lens.lensId ? ' (gewählt)' : ' (erkannt)'), h('div', {}, `${Math.round(p.focal)} mm · f/${p.aperture} · Profil für ${what}`), pick);
  } else {
    el.append(h('div', {}, L.exifLens ? `Kein Profil für „${L.exifLens}“ gefunden.` : 'Kein Objektiv in den Aufnahmedaten.'), pick);
  }
}
function lensPicker() {
  const input = h('input', { type: 'search', placeholder: 'Objektiv suchen, z. B. „24-105 f/4“' });
  const list = h('ul', { class: 'list pick-list' });
  const run = debounce(async () => {
    const res = await api(`/api/lens-search?q=${encodeURIComponent(input.value)}`).catch(() => []);
    list.innerHTML = '';
    for (const l of res) {
      const li = h('li', {}, l.name);
      li.addEventListener('click', () => {
        modal(null);
        S.recipe.lens.lensId = l.id; S.recipe.lens.profile = true;
        refreshControls(); commit('Objektiv gewählt'); loadLens();
      });
      list.append(li);
    }
    if (!res.length && input.value.trim().length >= 2) list.append(h('li', { class: 'muted' }, 'Nichts gefunden'));
  }, 250);
  input.addEventListener('input', run);
  const auto = h('button', { class: 'small', onclick: () => { modal(null); S.recipe.lens.lensId = null; refreshControls(); commit('Objektiv: automatisch'); loadLens(); } }, 'Automatisch erkennen');
  modal([h('div', { class: 'lens-pick' }, h('h3', {}, 'Objektivprofil wählen'), input, list,
    h('div', { class: 'btnrow' }, auto, h('span', { style: 'flex:1' }), h('button', { onclick: () => modal(null) }, 'Abbrechen')))]);
  setTimeout(() => input.focus(), 50);
}
async function runUpright(mode) {
  if (!S.id) return;
  const names = { auto: 'Auto', level: 'Ebene', vertical: 'Vertikal', full: 'Voll' };
  toast('Linien werden gesucht…', { ms: 1500 });
  try {
    const res = await api(`/api/upright/${S.id}`, { method: 'POST', json: { recipe: S.recipe, mode } });
    const g = S.recipe.geometry;
    g.persp = { ...g.persp, v: res.v, h: res.h };
    g.angle = res.angle;
    g.constrain = true;
    angleWatcher.last = null;
    refreshControls(); onChange(); commit('Upright');
    toast(`Upright „${names[mode]}“: ${res.lines} Linien ausgewertet`, { ms: 2000 });
  } catch (e) { toast('Upright: ' + e.message, { error: true }); }
}

function buildPanels() {
  // ------------------------------------------------ basic
  const wbRow = h('div', { class: 'sub', 'data-m': 'color' }, 'Weißabgleich', h('span', { class: 'row gap' },
    h('button', { class: 'small', id: 'btn-wb', title: 'Pipette: neutrale Stelle anklicken (W)', onclick: () => setTool(S.tool === 'wb' ? null : 'wb') }, '⌖ Pipette'),
    h('button', { class: 'small', title: 'Automatischer Weißabgleich', onclick: autoWB }, 'Auto'),
    h('button', { class: 'small', title: 'Wie Aufnahme', onclick: () => { S.recipe.temp = 0; S.recipe.tint = 0; refreshControls(); draw(); commit('Weißabgleich: wie Aufnahme'); } }, 'Wie Aufn.')));
  const basic = [
    wbRow,
    M(slider('temp', 'Temperatur', -100, 100, 1, { track: 'linear-gradient(90deg,#3d6fe0,#bbb,#e6b63a)', hardMin: -200, hardMax: 200 }), 'color'),
    M(slider('tint', 'Tönung', -100, 100, 1, { track: 'linear-gradient(90deg,#3fbf50,#bbb,#d64fb0)', hardMin: -200, hardMax: 200 }), 'color'),
    h('div', { class: 'sub', 'data-m': 'light' }, 'Tonwert', h('span', { class: 'sub-acts' },
      // clipping in the photo: also on the phone, where there is no histogram
      h('button', { class: 'small clip-btn' + (S.clip ? ' on' : ''), onclick: () => toggleClip(3), title: 'Ausgefressene Lichter rot, abgesoffene Tiefen blau im Foto zeigen (J)' }, '◭ Clipping'),
      h('button', { class: 'small auto-btn', onclick: () => { if (autoTone() === 'undone') toast('Automatik zurückgenommen.', { ms: 1500 }); }, title: 'Automatische Tonwerte' }, 'Auto'))),
    ...['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks'].map((k, i) => M(slider(k, ['Belichtung', 'Kontrast', 'Lichter', 'Tiefen', 'Weiß', 'Schwarz'][i], k === 'exposure' ? -5 : -100, k === 'exposure' ? 5 : 100, k === 'exposure' ? 0.01 : 1), 'light')),
    h('div', { class: 'sub', 'data-m': 'effects' }, 'Präsenz'),
    M(slider('texture', 'Struktur', -100, 100), 'effects'),
    M(slider('clarity', 'Klarheit', -100, 100), 'effects'),
    M(slider('dehaze', 'Dunst entf.', -100, 100), 'effects'),
    h('div', { class: 'sub m-only', 'data-m': 'color' }, 'Präsenz'),
    M(slider('vibrance', 'Dynamik', -100, 100), 'color'),
    M(slider('saturation', 'Sättigung', -100, 100), 'color'),
  ];
  panelsEl.append(M(panel('basic', 'Grundeinstellungen', basic,
    resetGroup(['temp', 'tint', 'exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'texture', 'clarity', 'dehaze', 'vibrance', 'saturation'], 'Grundeinstellungen zurückgesetzt')), 'light color effects'));

  // ------------------------------------------------ tone curve
  const curveCanvas = h('canvas', { id: 'curve', width: 600, height: 600 });
  const curveBody = [
    tabs(['RGB', 'Rot', 'Grün', 'Blau'], (i) => { curveUI.channel = ['master', 'r', 'g', 'b'][i]; curveUI.draw(); }),
    h('div', { class: 'curve-wrap' }, curveCanvas),
    h('div', { class: 'hint d-only' }, 'Klicken: Punkt hinzufügen · Ziehen: verschieben · Doppelklick oder herausziehen: entfernen'),
    h('div', { class: 'hint m-only' }, 'Tippen: Punkt hinzufügen · Ziehen: verschieben · aus dem Feld ziehen: entfernen'),
  ];
  panelsEl.append(M(panel('curve', 'Gradationskurve', [...curveBody, h('div', { class: 'btnrow m-only' }, h('button', { class: 'small', onclick: () => { S.recipe.curve = defaultRecipe(S.mode).curve; refreshControls(); draw(); commit('Kurve zurückgesetzt'); } }, 'Kurve zurücksetzen'))], resetGroup(['curve'], 'Kurve zurückgesetzt')), 'curve'));
  curveUI = makeCurveEditor(curveCanvas);

  // ------------------------------------------------ HSL
  const hslGroups = ['hue', 'sat', 'lum'].map((k) => h('div', { class: k === 'hue' ? '' : 'hidden' },
    HSL_NAMES.map((n, i) => slider(`hsl.${k}.${i}`, n, -100, 100, 1, {
      track: k === 'hue'
        ? `linear-gradient(90deg, ${HSL_COLORS[(i + 7) % 8]}, ${HSL_COLORS[i]}, ${HSL_COLORS[(i + 1) % 8]})`
        : k === 'sat' ? `linear-gradient(90deg, #777, ${HSL_COLORS[i]})` : `linear-gradient(90deg, #111, ${HSL_COLORS[i]}, #eee)`,
    }))));
  panelsEl.append(M(panel('hsl', 'HSL / Farbe', [
    tabs(['Farbton', 'Sättigung', 'Luminanz'], (i) => hslGroups.forEach((g, j) => g.classList.toggle('hidden', i !== j))),
    ...hslGroups,
  ], resetGroup(['hsl'], 'HSL zurückgesetzt')), 'mix'));

  // ------------------------------------------------ colour grading
  const zones = [['shadows', 'Schatten'], ['midtones', 'Mitteltöne'], ['highlights', 'Lichter'], ['global', 'Global']];
  const rainbow = 'linear-gradient(90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00)';
  const zoneGroups = zones.map(([z], zi) => h('div', { class: zi === 0 ? '' : 'hidden' },
    slider(`grading.${z}.h`, 'Farbton', 0, 360, 1, { track: rainbow, signed: false, onRefresh: () => controlsByPath[`grading.${z}.s`]?.refresh() }),
    slider(`grading.${z}.s`, 'Sättigung', 0, 100, 1, {
      signed: false,
      onRefresh: (v, range) => range.style.setProperty('--track', `linear-gradient(90deg,#777,hsl(${getPath(S.recipe, `grading.${z}.h`)},80%,55%))`),
    }),
    slider(`grading.${z}.l`, 'Luminanz', -100, 100),
  ));
  panelsEl.append(M(panel('grading', 'Color Grading', [
    tabs(zones.map((z) => z[1]), (i) => zoneGroups.forEach((g, j) => g.classList.toggle('hidden', i !== j))),
    ...zoneGroups,
    h('div', { class: 'sub' }, 'Bereiche'),
    slider('grading.blending', 'Überblendung', 0, 100, 1, { signed: false }),
    slider('grading.balance', 'Abgleich', -100, 100),
  ], resetGroup(['grading'], 'Color Grading zurückgesetzt')), 'grading'));

  // ------------------------------------------------ detail
  panelsEl.append(M(panel('detail', 'Details', [
    h('div', { class: 'hint' }, 'Schärfen und Rauschreduzierung werden auf dem Server in voller Auflösung berechnet: sichtbar in der 1:1-Ansicht und im Export.'),
    h('div', { class: 'sub' }, 'Schärfen', h('button', { class: 'small', onclick: () => setZoom(1 / (window.devicePixelRatio || 1)) }, '1:1 ansehen')),
    slider('sharpen.amount', 'Betrag', 0, 150, 1, { signed: false }),
    slider('sharpen.radius', 'Radius', 0.5, 3, 0.1, { signed: false }),
    slider('sharpen.masking', 'Maskieren', 0, 100, 1, { signed: false }),
    h('div', { class: 'sub' }, 'Rauschreduzierung', h('button', { class: 'small', title: 'KI-Rauschentfernung: neues DNG in Immich (wie „Entrauschen“ in Lightroom)',
      onclick: () => S.id && denoiseDialog([S.id], { current: true }) }, 'KI-Entrauschen…')),
    slider('nr.luma', 'Luminanz', 0, 100, 1, { signed: false }),
    slider('nr.color', 'Farbe', 0, 100, 1, { signed: false }),
  ], resetGroup(['sharpen', 'nr'], 'Details zurückgesetzt')), 'detail'));

  // ------------------------------------------------ effects
  panelsEl.append(M(panel('effects', 'Effekte', [
    h('div', { class: 'sub' }, 'Vignettierung'),
    slider('vignette.amount', 'Betrag', -100, 100),
    slider('vignette.midpoint', 'Mittelpunkt', 0, 100, 1, { signed: false }),
    slider('vignette.feather', 'Weiche Kante', 0, 100, 1, { signed: false }),
    h('div', { class: 'sub' }, 'Körnung'),
    slider('grain.amount', 'Stärke', 0, 100, 1, { signed: false }),
    slider('grain.size', 'Größe', 0, 100, 1, { signed: false }),
  ], resetGroup(['vignette', 'grain'], 'Effekte zurückgesetzt')), 'effects'));

  // ------------------------------------------------ lens blur (bokeh)
  panelsEl.append(M(panel('lensblur', 'Objektivunschärfe', [
    h('div', { class: 'btnrow' },
      h('button', { class: 'small', id: 'btn-focus', title: 'Fokuspunkt ins Bild klicken', onclick: () => { if (!(S.recipe.lensBlur.amount > 0)) { S.recipe.lensBlur.amount = 50; refreshControls(); commit('Objektivunschärfe'); } loadDepth(true); setTool(S.tool === 'focus' ? null : 'focus'); } }, '⌖ Fokus'),
      h('button', { class: 'small', id: 'btn-depth', title: 'Tiefenkarte anzeigen (hell = nah, grün = scharf)', onclick: () => { S.depthReveal = null; S.showDepth = !S.showDepth; if (S.showDepth) loadDepth(true); updateToolButtons(); draw(); } }, 'Tiefe')),
    h('div', { id: 'lb-info', class: 'hint' }),
    slider('lensBlur.amount', 'Unschärfe', 0, 100, 1, { signed: false }),
    slider('lensBlur.focus', 'Fokusebene', 0, 100, 0.1, { signed: false }),
    slider('lensBlur.range', 'Fokusbereich', 0, 100, 1, { signed: false }),
    slider('lensBlur.boost', 'Bokeh-Lichter', 0, 100, 1, { signed: false }),
  ], resetGroup(['lensBlur'], 'Objektivunschärfe zurückgesetzt')), 'effects'));
  renderLbInfo();

  // ------------------------------------------------ masks + spot removal
  panelsEl.append(M(panel('masks', 'Masken', [local.masksBox]), 'masks'));
  panelsEl.append(M(panel('spots', 'Reparieren', [local.spotsBox]), 'heal'));

  // ------------------------------------------------ lens corrections
  panelsEl.append(M(panel('lens', 'Objektivkorrekturen', [
    check('lens.profile', 'Profilkorrektur aktivieren', () => loadLens()),
    h('div', { id: 'lens-info', class: 'hint' }),
    slider('lens.distortion', 'Verzeichnung', 0, 200, 1, { signed: false }),
    slider('lens.vignette', 'Vignettierung', 0, 200, 1, { signed: false }),
    check('lens.ca', 'Chromatische Aberration entfernen'),
    h('div', { class: 'sub' }, 'Manuell'),
    slider('lens.manual', 'Verzeichnung', -100, 100),
    slider('lens.manualVig', 'Vignettierung', -100, 100),
    slider('lens.fringeR', 'Rot/Cyan-Saum', -100, 100),
    slider('lens.fringeB', 'Blau/Gelb-Saum', -100, 100),
  ], resetGroup(['lens'], 'Objektivkorrektur zurückgesetzt')), 'optics'));

  // ------------------------------------------------ transform (perspective)
  const up = (mode, label) => h('button', { class: 'small', title: label, onclick: () => runUpright(mode) }, label);
  panelsEl.append(M(panel('transform', 'Transformieren', [
    h('div', { class: 'btnrow wrap' }, up('auto', 'Auto'), up('level', 'Ebene'), up('vertical', 'Vertikal'), up('full', 'Voll'),
      h('button', { class: 'small', title: 'Transformation zurücksetzen', onclick: () => resetGroupNow(['geometry.persp'], 'Transformieren zurückgesetzt') }, 'Aus')),
    slider('geometry.persp.v', 'Vertikal', -100, 100),
    slider('geometry.persp.h', 'Horizontal', -100, 100),
    slider('geometry.angle', 'Drehen', -45, 45, 0.1),
    slider('geometry.persp.aspect', 'Seitenverhältnis', -100, 100),
    slider('geometry.persp.scale', 'Skalieren', 50, 150, 1, { signed: false }),
    slider('geometry.persp.x', 'X-Versatz', -100, 100, 0.1),
    slider('geometry.persp.y', 'Y-Versatz', -100, 100, 0.1),
    check('geometry.constrain', 'Zuschnitt beschränken', () => { angleWatcher.last = null; angleWatcher(); }),
    h('div', { class: 'hint' }, '„Auto“ sucht gerade Linien (Gebäude, Horizont) und richtet sie aus.'),
  ], resetGroup(['geometry.persp'], 'Transformieren zurückgesetzt')), 'optics'));

  // ------------------------------------------------ crop
  const aspectSel = h('select', { id: 'aspect' },
    ...[['free', 'Frei'], ['orig', 'Original'], ['1', '1 : 1'], ['1.25', '4 : 5 / 5 : 4'], ['1.3333', '3 : 4 / 4 : 3'], ['1.5', '2 : 3 / 3 : 2'], ['1.7778', '9 : 16 / 16 : 9']]
      .map(([v, l]) => h('option', { value: v }, l)));
  aspectSel.addEventListener('change', () => { applyAspect(); });
  panelsEl.append(M(panel('crop', 'Zuschneiden & Ausrichten', [
    h('div', { class: 'btnrow m-only' },
      h('button', { onclick: cancelCrop }, 'Abbrechen'),
      h('span', { style: 'flex:1' }),
      h('button', { onclick: () => { resetGroupNow(['geometry'], 'Zuschnitt zurückgesetzt'); } }, 'Zurücksetzen'),
      h('button', { class: 'primary', onclick: () => setCat(S.prevCat || 'light') }, 'Fertig')),
    h('div', { class: 'btnrow' },
      h('button', { id: 'btn-crop2', class: 'd-only', onclick: () => setTool(S.tool === 'crop' ? null : 'crop') }, 'Werkzeug'),
      h('button', { title: '90° links', onclick: () => rotate90(-1) }, '⟲'),
      h('button', { title: '90° rechts', onclick: () => rotate90(1) }, '⟳'),
      h('button', { title: 'Horizontal spiegeln', onclick: flipH }, '⇋'),
      h('button', { title: 'Hoch-/Querformat tauschen', onclick: swapAspect }, '⤢')),
    h('div', { class: 'row gap' }, h('span', { class: 'muted' }, 'Seitenverhältnis'), aspectSel),
    slider('geometry.angle', 'Winkel', -45, 45, 0.1, { onRefresh: () => {} }),
    h('div', { class: 'hint d-only' }, 'Im Werkzeug: Rahmen ziehen, Ecken/Kanten anpassen. Enter übernimmt, Esc bricht ab.'),
    h('div', { class: 'hint m-only' }, 'Rahmen verschieben oder an Ecken und Kanten ziehen. Für den Winkel waagerecht über den Regler wischen.'),
  ], resetGroup(['geometry'], 'Zuschnitt zurückgesetzt')), 'crop'));
}


// ====================================================================== curve editor
let curveUI = null;
function makeCurveEditor(cv) {
  const ui = { channel: 'master' };
  const g = cv.getContext('2d');
  const pts = () => S.recipe.curve[ui.channel];
  const toPx = ([x, y]) => [x * cv.width, (1 - y) * cv.height];
  const fromEv = (e) => {
    const r = cv.getBoundingClientRect();
    return [clamp((e.clientX - r.left) / r.width, 0, 1), clamp(1 - (e.clientY - r.top) / r.height, 0, 1)];
  };
  ui.draw = () => {
    if (!S.recipe) return;
    const W = cv.width, H = cv.height;
    g.clearRect(0, 0, W, H);
    // histogram behind
    if (S.histLum) {
      const { r, g: gg, b, max } = S.histLum;
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.beginPath(); g.moveTo(0, H);
      const N = r.length;
      for (let i = 0; i < N; i++) g.lineTo((i / (N - 1)) * W, H - Math.min(1, (r[i] + gg[i] + b[i]) / 3 / max) * H * 0.9);
      g.lineTo(W, H); g.fill();
    }
    g.strokeStyle = '#2c2c2c'; g.lineWidth = 2;
    for (let i = 1; i < 4; i++) {
      g.beginPath(); g.moveTo((i * W) / 4, 0); g.lineTo((i * W) / 4, H); g.stroke();
      g.beginPath(); g.moveTo(0, (i * H) / 4); g.lineTo(W, (i * H) / 4); g.stroke();
    }
    g.strokeStyle = '#444'; g.beginPath(); g.moveTo(0, H); g.lineTo(W, 0); g.stroke();
    const col = { master: '#ddd', r: '#e05050', g: '#50c060', b: '#5080f0' }[ui.channel];
    // other channels faintly
    for (const ch of ['master', 'r', 'g', 'b']) {
      if (ch === ui.channel || isDefaultCurve(S.recipe.curve[ch])) continue;
      const lut = curveLut(S.recipe.curve[ch], 256);
      g.strokeStyle = { master: '#888', r: '#803030', g: '#307040', b: '#304880' }[ch]; g.lineWidth = 2;
      g.beginPath(); lut.forEach((y, i) => { const X = (i / 255) * W, Y = (1 - y) * H; i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
    }
    const lut = curveLut(pts(), 256);
    g.strokeStyle = col; g.lineWidth = 3;
    g.beginPath(); lut.forEach((y, i) => { const X = (i / 255) * W, Y = (1 - y) * H; i ? g.lineTo(X, Y) : g.moveTo(X, Y); }); g.stroke();
    for (const p of pts()) {
      const [X, Y] = toPx(p);
      g.fillStyle = '#111'; g.strokeStyle = col; g.lineWidth = 3;
      g.beginPath(); g.arc(X, Y, 9, 0, Math.PI * 2); g.fill(); g.stroke();
    }
  };
  let dragI = -1, removed = false;
  const hit = (p) => {
    const r = cv.getBoundingClientRect();
    const tol = 12 / r.width;
    return pts().findIndex(([x, y]) => Math.hypot(x - p[0], y - p[1]) < tol * 1.5);
  };
  cv.addEventListener('pointerdown', (e) => {
    const p = fromEv(e);
    let i = hit(p);
    if (i < 0) {
      const arr = pts();
      arr.push(p); arr.sort((a, b) => a[0] - b[0]);
      i = arr.indexOf(p);
    }
    dragI = i; removed = false;
    cv.setPointerCapture(e.pointerId);
    ui.draw(); draw();
  });
  cv.addEventListener('pointermove', (e) => {
    if (dragI < 0) return;
    const arr = pts();
    const r = cv.getBoundingClientRect();
    const outside = e.clientX < r.left - 20 || e.clientX > r.right + 20 || e.clientY < r.top - 20 || e.clientY > r.bottom + 20;
    const p = fromEv(e);
    const isEnd = dragI === 0 || dragI === arr.length - 1;
    if (outside && !isEnd && arr.length > 2) { arr.splice(dragI, 1); dragI = -1; removed = true; ui.draw(); draw(); return; }
    const lo = dragI > 0 ? arr[dragI - 1][0] + 0.01 : 0;
    const hi = dragI < arr.length - 1 ? arr[dragI + 1][0] - 0.01 : 1;
    arr[dragI] = [clamp(p[0], lo, hi), p[1]];
    ui.draw(); draw();
  });
  const end = () => { if (dragI >= 0 || removed) commit('Gradationskurve'); dragI = -1; removed = false; };
  cv.addEventListener('pointerup', end);
  cv.addEventListener('pointercancel', end);
  cv.addEventListener('dblclick', (e) => {
    const i = hit(fromEv(e));
    const arr = pts();
    if (i > 0 && i < arr.length - 1) { arr.splice(i, 1); ui.draw(); draw(); commit('Gradationskurve'); }
  });
  return ui;
}

// ====================================================================== tools
function setTool(t) {
  if (S.tool === 'crop' && t !== 'crop') commit('Zuschnitt');
  if (t === 'crop') S.cropBackup = clone(S.recipe.geometry);
  S.tool = t;
  stage.classList.toggle('pick', t === 'wb' || t === 'focus');
  $('#overlay').classList.toggle('hidden', t !== 'crop');
  updateToolButtons();
  layout(); draw();
  local?.drawOverlay();
  local?.renderSpots();
}
function updateToolButtons() {
  $('#btn-crop').classList.toggle('active', S.tool === 'crop');
  $('#btn-crop2')?.classList.toggle('active', S.tool === 'crop');
  $('#btn-wb')?.classList.toggle('active', S.tool === 'wb');
  $('#btn-focus')?.classList.toggle('active', S.tool === 'focus');
  $('#btn-depth')?.classList.toggle('active', !!S.showDepth);
  $('#btn-masks')?.classList.toggle('active', S.tool === 'mask');
  $('#btn-heal')?.classList.toggle('active', S.tool === 'heal');
  $('#btn-before').classList.toggle('active', S.before);
  $('#before-badge').classList.toggle('hidden', !S.before);
}
$('#btn-crop').addEventListener('click', () => setTool(S.tool === 'crop' ? null : 'crop'));
$('#btn-masks').addEventListener('click', () => { setTool(S.tool === 'mask' ? null : 'mask'); openPanel('masks'); });
$('#btn-heal').addEventListener('click', () => { setTool(S.tool === 'heal' ? null : 'heal'); openPanel('spots'); });
function openPanel(pid) { const d = document.querySelector(`#panels details[data-pid="${pid}"]`); if (d && !S.mobile) { d.open = true; d.scrollIntoView({ block: 'nearest' }); } }
$('#btn-before').addEventListener('click', () => { S.before = !S.before; updateToolButtons(); draw(); });

// ---------------------------------------------------------------- white balance
function sampleSource(u, v, rad = 3) {
  const px = S.px;
  const cx = Math.round(u * px.w - 0.5), cy = Math.round(v * px.h - 0.5);
  const acc = [0, 0, 0]; let n = 0;
  for (let y = cy - rad; y <= cy + rad; y++) for (let x = cx - rad; x <= cx + rad; x++) {
    if (x < 0 || y < 0 || x >= px.w || y >= px.h) continue;
    const i = (y * px.w + x) * 3;
    acc[0] += H2F[px.rgb[i]]; acc[1] += H2F[px.rgb[i + 1]]; acc[2] += H2F[px.rgb[i + 2]]; n++;
  }
  return n ? acc.map((a) => a / n) : null;
}
// ---------------------------------------------------------------- lens blur (depth map from the server)
/** force: try again after an error (an automatic call never repeats a failed one) */
async function loadDepth(force = false) {
  const id = S.id;
  if (!id || S.depthId === id || S.depthLoading === id) return;
  if (S.depthErr && !force) return;
  S.depthErr = null;
  S.depthLoading = id;
  S.depthT0 = performance.now();
  renderLbInfo();
  depthScan();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 300000);
  try {
    let r;
    try { r = await authFetch(`/api/depth/${id}`, { signal: ac.signal }); } catch (e) {
      throw new Error(ac.signal.aborted ? 'Zeitüberschreitung' : e instanceof TypeError ? 'Server nicht erreichbar' : e.message);
    }
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).detail || r.statusText || `Fehler ${r.status}`);
    const bmp = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(bmp, 0, 0);
    const rgba = g.getImageData(0, 0, c.width, c.height).data;
    const data = new Uint8Array(c.width * c.height);
    for (let i = 0; i < data.length; i++) data[i] = rgba[i * 4];
    if (S.id !== id) return;
    S.depth = { w: c.width, h: c.height, data };
    S.depthId = id;
    R.setDepth(S.depth);
    const lb = S.recipe.lensBlur;
    if (lb.amount > 0 && lb.fx == null && lb.focus === 50) { // first use: focus on the middle of the picture
      Object.assign(lb, { fx: 0.5, fy: 0.5, focus: depthAt(0.5, 0.5, 0.06) });
      refreshControls(); saveDraftSoon();
    }
    // show what was found for a moment: bright = near, green = in focus
    if (!S.showDepth) {
      S.depthReveal = id; S.showDepth = true; updateToolButtons();
      setTimeout(() => { if (S.depthReveal === id) { S.depthReveal = null; if (S.id === id) { S.showDepth = false; updateToolButtons(); draw(); } } }, 1400);
    }
    draw();
  } catch (e) {
    if (S.id === id) { S.depthErr = e.message || 'Fehler'; toast(`Tiefenkarte: ${S.depthErr}`); }
  } finally {
    clearTimeout(timer);
    if (S.depthLoading === id) S.depthLoading = null;
    renderLbInfo();
  }
}
/** overlay over the photo while the depth is estimated: a scan sweeping over the picture */
function depthScan() {
  const el = $('#depth-scan');
  const on = S.depthLoading && S.depthLoading === S.id && S.view === 'develop';
  el.classList.toggle('hidden', !on);
  if (!on) return;
  const sr = stage.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
  const l = Math.max(0, cr.left - sr.left), t = Math.max(0, cr.top - sr.top);
  const r = Math.min(sr.width, cr.right - sr.left), b = Math.min(sr.height, cr.bottom - sr.top);
  Object.assign(el.style, { left: `${l}px`, top: `${t}px`, width: `${Math.max(0, r - l)}px`, height: `${Math.max(0, b - t)}px` });
  const sec = Math.floor((performance.now() - S.depthT0) / 1000);
  $('#depth-scan-t').textContent = sec >= 2 ? ` ${sec} s` : '';
  requestAnimationFrame(depthScan);
}
/** median depth (0..100) around source position u,v (radius r, fraction of the long edge) */
function depthAt(u, v, r = 0.015) {
  const d = S.depth;
  if (!d) return 50;
  const L = Math.max(d.w, d.h), n = Math.max(1, Math.round(r * L));
  const cx = Math.round(u * d.w - 0.5), cy = Math.round(v * d.h - 0.5);
  const vals = [];
  for (let y = cy - n; y <= cy + n; y++) {
    for (let x = cx - n; x <= cx + n; x++) {
      if (x >= 0 && y >= 0 && x < d.w && y < d.h && (x - cx) ** 2 + (y - cy) ** 2 <= n * n) vals.push(d.data[y * d.w + x]);
    }
  }
  if (!vals.length) return 50;
  vals.sort((a, b) => a - b);
  return Math.round((vals[vals.length >> 1] / 255) * 1000) / 10;
}
function pickFocus(e) {
  const [U, V] = eventToOut(e);
  const [u, v] = outToSrc([U, V], displayGeo(), S.px.w, S.px.h);
  if (u < 0 || v < 0 || u > 1 || v > 1 || !S.depth) return;
  const lb = S.recipe.lensBlur;
  Object.assign(lb, { fx: Math.round(u * 1e4) / 1e4, fy: Math.round(v * 1e4) / 1e4, focus: depthAt(u, v) });
  if (!(lb.amount > 0)) lb.amount = 50;
  refreshControls(); draw(); commit('Fokuspunkt');
  setTool(null);
}
function renderLbInfo() {
  const el = $('#lb-info');
  if (!el) return;
  el.replaceChildren();
  if (S.depthErr) {
    el.append(`Tiefenkarte fehlgeschlagen: ${S.depthErr} `,
      h('button', { class: 'small', id: 'btn-depth-retry', onclick: () => loadDepth(true) }, '↻ Erneut versuchen'));
    return;
  }
  el.textContent = S.depthLoading ? 'Tiefenkarte wird berechnet …'
    : S.depth ? (R.lbOk ? 'Fokuspunkt mit ⌖ ins Bild klicken. „Tiefe“ zeigt die Tiefenkarte, grün = scharf.' : 'Die Vorschau dieses Browsers kann die Unschärfe nicht zeigen – die 1:1-Ansicht und der Export enthalten sie.')
    : 'Die Tiefe wird beim ersten Einschalten per KI aus dem Foto geschätzt.';
}

function pickWB(e) {
  const [U, V] = eventToOut(e);
  const geo = displayGeo();
  const [u, v] = outToSrc([U, V], geo, S.px.w, S.px.h);
  if (u < 0 || v < 0 || u > 1 || v > 1) return;
  const c = sampleSource(u, v);
  if (!c || Math.max(...c) <= 0) return;
  Object.assign(S.recipe, wbFromNeutral(c));
  refreshControls(); draw(); commit('Weißabgleich (Pipette)');
  setTool(null);
}
function sampleStats() {
  const px = S.px, n = px.w * px.h, step = Math.max(1, Math.floor(n / 60000));
  const out = [];
  for (let i = 0; i < n; i += step) out.push([H2F[px.rgb[i * 3]], H2F[px.rgb[i * 3 + 1]], H2F[px.rgb[i * 3 + 2]]]);
  return out;
}
function autoWB() {
  const s = sampleStats();
  const Y = (c) => 0.2627 * c[0] + 0.678 * c[1] + 0.0593 * c[2];
  const ys = s.map(Y).sort((a, b) => a - b);
  const lo = ys[Math.floor(ys.length * 0.2)], hi = ys[Math.floor(ys.length * 0.98)];
  const acc = [0, 0, 0]; let n = 0;
  for (const c of s) { const y = Y(c); if (y >= lo && y <= hi) { acc[0] += c[0]; acc[1] += c[1]; acc[2] += c[2]; n++; } }
  if (!n) return;
  Object.assign(S.recipe, wbFromNeutral(acc.map((a) => a / n)));
  refreshControls(); draw(); commit('Weißabgleich (Auto)');
}
/**
 * Auto tone: tunes the sliders by measuring the real result. A small version
 * of the photo is rendered with the full pipeline (GPU) and its histogram is
 * analysed after each step, so every slider is set against what you will
 * actually see: brightness, clipped highlights, blocked shadows, white/black
 * point, contrast, haze and colourfulness.
 */
function measure(rec) {
  const { data } = R.readSmall(rec, S.mode, 192);
  const n = data.length / 4;
  const L = new Float32Array(n);
  let logSum = 0, chroma = 0, hi = 0, lo = 0;
  for (let k = 0, i = 0; k < n; k++, i += 4) {
    const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    L[k] = y;
    logSum += Math.log(y + 0.02);
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    chroma += mx - mn;
    if (y >= 0.985) hi++; // luminance: saturated colours are not "blown out"
    if (mx <= 0.006) lo++;
  }
  L.sort();
  const q = (p) => L[Math.min(n - 1, Math.max(0, Math.floor(p * n)))];
  return { q, key: Math.exp(logSum / n) - 0.02, chroma: chroma / n, clipHi: hi / n, clipLo: lo / n };
}
/** smallest |value| in [0, end] (end may be negative) for which ok() holds; bisection */
function findValue(rec, key, end, ok, steps = 7) {
  rec[key] = 0;
  if (ok(measure(rec))) return 0;
  rec[key] = end;
  if (!ok(measure(rec))) return end;
  let a = 0, b = end;
  for (let i = 0; i < steps; i++) {
    const m = (a + b) / 2;
    rec[key] = m;
    if (ok(measure(rec))) b = m; else a = m;
  }
  return b;
}
const AUTO_KEYS = ['exposure', 'contrast', 'highlights', 'shadows', 'whites', 'blacks', 'dehaze', 'vibrance'];
const autoSnap = (r) => JSON.stringify(AUTO_KEYS.map((k) => r[k]));
function autoTone() {
  if (!S.px) return;
  // second click (nothing changed since): take the automatic back, like Lightroom
  const a = S.autoUndo;
  if (a && a.id === S.id && a.target === S.target && autoSnap(S.recipe) === a.after) {
    AUTO_KEYS.forEach((k) => { S.recipe[k] = a.before[k]; });
    S.autoUndo = null;
    refreshControls(); draw(); commit('Auto zurückgenommen');
    updateAutoButtons();
    return 'undone';
  }
  const before = Object.fromEntries(AUTO_KEYS.map((k) => [k, S.recipe[k]]));
  const t0 = performance.now();
  const rec = clone(S.recipe);
  Object.assign(rec, { exposure: 0, contrast: 0, highlights: 0, shadows: 0, whites: 0, blacks: 0, dehaze: 0, vibrance: 0 });
  const round = (v, d = 0) => Math.round(v * 10 ** d) / 10 ** d;

  // 1. brightness: geometric mean of the result to a pleasant mid level.
  //    Dark scenes with a few bright parts (night, stage, sunset) are meant to
  //    be dark: they get a lower target and gentler shadow lifting.
  const base = measure(rec);
  const ratio = base.q(0.98) / (base.q(0.5) + 0.01);
  const night = base.key < 0.08 && ratio > 3;
  const lowKey = !night && ratio > 3.5;
  const target = night ? 0.15 : lowKey ? 0.32 : 0.42;
  const maxShadows = night ? 15 : lowKey ? 45 : 70;
  const expoFor = (tgt) => {
    let a = -2.5, b = night ? 1.5 : 3;
    for (let i = 0; i < 12; i++) { rec.exposure = (a + b) / 2; if (measure(rec).key < tgt) a = rec.exposure; else b = rec.exposure; }
    return round((a + b) / 2, 2);
  };
  rec.exposure = expoFor(target);

  // 2. highlights: recover until hardly anything is clipped
  rec.highlights = Math.round(findValue(rec, 'highlights', -90, (m) => m.clipHi < 0.003 && m.q(0.995) < 0.97));
  // 3. shadows: open up blocked shadows (max +70)
  rec.shadows = Math.round(findValue(rec, 'shadows', maxShadows, (m) => m.q(0.08) >= (night ? 0.03 : 0.085)));
  // brightness again after highlights/shadows
  const tmp = rec.exposure;
  rec.exposure = round(clamp(expoFor(target), tmp - 1, tmp + 1), 2);

  // 4. white point: bright end near white without new clipping
  let m = measure(rec);
  if (m.q(0.998) < 0.9) rec.whites = Math.round(findValue(rec, 'whites', 60, (x) => x.q(0.998) >= 0.93 || x.clipHi > 0.003));
  else if (m.clipHi > 0.004) rec.whites = Math.round(findValue(rec, 'whites', -60, (x) => x.clipHi <= 0.003));
  // 5. black point: true blacks, but don't crush
  m = measure(rec);
  if (!night && m.q(0.003) > 0.05) rec.blacks = Math.round(findValue(rec, 'blacks', -40, (x) => x.q(0.003) <= 0.035 || x.clipLo > 0.004));
  else if (m.clipLo > 0.01) rec.blacks = Math.round(findValue(rec, 'blacks', 50, (x) => x.clipLo <= 0.006));

  // 6. contrast from the spread of mid tones; 7. haze; 8. colourfulness
  m = measure(rec);
  const spread = m.q(0.75) - m.q(0.25);
  rec.contrast = spread < 0.24 ? Math.round(clamp((0.3 - spread) * 220, 0, 35)) : spread > 0.45 ? -Math.round(clamp((spread - 0.45) * 150, 0, 20)) : (S.mode === 'raw' ? 8 : 0);
  m = measure(rec);
  if (m.q(0.02) > 0.1 && m.chroma < 0.16) rec.dehaze = Math.round(clamp((m.q(0.02) - 0.08) * 160, 0, 25));
  m = measure(rec);
  rec.vibrance = night ? 8 : m.chroma < 0.07 ? 25 : m.chroma < 0.13 ? 18 : m.chroma < 0.2 ? 10 : 3;
  S.autoScene = night ? 'night' : lowKey ? 'lowkey' : 'normal';

  Object.assign(S.recipe, {
    exposure: rec.exposure, contrast: rec.contrast, highlights: rec.highlights, shadows: rec.shadows,
    whites: rec.whites, blacks: rec.blacks, dehaze: rec.dehaze, vibrance: rec.vibrance,
  });
  refreshControls(); draw(); commit('Auto-Tonwert');
  S.autoMs = Math.round(performance.now() - t0);
  S.autoUndo = { id: S.id, target: S.target, before, after: autoSnap(S.recipe) };
  updateAutoButtons();
  return 'applied';
}
/** "Auto" looks pressed while the automatic result is active (click again = undo) */
function updateAutoButtons() {
  const a = S.autoUndo;
  const on = !!(a && S.recipe && a.id === S.id && a.target === S.target && autoSnap(S.recipe) === a.after);
  document.querySelectorAll('.auto-btn, #m-bar [data-act=auto]').forEach((b) => {
    b.classList.toggle('on', on);
    b.title = on ? 'Automatik zurücknehmen' : 'Automatische Tonwerte';
  });
}

// ---------------------------------------------------------------- crop / rotate
function cancelCrop() {
  if (S.tool !== 'crop') return;
  S.recipe.geometry = S.cropBackup;
  S.tool = null;
  if (S.mobile && S.mcat === 'crop') setCat(S.prevCat || 'light'); else setTool(null);
  refreshControls(); layout(); draw();
}
function geoDims() { return orientedDims(S.recipe.geometry, S.px.w, S.px.h); }
function cropValid(crop, angle) {
  const [w1, h1] = geoDims();
  const M = geoMatrix({ ...S.recipe.geometry, angle }, w1, h1);
  const [x, y, w, hh] = crop;
  if (w <= 0 || hh <= 0 || x < -1e-6 || y < -1e-6 || x + w > 1 + 1e-6 || y + hh > 1 + 1e-6) return false;
  const pts = [[x, y], [x + w, y], [x, y + hh], [x + w, y + hh], [x + w / 2, y], [x + w / 2, y + hh], [x, y + hh / 2], [x + w, y + hh / 2]];
  for (const [px, py] of pts) {
    const [qx, qy] = applyH(M, px * w1, py * h1);
    if (!(qx >= -0.01 && qy >= -0.01 && qx <= w1 + 0.01 && qy <= h1 + 0.01)) return false;
  }
  return true;
}
function fitCrop(crop, angle) {
  // shrink around centre until valid
  if (cropValid(crop, angle)) return crop;
  const [x, y, w, hh] = crop, cx = x + w / 2, cy = y + hh / 2;
  let lo = 0, hi = 1;
  for (let i = 0; i < 30; i++) {
    const m = (lo + hi) / 2;
    const c2 = [cx - (w * m) / 2, cy - (hh * m) / 2, w * m, hh * m];
    if (cropValid(c2, angle)) lo = m; else hi = m;
  }
  let c2 = [cx - (w * lo) / 2, cy - (hh * lo) / 2, w * lo, hh * lo];
  // if the centre itself is outside the rotated image, pull to centre
  if (lo < 0.02) {
    const cc = [0.5 - w / 2, 0.5 - hh / 2, w, hh];
    return fitCrop(cc, angle);
  }
  return c2;
}
function aspectRatio() {
  const v = $('#aspect')?.value || 'free';
  if (v === 'free') return null;
  const [w1, h1] = geoDims();
  if (v === 'orig') return S.px.fullW / S.px.fullH * (S.recipe.geometry.rot % 2 ? (S.px.fullH / S.px.fullW) ** 2 : 1);
  const r = parseFloat(v);
  const g = S.recipe.geometry;
  const curLandscape = g.crop[2] * w1 >= g.crop[3] * h1;
  return curLandscape ? r : 1 / r;
}
function applyAspect() {
  const ar = aspectRatio(); // pixel aspect w/h
  if (!ar) return;
  const g = S.recipe.geometry;
  const [w1, h1] = geoDims();
  let [x, y, w, hh] = g.crop;
  const cx = x + w / 2, cy = y + hh / 2;
  // keep area roughly, fit to ratio
  let pw = w * w1, ph = hh * h1;
  if (pw / ph > ar) pw = ph * ar; else ph = pw / ar;
  w = pw / w1; hh = ph / h1;
  g.crop = fitCrop([clamp(cx - w / 2, 0, 1 - w), clamp(cy - hh / 2, 0, 1 - hh), w, hh], g.angle);
  refreshControls(); layout(); draw(); commit('Seitenverhältnis');
}
function swapAspect() {
  const g = S.recipe.geometry;
  const [w1, h1] = geoDims();
  const [x, y, w, hh] = g.crop;
  const cx = x + w / 2, cy = y + hh / 2;
  let nw = (hh * h1) / w1, nh = (w * w1) / h1;
  const s = Math.min(1, 1 / nw, 1 / nh);
  nw *= s; nh *= s;
  g.crop = fitCrop([clamp(cx - nw / 2, 0, 1 - nw), clamp(cy - nh / 2, 0, 1 - nh), nw, nh], g.angle);
  refreshControls(); layout(); draw(); commit('Ausrichtung getauscht');
}
function rotate90(dir) {
  const g = S.recipe.geometry;
  const [x, y, w, hh] = g.crop;
  if (dir > 0) { g.crop = [1 - y - hh, x, hh, w]; g.rot = (g.rot + 1) % 4; }
  else { g.crop = [y, 1 - x - w, hh, w]; g.rot = (g.rot + 3) % 4; }
  refreshControls(); layout(); draw(); commit(dir > 0 ? 'Drehen rechts' : 'Drehen links');
}
function flipH() {
  const g = S.recipe.geometry;
  g.flip = !g.flip;
  if (g.rot % 2) g.rot = (g.rot + 2) % 4;
  g.angle = -g.angle;
  g.crop = [1 - g.crop[0] - g.crop[2], g.crop[1], g.crop[2], g.crop[3]];
  refreshControls(); layout(); draw(); commit('Spiegeln');
}

// angle slider: keep crop inside (hook into the generic slider)
const angleWatcher = () => {
  if (!S.recipe || !S.px) return;
  const g = S.recipe.geometry;
  const key = `${S.id}:${g.angle}:${JSON.stringify(g.persp)}:${g.constrain}:${g.rot}`;
  if (angleWatcher.last === key) return;
  const perspChanged = angleWatcher.lastPersp !== undefined && angleWatcher.lastPersp !== JSON.stringify(g.persp);
  angleWatcher.last = key; angleWatcher.lastPersp = JSON.stringify(g.persp);
  if (perspChanged && !g.constrain) return; // Transform only crops when "Zuschnitt beschränken" is on
  if (!cropValid(g.crop, g.angle)) {
    const base = angleWatcher.baseCrop && angleWatcher.baseFor === S.id ? angleWatcher.baseCrop : g.crop;
    g.crop = fitCrop(base.slice(), g.angle);
  }
};

function drawCropOverlay() {
  const svg = $('#overlay');
  if (S.tool !== 'crop' || !S.px) { svg.innerHTML = ''; return; }
  const sr = stage.getBoundingClientRect(), cr = canvas.getBoundingClientRect();
  const ox = cr.left - sr.left, oy = cr.top - sr.top, W = cr.width, Hh = cr.height;
  const [x, y, w, hh] = S.recipe.geometry.crop;
  const X = ox + x * W, Y = oy + y * Hh, CW = w * W, CH = hh * Hh;
  const NS = 'http://www.w3.org/2000/svg';
  const el = (t, a) => { const e = document.createElementNS(NS, t); for (const k in a) e.setAttribute(k, a[k]); return e; };
  svg.innerHTML = '';
  const path = `M0 0H${sr.width}V${sr.height}H0Z M${X} ${Y}V${Y + CH}H${X + CW}V${Y}Z`;
  svg.append(el('path', { d: path, class: 'shade', 'fill-rule': 'evenodd' }));
  for (let i = 1; i < 3; i++) {
    svg.append(el('line', { x1: X + (CW * i) / 3, y1: Y, x2: X + (CW * i) / 3, y2: Y + CH, class: 'grid-line' }));
    svg.append(el('line', { x1: X, y1: Y + (CH * i) / 3, x2: X + CW, y2: Y + (CH * i) / 3, class: 'grid-line' }));
  }
  svg.append(el('rect', { x: X, y: Y, width: CW, height: CH, class: 'move', 'data-h': 'move' }));
  svg.append(el('rect', { x: X, y: Y, width: CW, height: CH, class: 'frame', 'pointer-events': 'none' }));
  const hs = [['nw', X, Y], ['n', X + CW / 2, Y], ['ne', X + CW, Y], ['e', X + CW, Y + CH / 2], ['se', X + CW, Y + CH], ['s', X + CW / 2, Y + CH], ['sw', X, Y + CH], ['w', X, Y + CH / 2]];
  const big = S.mobile || coarse.matches;
  const hit = big ? 22 : 8, vis = big ? 7 : 6;
  for (const [n, hx, hy] of hs) {
    svg.append(el('rect', { x: hx - hit, y: hy - hit, width: 2 * hit, height: 2 * hit, class: 'hit', 'data-h': n, style: `cursor:${n}-resize` }));
    svg.append(el('rect', { x: hx - vis, y: hy - vis, width: 2 * vis, height: 2 * vis, class: 'handle' }));
  }
}

(() => {
  const svg = $('#overlay');
  let st = null;
  svg.addEventListener('pointerdown', (e) => {
    const hnd = e.target.getAttribute?.('data-h');
    if (!hnd) return;
    e.preventDefault();
    const cr = canvas.getBoundingClientRect();
    st = { hnd, x: e.clientX, y: e.clientY, crop: S.recipe.geometry.crop.slice(), W: cr.width, H: cr.height };
    svg.setPointerCapture(e.pointerId);
  });
  svg.addEventListener('pointermove', (e) => {
    if (!st) return;
    const g = S.recipe.geometry;
    const dx = (e.clientX - st.x) / st.W, dy = (e.clientY - st.y) / st.H;
    let [x, y, w, hh] = st.crop;
    let x2 = x + w, y2 = y + hh;
    const MIN = 0.03;
    if (st.hnd === 'move') {
      const nx = clamp(x + dx, 0, 1 - w), ny = clamp(y + dy, 0, 1 - hh);
      // slide as far as allowed
      let lo = 0, hi = 1;
      const cand = (t) => [x + (nx - x) * t, y + (ny - y) * t, w, hh];
      if (cropValid(cand(1), g.angle)) lo = 1;
      else for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (cropValid(cand(m), g.angle)) lo = m; else hi = m; }
      g.crop = cand(lo);
    } else {
      if (st.hnd.includes('w')) x = Math.min(x2 - MIN, x + dx);
      if (st.hnd.includes('e')) x2 = Math.max(x + MIN, x2 + dx);
      if (st.hnd.includes('n')) y = Math.min(y2 - MIN, y + dy);
      if (st.hnd.includes('s')) y2 = Math.max(y + MIN, y2 + dy);
      let nc = [x, y, x2 - x, y2 - y];
      const ar = aspectRatio();
      if (ar) {
        const [w1, h1] = geoDims();
        let pw = nc[2] * w1, ph = nc[3] * h1;
        const edgeOnlyV = st.hnd === 'n' || st.hnd === 's';
        const edgeOnlyH = st.hnd === 'e' || st.hnd === 'w';
        if (edgeOnlyV) pw = ph * ar; else if (edgeOnlyH) ph = pw / ar; else if (pw / ph > ar) ph = pw / ar; else pw = ph * ar;
        const nw = pw / w1, nh = ph / h1;
        // anchor at the opposite side
        const ax = st.hnd.includes('w') ? st.crop[0] + st.crop[2] - nw : edgeOnlyV ? st.crop[0] + st.crop[2] / 2 - nw / 2 : st.crop[0];
        const ay = st.hnd.includes('n') ? st.crop[1] + st.crop[3] - nh : edgeOnlyH ? st.crop[1] + st.crop[3] / 2 - nh / 2 : st.crop[1];
        nc = [ax, ay, nw, nh];
      }
      // interpolate from the start crop towards nc as far as valid
      const s0 = st.crop;
      const cand = (t) => s0.map((v, i) => v + (nc[i] - v) * t);
      if (cropValid(nc, g.angle)) g.crop = nc;
      else {
        let lo = 0, hi = 1;
        for (let i = 0; i < 20; i++) { const m = (lo + hi) / 2; if (cropValid(cand(m), g.angle)) lo = m; else hi = m; }
        g.crop = cand(lo);
      }
    }
    drawCropOverlay();
  });
  const end = () => { if (st) { st = null; rememberCrop(); } };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
})();

// ====================================================================== presets / copy-paste / reset
const BUILTIN_PRESETS = [
  { name: 'Kräftig', builtin: true, recipe: { contrast: 20, vibrance: 30, saturation: 5, clarity: 15, blacks: -10 } },
  { name: 'Schatten & Lichter', builtin: true, recipe: { highlights: -60, shadows: 55, whites: 10, blacks: -5, clarity: 10 } },
  { name: 'Schwarzweiß', builtin: true, recipe: { saturation: -100, vibrance: 0, contrast: 25, clarity: 15, hsl: { hue: Array(8).fill(0), sat: Array(8).fill(0), lum: [10, 15, 10, -10, -15, -30, -20, 0] } } },
  { name: 'Matt / Film', builtin: true, recipe: { contrast: -10, saturation: -15, curve: { master: [[0, 0.07], [0.25, 0.22], [0.75, 0.8], [1, 0.95]] }, grain: { amount: 20, size: 30 }, grading: { shadows: { h: 195, s: 18, l: 0 }, highlights: { h: 40, s: 12, l: 0 } } } },
  { name: 'Warm & weich', builtin: true, recipe: { temp: 15, tint: 5, contrast: -10, clarity: -10, vibrance: 15, vignette: { amount: -15, midpoint: 50, feather: 70 } } },
];

async function loadPresets() {
  try { S.presets = await api('/api/presets'); } catch { S.presets = []; }
  renderPresets();
}
function renderPresets() {
  const ul = $('#presets'); ul.innerHTML = '';
  for (const p of [...BUILTIN_PRESETS, ...S.presets]) {
    const li = h('li', { title: p.builtin ? 'Vorgabe' : 'Eigene Vorgabe' }, h('span', {}, p.name));
    if (!p.builtin) {
      const x = h('span', { class: 'x', title: 'Löschen' }, '✕');
      x.addEventListener('click', async (e) => {
        e.stopPropagation();
        S.presets = S.presets.filter((q) => q !== p);
        await api('/api/presets', { method: 'PUT', json: S.presets });
        renderPresets();
      });
      li.append(x);
    }
    li.addEventListener('click', () => applyPartial(p.recipe, `Vorgabe: ${p.name}`, !p.builtin));
    ul.append(li);
  }
}
function applyPartial(part, label, full) {
  if (!S.recipe) return;
  const geo = clone(S.recipe.geometry);
  const r = full ? defaultRecipe(S.mode) : clone(S.recipe);
  deepAssign(r, clone(part));
  r.geometry = geo;
  S.recipe = mergeRecipe(r, S.mode);
  refreshControls(); draw(); commit(label);
}
function deepAssign(d, s) {
  for (const [k, v] of Object.entries(s)) {
    if (v && typeof v === 'object' && !Array.isArray(v) && d[k] && typeof d[k] === 'object') deepAssign(d[k], v);
    else d[k] = v;
  }
}
function withoutGeometry(r) { const c = clone(r); delete c.geometry; return c; }

$('#btn-preset-save').addEventListener('click', async () => {
  if (!S.recipe) return;
  const name = prompt('Name der Vorgabe:');
  if (!name) return;
  S.presets.push({ name, recipe: withoutGeometry(S.recipe) });
  await api('/api/presets', { method: 'PUT', json: S.presets });
  renderPresets();
  toast(`Vorgabe „${name}“ gespeichert.`);
});
function copySettings() {
  if (!S.recipe) return;
  S.clipboard = withoutGeometry(S.recipe);
  localStorage.setItem('darkroom-clipboard', JSON.stringify(S.clipboard));
  toast('Einstellungen kopiert (ohne Zuschnitt).');
}
function pasteSettings() {
  const c = S.clipboard || JSON.parse(localStorage.getItem('darkroom-clipboard') || 'null');
  if (!c || !S.recipe) { toast('Nichts zum Einfügen.'); return; }
  applyPartial(c, 'Einstellungen eingefügt', true);
}
$('#btn-copy').addEventListener('click', copySettings);
$('#btn-paste').addEventListener('click', pasteSettings);
/** "Verwerfen": back to the saved state (the version being edited, or the
 *  unedited photo) - nothing is left to save; undo brings the changes back */
function updateDiscard() {
  const ready = !!S.recipe && !!S.px && S.view === 'develop';
  const changed = ready && !isUnchanged();
  // the arrow is there whenever there is something to go back to: changes, or a saved version
  const more = ready && (changed || !!S.target || !!S.info?.versions?.length);
  $('#btn-discard').classList.toggle('hidden', !changed);
  $('#btn-discard-more').classList.toggle('hidden', !more);
  $('#btn-discard-more').classList.toggle('solo', more && !changed);
  $('#discard-split').classList.toggle('hidden', !more);
}
function closeDiscardMenu() { $('#discard-menu').classList.add('hidden'); }
function openDiscardMenu() {
  if (!S.recipe || !S.px) return;
  const menu = $('#discard-menu');
  menu.innerHTML = '';
  const v = targetVersion();
  const item = (label, sub, fn, { disabled = false, current = false } = {}) => {
    const b = h('button', { role: 'menuitem', class: current ? 'current' : '', onclick: () => { closeDiscardMenu(); fn(); } },
      (current ? '✓ ' : '') + label, h('small', {}, sub));
    b.disabled = disabled;
    menu.append(b);
  };
  item('Änderungen verwerfen', v ? `Zurück zu ${v.name}, wie gespeichert` : 'Zurück zum unbearbeiteten Foto', discardChanges, { disabled: isUnchanged() });
  const atOriginal = !S.target && JSON.stringify(S.recipe) === JSON.stringify(defaultRecipe(S.mode));
  item('Zurück zum Original', 'Alle Regler auf Standard – Speichern legt eine neue Version an. Die gespeicherten Versionen bleiben.',
    () => { switchTarget(null, 'Zurück zum Original'); toast('Original – Speichern legt eine neue Version an. Rückgängig mit ↶.'); },
    { disabled: atOriginal, current: atOriginal });
  const vs = S.info?.versions || [];
  if (vs.length) {
    menu.append(h('hr'));
    for (const x of [...vs].reverse()) {
      const cur = x.editId === S.target;
      item(`${x.name} bearbeiten`, `gespeichert ${fmtDate(x.savedAt)}${cur && !isUnchanged() ? ' · ungespeicherte Änderungen verwerfen' : ''}`,
        () => switchTarget(x), { current: cur && isUnchanged(), disabled: cur && isUnchanged() });
    }
  }
  menu.append(h('hr'));
  item(S.before ? 'Vergleich beenden' : 'Original vergleichen (Vorher)', 'Taste \\ – auf dem Handy: Bild gedrückt halten',
    () => { S.before = !S.before; updateToolButtons(); draw(); });
  menu.classList.remove('hidden');
  const r = $('#discard-split').getBoundingClientRect();
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  menu.querySelector('button:not(:disabled)')?.focus();
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#discard-menu, #btn-discard-more')) closeDiscardMenu(); });
$('#btn-discard-more').addEventListener('click', () => ($('#discard-menu').classList.contains('hidden') ? openDiscardMenu() : closeDiscardMenu()));
function discardChanges() {
  if (!S.recipe || isUnchanged()) return;
  const v = targetVersion();
  S.recipe = v ? mergeRecipe(v.recipe, S.mode) : defaultRecipe(S.mode);
  if (S.tool === 'crop') setTool(null);
  rememberCrop();
  if (S.maskSel >= (S.recipe.masks || []).length) S.maskSel = -1;
  if (S.spotSel >= (S.recipe.spots || []).length) S.spotSel = -1;
  local.renderMasks(); local.renderSpots();
  pushHistory('Änderungen verworfen');
  refreshControls(); layout(); draw();
  saveDraftNow(); // unchanged -> the draft is removed, nothing gets saved
  toast(`Änderungen verworfen${v ? ` – ${v.name} wie gespeichert` : ''}. Rückgängig mit ↶.`);
}
$('#btn-discard').addEventListener('click', discardChanges);
$('#btn-reset').addEventListener('click', () => {
  if (!S.recipe) return;
  S.recipe = defaultRecipe(S.mode);
  refreshControls(); layout(); draw(); commit('Alles zurückgesetzt');
});

// ====================================================================== save
function modal(content) {
  const m = $('#modal'), box = $('#modal-box');
  box.innerHTML = '';
  if (!content) { m.classList.add('hidden'); return; }
  box.append(...content);
  m.classList.remove('hidden');
}
$('#modal').addEventListener('click', (e) => { if (e.target.id === 'modal') modal(null); });

// ---------------------------------------------------------------- settings (per device)
const settings = (() => {
  const d = { format: 'jpeg', quality: 95, stack: true, prefetch: 'auto', autosave: false, preview: 'auto', libView: 'timeline', libAspect: true, memories: true, source: 'immich', openIn: 'viewer', v: 2 };
  let st = {};
  try { st = JSON.parse(localStorage.getItem('darkroom-settings') || '{}') || {}; } catch { /* defaults */ }
  if ((st.v || 1) < 2) { // older versions: three views, and Darkroom's own preview as the default
    if (st.libView === 'justified') Object.assign(st, { libView: 'grid', libAspect: true });
    else if (st.libView === 'grid') st.libAspect = false;
    delete st.source;
    st.v = 2;
  }
  Object.assign(d, st);
  if (localStorage.getItem('darkroom-q')) d.quality = +localStorage.getItem('darkroom-q');
  if (localStorage.getItem('darkroom-fmt')) d.format = localStorage.getItem('darkroom-fmt');
  if (localStorage.getItem('darkroom-stack')) d.stack = localStorage.getItem('darkroom-stack') !== '0';
  ['darkroom-q', 'darkroom-fmt', 'darkroom-stack'].forEach((k) => localStorage.removeItem(k));
  return d;
})();
function storeSettings() { localStorage.setItem('darkroom-settings', JSON.stringify(settings)); }

// ---------------------------------------------------------------- size of the thumbnails (photos and albums separately)
const THUMB_STEPS = [0.55, 0.7, 0.85, 1, 1.25, 1.55, 1.9, 2.4];
const THUMB_DEF = 3;
const sizeKey = (kind) => (kind === 'album' ? 'albumSize' : 'thumbSize');
function thumbStep(kind) {
  const v = settings[sizeKey(kind)];
  return Number.isInteger(v) && v >= 0 && v < THUMB_STEPS.length ? v : THUMB_DEF;
}
/** big tiles get Immich's preview instead of the small thumbnail (which would look blurry) */
const thumbBig = (kind) => THUMB_STEPS[thumbStep(kind)] * (S.mobile ? 104 : 180) * Math.min(2, devicePixelRatio || 1) > 330;
function thumbSrc(id, kind) { return `/api/thumb/${id}` + (thumbBig(kind) ? '?size=preview' : ''); }
function applyThumbSize(kind) {
  const k = THUMB_STEPS[thumbStep(kind)];
  document.body.style.setProperty(kind === 'album' ? '--as' : '--ts', String(k));
  const inp = $(kind === 'album' ? '#album-size' : '#thumb-size');
  if (inp) { inp.value = String(thumbStep(kind)); inp.title = `Größe der Miniaturansichten (${Math.round(k * 100)} %)`; }
  // switch the image source where the tiles crossed the size the small thumbnail is good for
  const sel = kind === 'album' ? '#album-grid .album-card' : '#grid .cell';
  $$(sel).forEach((c) => {
    const img = c.querySelector('img');
    const id = c.dataset.id || (S.albums || []).find((x) => x.id === c.dataset.album)?.thumb;
    if (img && id) { const src = thumbSrc(id, kind); if (!img.src.endsWith(src)) img.src = src; }
  });
}
function setThumbStep(kind, step) {
  step = Math.max(0, Math.min(THUMB_STEPS.length - 1, step));
  if (step === thumbStep(kind)) return;
  settings[sizeKey(kind)] = step;
  storeSettings();
  applyThumbSize(kind);
}
['thumb', 'album'].forEach((kind) => {
  const inp = $(kind === 'album' ? '#album-size' : '#thumb-size');
  inp.max = String(THUMB_STEPS.length - 1);
  inp.addEventListener('input', () => setThumbStep(kind, +inp.value));
  applyThumbSize(kind);
});
// two-finger pinch on the photo grid / album grid changes the size, like in the photo apps
[['#grid-wrap', 'thumb'], ['.albums-wrap', 'album']].forEach(([selector, kind]) => {
  const el = $(selector);
  let d0 = 0;
  const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  el.addEventListener('touchstart', (e) => { d0 = e.touches.length === 2 ? dist(e.touches) : 0; }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 2 || !d0) return;
    e.preventDefault(); // no page zoom
    const r = dist(e.touches) / d0;
    if (r > 1.3 || r < 0.77) { setThumbStep(kind, thumbStep(kind) + (r > 1 ? 1 : -1)); d0 = dist(e.touches); }
  }, { passive: false });
  el.addEventListener('touchend', (e) => { if (e.touches.length < 2) d0 = 0; }, { passive: true });
  el.addEventListener('gesturestart', (e) => e.preventDefault()); // iPad Safari: no page zoom either
});

function openSettings() {
  closeSaveMenu();
  const fmt = h('select', {}, h('option', { value: 'jpeg' }, 'JPEG (sRGB)'), h('option', { value: 'tiff' }, 'TIFF 16 Bit (sRGB)'));
  fmt.value = settings.format;
  const q = h('input', { type: 'range', min: 60, max: 100, value: settings.quality });
  const ql = h('span', { style: 'width:28px;text-align:right' }, String(settings.quality));
  const qrow = h('div', { class: 'field' }, h('span', {}, 'JPEG-Qualität'), q, ql);
  const syncQ = () => qrow.classList.toggle('hidden', fmt.value !== 'jpeg');
  const st = h('input', { type: 'radio', name: 'set-stack', checked: settings.stack });
  const lo = h('input', { type: 'radio', name: 'set-stack', checked: !settings.stack });
  const pf = h('select', {},
    h('option', { value: 'auto' }, 'Automatisch (Handy: nur Server vorbereiten)'),
    h('option', { value: 'full' }, 'Komplett vorab laden'),
    h('option', { value: 'server' }, 'Nur auf dem Server vorbereiten'),
    h('option', { value: 'off' }, 'Aus'));
  pf.value = settings.prefetch;
  const pv = h('select', {},
    h('option', { value: 'auto' }, 'Automatisch (Rechner groß, Handy mittel)'),
    h('option', { value: '2048' }, 'Groß – 2048 px (beste Vorschau)'),
    h('option', { value: '1536' }, 'Mittel – 1536 px (ca. halb so viele Daten)'),
    h('option', { value: '1024' }, 'Klein – 1024 px (am schnellsten)'));
  pv.value = settings.preview;
  const src = h('select', { id: 'set-source' },
    h('option', { value: 'immich' }, 'Immich-Vorschau – sofort bearbeitbar (schneller)'),
    h('option', { value: 'darkroom' }, 'Darkroom – aus dem Original (genau)'));
  src.value = settings.source || 'immich';
  const as = h('input', { type: 'checkbox', checked: settings.autosave });
  const lv = h('select', { id: 'set-libview' },
    h('option', { value: 'timeline' }, 'Zeitachse (nach Tag, wie Immich)'),
    h('option', { value: 'grid' }, 'Raster'));
  lv.value = settings.libView === 'timeline' ? 'timeline' : 'grid';
  const asp = h('input', { type: 'checkbox', id: 'set-aspect', checked: settings.libAspect !== false });
  const mem = h('input', { type: 'checkbox', id: 'set-memories', checked: settings.memories !== false });
  const oi = h('select', { id: 'set-open' },
    h('option', { value: 'viewer' }, 'Ansicht – erst ansehen, dann „Bearbeiten“'),
    h('option', { value: 'editor' }, 'Editor – direkt bearbeiten'));
  oi.value = settings.openIn === 'editor' ? 'editor' : 'viewer';
  const apply = () => {
    const before = [settings.libView, settings.memories, settings.libAspect];
    Object.assign(settings, { format: fmt.value, quality: +q.value, stack: st.checked, prefetch: pf.value, autosave: as.checked, preview: pv.value,
      libView: lv.value, libAspect: asp.checked, memories: mem.checked, source: src.value, openIn: oi.value });
    ql.textContent = q.value; syncQ(); storeSettings();
    if (before[0] !== settings.libView || before[2] !== settings.libAspect) relayGrid();
    if (before[1] !== settings.memories) renderMemories();
  };
  [fmt, q, st, lo, pf, as, pv, lv, asp, mem, src, oi].forEach((x) => x.addEventListener(x === q ? 'input' : 'change', apply));
  syncQ();
  modal([
    h('h3', {}, 'Einstellungen'),
    h('div', { class: 'settings' },
      h('h4', {}, 'Bibliothek'),
      h('div', { class: 'field' }, h('span', {}, 'Ansicht'), lv),
      h('div', { class: 'field' }, h('span', {}, 'Foto öffnen in'), oi),
      h('label', { class: 'check autosave' }, asp, h('span', {}, h('b', {}, 'Fotos im echten Seitenverhältnis'), h('br'),
        h('span', { class: 'muted' }, 'Kacheln in Zeilen, nichts wird abgeschnitten. Aus: gleich große, quadratische Kacheln.'))),
      h('label', { class: 'check autosave' }, mem, h('span', {}, h('b', {}, 'Rückblick „Vor … Jahren“ anzeigen'), h('br'),
        h('span', { class: 'muted' }, 'Fotos, die an diesem Tag in früheren Jahren entstanden sind – oben in „Alle Fotos“, einklappbar.'))),
      h('h4', {}, 'Speichern'),
      h('div', { class: 'field' }, h('span', {}, 'Format'), fmt),
      qrow,
      h('div', { class: 'save-mode' },
        h('label', { class: 'check' }, st, h('span', {}, h('b', {}, 'Mit dem Original stapeln'), h('br'), h('span', { class: 'muted' }, 'Bearbeitung oben, Original darunter (Standard).'))),
        h('label', { class: 'check' }, lo, h('span', {}, h('b', {}, 'Als eigenständiges Foto'), h('br'), h('span', { class: 'muted' }, 'Zweites Foto neben dem Original, ohne Stapel.')))),
      h('label', { class: 'check autosave' }, as, h('span', {}, h('b', {}, 'Beim Weiterschalten automatisch speichern'), h('br'),
        h('span', { class: 'muted' }, 'Wie in Lightroom: Bearbeiten, nächstes Foto – das bearbeitete Foto wird im Hintergrund in Immich gespeichert. Aus: Änderungen bleiben als Entwurf, gespeichert wird per „Speichern“ oder gesammelt in der Bibliothek.'))),
      h('h4', {}, 'Durchblättern'),
      h('div', { class: 'field' }, h('span', {}, 'Bearbeiten mit'), src),
      h('div', { class: 'hint' }, '„Immich-Vorschau“ nimmt das fertige Vorschaubild aus Immich und ist sofort bearbeitbar – ohne auf das Original zu warten. Beim Hineinzoomen und Speichern wird immer das Original verwendet (es wird dafür schon im Hintergrund geladen). Bei RAW-Fotos ist es das Kamera-JPEG: die echte RAW-Entwicklung ersetzt es nach ein paar Sekunden, Lichter und Farben können sich dabei noch leicht ändern.'),
      h('div', { class: 'field' }, h('span', {}, 'Vorschaugröße'), pv),
      h('div', { class: 'hint' }, 'Größe der Bearbeitungsvorschau. Kleiner lädt deutlich schneller (vor allem unterwegs), die 1:1-Ansicht und das Speichern nutzen immer die volle Auflösung.'),
      h('div', { class: 'field' }, h('span', {}, 'Nächstes Foto'), pf),
      h('div', { class: 'hint' }, 'Beim Wechseln zum nächsten Foto wird es schon im Voraus vorbereitet. „Komplett“ lädt auch die Vorschau herunter (je nach Größe ca. 3–12 MB pro Foto) und ist am schnellsten.'),
      h('div', { class: 'hint' }, `Darkroom-Version ${updates.version || '?'} · Einstellungen gelten für dieses Gerät.`)),
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => modal(null) }, 'Fertig')),
  ]);
}
$('#btn-settings').addEventListener('click', openSettings);

// ---------------------------------------------------------------- save (split button)
function saveChoices() {
  const cur = targetVersion();
  const n = nextVersionNo();
  const stackTxt = (on) => (on ? 'gestapelt' : 'eigenständig');
  const main = cur
    ? { mode: 'replace', stack: cur.stacked !== false, label: 'Speichern', sub: `${cur.name} aktualisieren (${stackTxt(cur.stacked !== false)})` }
    : { mode: 'duplicate', stack: settings.stack, label: 'Speichern', sub: `${S.info?.versions?.length ? `Als Version ${n}` : 'Bearbeitung'} speichern (${stackTxt(settings.stack)})` };
  const list = [main];
  if (cur) list.push({ mode: 'duplicate', stack: settings.stack, label: 'Als Duplikat speichern', sub: `Neue Version ${n} (${stackTxt(settings.stack)}), ${cur.name} bleibt erhalten` });
  list.push(settings.stack
    ? { mode: 'duplicate', stack: false, label: cur ? 'Duplikat als eigenständiges Foto' : 'Als eigenständiges Foto speichern', sub: 'Nicht stapeln – zweites Foto neben dem Original' }
    : { mode: 'duplicate', stack: true, label: cur ? 'Duplikat im Stapel speichern' : 'Mit dem Original stapeln', sub: 'Bearbeitung oben, Original darunter' });
  return list;
}
function closeSaveMenu() { $('#save-menu').classList.add('hidden'); }
function openSaveMenu() {
  if (!S.recipe || S.saving) return;
  const menu = $('#save-menu');
  menu.innerHTML = '';
  for (const c of saveChoices()) menu.append(h('button', { role: 'menuitem', onclick: () => doSave(c) }, c.label, h('small', {}, c.sub)));
  menu.append(h('hr'), h('button', { role: 'menuitem', onclick: () => { closeSaveMenu(); exportDialog([S.id], { current: true }); } }, 'Exportieren / Herunterladen …',
    h('small', {}, 'Als Datei auf dieses Gerät (Strg+Umschalt+E)')));
  menu.append(h('button', { role: 'menuitem', onclick: openSettings }, 'Einstellungen …', h('small', {}, `${settings.format === 'tiff' ? 'TIFF 16 Bit' : `JPEG, Qualität ${settings.quality}`}`)));
  menu.classList.remove('hidden');
  const r = $('#save-split').getBoundingClientRect();
  menu.style.top = `${r.bottom + 6}px`;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - menu.offsetWidth - 8, r.right - menu.offsetWidth))}px`;
  menu.querySelector('button').focus();
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('#save-menu, #btn-save-more')) closeSaveMenu(); });
$('#btn-save-more').addEventListener('click', () => ($('#save-menu').classList.contains('hidden') ? openSaveMenu() : closeSaveMenu()));
$('#btn-save').addEventListener('click', () => doSave(saveChoices()[0]));
function updateSaveButton() {
  if (!S.info) return;
  $('#btn-save').title = `${saveChoices()[0].sub} (Strg+S)`;
}

async function doSave({ mode, stack }) {
  if (!S.recipe || S.saving || !S.px) return;
  closeSaveMenu();
  if (S.tool === 'crop') setTool(null);
  S.saving = true;
  const btns = [$('#btn-save'), $('#btn-save-more')];
  btns.forEach((b) => { b.disabled = true; });
  $('#btn-save').classList.add('busy');
  $('#btn-save .lbl').textContent = 'Speichert…';
  toast('<span class="spinner"></span> Wird in voller Auflösung entwickelt und hochgeladen…', { html: true, ms: 600000 });
  const id = S.id;
  try {
    const res = await api(`/api/export/${id}`, { method: 'POST', json: { recipe: S.recipe, format: settings.format, quality: settings.quality, mode, editId: S.target, stack } });
    S.lib.stale = true;
    pre.delete(id);
    if (S.id === id) {
      S.info.versions = res.versions; S.info.editId = res.editId; S.target = res.editId; S.info.draft = null;
      renderVersions();
    }
    const link = S.status?.publicUrl ? ` · <a href="${S.status.publicUrl}/photos/${res.editId}" target="_blank" rel="noopener">In Immich öffnen</a>` : '';
    toast(`Version ${res.version} gespeichert${stack ? '' : ' (eigenständig)'} – ${res.width}×${res.height}, ${res.seconds}s${link}${res.warnings?.length ? '<br>Hinweise: ' + res.warnings.join('; ') : ''}`, { html: true, ms: 9000 });
    api(`/api/draft/${id}`, { method: 'PUT', json: { recipe: null } }).catch(() => {});
    markDrafts([id, S.openedVia].filter(Boolean), false);
  } catch (e) {
    toast('Speichern fehlgeschlagen: ' + e.message, { error: true, ms: 10000 });
  } finally {
    S.saving = false;
    btns.forEach((b) => { b.disabled = false; });
    $('#btn-save').classList.remove('busy');
    $('#btn-save .lbl').textContent = 'Speichern';
    updateSaveButton();
  }
}
$('#btn-logout').addEventListener('click', async () => {
  await fetch('/api/logout', { method: 'POST' }).catch(() => {});
  location.href = '/login';
});

// ====================================================================== keyboard
document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  const typing = tag === 'INPUT' && document.activeElement.type !== 'range' || tag === 'SELECT' || tag === 'TEXTAREA';
  const mod = e.ctrlKey || e.metaKey;
  if (e.key === 'Escape') {
    if (!$('#save-menu').classList.contains('hidden')) { closeSaveMenu(); return; }
    if (!$('#modal').classList.contains('hidden')) { modal(null); return; }
    if (S.tool === 'crop') { cancelCrop(); return; }
    if (S.tool) { setTool(null); return; }
  }
  if (S.view === 'library' && !typing && !e.ctrlKey && !e.metaKey && !e.altKey && $('#modal').classList.contains('hidden')) {
    const ids = S.sel.size ? [...S.sel] : S.hoverId ? [S.hoverId] : [];
    const cur = S.lib.items.find((a) => a.id === ids[0]);
    if (ids.length && flagKey(e, ids, cur)) { e.preventDefault(); return; }
    if ((e.key === 'c' || e.key === 'C') && S.sel.size >= 2 && S.sel.size <= 4) { e.preventDefault(); compareView([...S.sel]); return; }
  }
  if (S.view === 'viewer' && !typing && !mod && !e.altKey && $('#modal').classList.contains('hidden')) {
    if (S.vAsset && flagKey(e, [S.vid], S.vAsset)) { e.preventDefault(); return; }
    const k = e.key;
    if (k === 'ArrowRight' || k === 'ArrowLeft') { e.preventDefault(); vGo(k === 'ArrowRight' ? 1 : -1); }
    else if (k === 'e' || k === 'E' || k === 'Enter') { e.preventDefault(); editFromViewer(); }
    else if (k === 'I') showExif(S.vid);
    else if (k === 'i') togglePhotoInfo();
    else if (k === 'z' || k === 'Z') vToggleZoom();
    else if (k === 'Escape' || k === 'g' || k === 'G') backToLibrary();
    return;
  }
  if (S.view !== 'develop' || typing) return;
  if (e.key === 'Tab' && !mod && !e.altKey) { e.preventDefault(); togglePanels(); return; }
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); gotoHistory(S.hIndex + (e.shiftKey ? 1 : -1)); return; }
  if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); gotoHistory(S.hIndex + 1); return; }
  if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); const c = saveChoices(); doSave(e.shiftKey && c.length > 2 ? c[1] : c[0]); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'c') { e.preventDefault(); copySettings(); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); exportDialog([S.id], { current: true }); return; }
  if (mod && e.shiftKey && e.key.toLowerCase() === 'v') { e.preventDefault(); pasteSettings(); return; }
  if (mod) return;
  if (local.key(e)) { e.preventDefault(); return; }
  if ((e.key === 'q' || e.key === 'Q')) { setTool(S.tool === 'heal' ? null : 'heal'); return; }
  if ((e.key === 'm' || e.key === 'M')) { setTool(S.tool === 'mask' ? null : 'mask'); return; }
  if (!e.altKey && S.info && flagKey(e, [S.id], S.info.asset)) return;
  if (e.key === 'j' || e.key === 'J') { toggleClip(3); return; }
  if (e.key === '\\') { S.before = !S.before; updateToolButtons(); draw(); }
  else if (e.key === 'r' || e.key === 'R') setTool(S.tool === 'crop' ? null : 'crop');
  else if (e.key === 'Enter' && S.tool === 'crop') setTool(null);
  else if (e.key === 'w' || e.key === 'W') setTool(S.tool === 'wb' ? null : 'wb');
  else if (e.key === 'z' || e.key === 'Z') toggleZoom();
  else if (e.key === 'g' || e.key === 'G') location.hash = libHash();
  else if (e.key === 'I') showExif(S.id);
  else if (e.key === 'i') togglePhotoInfo();
  else if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && tag !== 'INPUT') neighbour(e.key === 'ArrowRight' ? 1 : -1);
});

// ====================================================================== mobile layout
// Phones (also with "desktop site" switched on) and small tablets in portrait.
const mobileQuery = matchMedia('(max-width: 760px), (pointer: coarse) and (hover: none) and (max-width: 1100px), (pointer: coarse) and (max-height: 520px)');
function applyMobile() {
  S.mobile = mobileQuery.matches;
  document.body.classList.toggle('mobile', S.mobile);
  $$('#develop details.panel').forEach((d) => { d.open = S.mobile || !d.dataset.pid || panelDefaultOpen(d.dataset.pid); });
  if (S.mobile && S.mcat === undefined) setCat('light');
  layout(); draw();
}
/** show the controls of one category in the bottom sheet ('' = sheet closed) */
function setCat(cat) {
  if (cat === S.mcat) cat = '';
  if (cat === 'crop' && S.tool !== 'crop') { S.prevCat = S.mcat || 'light'; setTool('crop'); }
  else if (cat !== 'crop' && S.tool === 'crop') setTool(null);
  if (cat === 'heal') setTool('heal');
  else if (cat === 'masks') setTool('mask');
  else if (S.tool === 'heal' || S.tool === 'mask') setTool(null);
  S.mcat = cat;
  const dev = $('#develop');
  dev.dataset.cat = cat;
  dev.classList.toggle('sheet-left', cat === 'presets');
  dev.classList.toggle('sheet-right', !!cat && cat !== 'presets');
  $$('#develop [data-m]').forEach((el) => el.classList.toggle('m-hide', !!cat && !el.dataset.m.split(' ').includes(cat)));
  $$('#m-bar [data-cat]').forEach((b) => b.classList.toggle('active', b.dataset.cat === cat));
  $$('#develop > .side').forEach((x) => { x.scrollTop = 0; });
}
$$('#m-bar [data-cat]').forEach((b) => b.addEventListener('click', () => setCat(b.dataset.cat)));
$('#m-bar [data-act=auto]').addEventListener('click', () => { if (S.recipe) toast(autoTone() === 'undone' ? 'Automatik zurückgenommen.' : 'Automatische Tonwerte angewendet.', { ms: 1500 }); });
$('#m-back').addEventListener('click', () => {
  if (S.view === 'viewer') { backToLibrary(); return; }
  if (S.view !== 'develop') { location.hash = libHash(); return; }
  // editor -> viewer: show the saved result if there is one
  const v = targetVersion();
  const to = v ? v.editId : S.openedVia || S.id;
  if (S.fromViewer && (S.fromViewer === S.id || S.fromViewer === S.openedVia) && !v) { history.back(); return; }
  location.hash = `#/view/${to}`;
});

// ====================================================================== install as app
const isIOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
let installEvt = null;
function showInstall(on) { $('#btn-install').classList.toggle('hidden', !on || isStandalone()); }
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; showInstall(true); });
window.addEventListener('appinstalled', () => { installEvt = null; showInstall(false); toast('Darkroom wurde als App installiert.'); });
$('#btn-install').addEventListener('click', async () => {
  if (installEvt) {
    installEvt.prompt();
    const choice = await installEvt.userChoice.catch(() => null);
    if (choice?.outcome === 'accepted') { installEvt = null; showInstall(false); }
    return;
  }
  modal([
    h('h3', {}, 'Darkroom als App installieren'),
    isIOS
      ? h('ol', { class: 'hint' }, h('li', {}, 'In Safari unten auf „Teilen“ tippen (Quadrat mit Pfeil).'), h('li', {}, '„Zum Home-Bildschirm“ wählen und „Hinzufügen“ tippen.'))
      : h('ol', { class: 'hint' }, h('li', {}, 'Im Browser-Menü (⋮) „App installieren“ oder „Zum Startbildschirm hinzufügen“ wählen.'), h('li', {}, 'Funktioniert nur über HTTPS (z. B. über deinen Reverse-Proxy).')),
    h('div', { class: 'hint' }, 'Die App aktualisiert sich danach automatisch, sobald eine neue Version auf dem Server läuft.'),
    h('div', { class: 'actions' }, h('button', { class: 'primary', onclick: () => modal(null) }, 'OK')),
  ]);
});
if (isIOS) showInstall(true);

// ====================================================================== automatic updates
// The server reports a version fingerprint; when it changes (new container
// image), the app reloads itself – right away when nothing is being edited,
// otherwise when the app goes to the background, the user leaves the editor,
// or taps "Jetzt aktualisieren". The current edit is kept as a draft.
const updates = {
  version: document.querySelector('meta[name=app-version]')?.content,
  ready: false,
  async check() {
    try {
      const r = await fetch('/version.json', { cache: 'no-store' });
      const { version } = await r.json();
      if (version && updates.version && version !== updates.version) updates.found();
    } catch { /* offline: try again later */ }
  },
  found() {
    if (updates.ready) return;
    updates.ready = true;
    navigator.serviceWorker?.getRegistration().then((reg) => reg?.update()).catch(() => {});
    const busy = (S.view === 'develop' && document.visibilityState === 'visible') || S.saving || !$('#modal').classList.contains('hidden');
    if (busy) $('#update-bar').classList.remove('hidden'); else updates.apply();
  },
  async apply() {
    if (S.saving) { setTimeout(updates.apply, 2000); return; }
    $('#update-bar').classList.add('hidden');
    toast('Neue Version wird geladen…');
    await saveDraftNow();
    location.reload();
  },
};
$('#btn-update').addEventListener('click', () => updates.apply());
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') updates.check();
  else if (updates.ready && !S.saving) updates.apply();
});
setInterval(() => updates.check(), 5 * 60 * 1000);
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' }).catch(() => {});
}

// ====================================================================== init
function init() {
  try { R = new Renderer(canvas); }
  catch (e) { document.body.innerHTML = `<p style="padding:40px">${e.message}</p>`; return; }
  local = initLocal({
    S, R, h, $, toast, draw, commit: (l) => commit(l), refreshControls, slider, check, eventToOut, outToSrc, srcToOut,
    displayGeo, stage, canvas, setTool, viewRect: () => viewRect,
    samplePx: (u, v) => {
      const px = S.px; if (!px) return null;
      const x = Math.round(u * px.w - 0.5), y = Math.round(v * px.h - 0.5);
      if (x < 0 || y < 0 || x >= px.w || y >= px.h) return null;
      const i = (y * px.w + x) * 3;
      return [H2F[px.rgb[i]], H2F[px.rgb[i + 1]], H2F[px.rgb[i + 2]]];
    },
  });
  buildPanels();
  applyMobile();
  mobileQuery.addEventListener('change', applyMobile);
  tools = initTools({ $, h, api, toast, modal });
  // keep crop valid when the angle slider moves
  const angleCtl = controlsByPath['geometry.angle'];
  const origRefresh = angleCtl.refresh;
  angleCtl.refresh = () => { angleWatcher(); origRefresh(); if (S.tool === 'crop') drawCropOverlay(); };
  new ResizeObserver(() => { layout(); draw(); }).observe(stage);
  checkStatus();
  loadAlbums();
  loadPresets();
  route();
  if (!location.hash.startsWith('#/edit/')) loadGrid(true);
}
init();
