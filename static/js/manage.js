// Library management: keywords + description, export to files, compare view.
// Everything talks to the Darkroom backend (which stores in Immich).

let C = null; // context from app.js: { api, h, $, modal, toast, setFlags, items(), openEdit(id), saveDraft() }

export function initManage(ctx) { C = ctx; }

// ---------------------------------------------------------------- tags (Immich "Tags" = keywords)
let tagList = null;
const tagNames = new Map();
export async function loadTags(force = false) {
  if (!tagList || force) {
    tagList = C.api('/api/tags').catch(() => []);
    (await tagList).forEach((t) => tagNames.set(t.id, t.value));
  }
  return tagList;
}
export const tagName = (id) => tagNames.get(id);

function tagDatalist(id) {
  const dl = C.h('datalist', { id });
  loadTags().then((list) => list.forEach((t) => dl.append(C.h('option', { value: t.value }))));
  return dl;
}
const splitTags = (s) => s.split(/[,;\n]/).map((x) => x.trim()).filter(Boolean);

/** Develop: keywords + description of the open photo (saved right away). */
export function renderKeywords(body, id, info) {
  const { h } = C;
  body.innerHTML = '';
  const tags = [...(info.tags || [])];
  const chips = h('div', { class: 'album-chips kw-chips' });
  const drawChips = () => {
    chips.innerHTML = '';
    for (const t of tags) {
      const x = h('button', { class: 'x', title: 'Stichwort entfernen' }, '×');
      x.addEventListener('click', async () => {
        try {
          await C.api('/api/meta', { method: 'POST', json: { ids: [id], removeTags: [t.id] } });
          tags.splice(tags.indexOf(t), 1); info.tags = [...tags]; drawChips();
        } catch (e) { C.toast(e.message, { error: true }); }
      });
      chips.append(h('span', { class: 'album-chip', title: t.value }, t.value.split('/').pop(), x));
    }
    if (!tags.length) chips.append(h('span', { class: 'muted small-text' }, 'Keine Stichwörter.'));
  };
  drawChips();
  const inp = h('input', { type: 'text', placeholder: 'Stichwort hinzufügen…', list: 'kw-list', class: 'kw-input', enterkeyhint: 'done' });
  const add = async () => {
    const names = splitTags(inp.value);
    if (!names.length) return;
    try {
      const r = await C.api('/api/meta', { method: 'POST', json: { ids: [id], addTags: names } });
      for (const t of r.added) if (!tags.some((x) => x.id === t.id)) tags.push(t);
      tags.sort((a, b) => a.value.localeCompare(b.value)); info.tags = [...tags];
      inp.value = ''; drawChips(); loadTags(true);
    } catch (e) { C.toast(e.message, { error: true }); }
  };
  inp.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add(); } });
  inp.addEventListener('change', () => { if (inp.value.includes(',')) add(); });
  const desc = h('textarea', { rows: 3, placeholder: 'Beschreibung…', class: 'kw-desc' });
  desc.value = info.description || '';
  const state = h('span', { class: 'muted small-text' });
  let last = desc.value;
  const saveDesc = async () => {
    if (desc.value === last) return;
    const v = desc.value;
    try {
      await C.api('/api/meta', { method: 'POST', json: { ids: [id], description: v } });
      last = v; info.description = v; state.textContent = 'gespeichert';
      setTimeout(() => { state.textContent = ''; }, 1500);
    } catch (e) { C.toast(e.message, { error: true }); }
  };
  desc.addEventListener('keydown', (e) => e.stopPropagation());
  desc.addEventListener('blur', saveDesc);
  body.append(chips, h('div', { class: 'row gap kw-add' }, inp, h('button', { class: 'small', onclick: add }, '+')), tagDatalist('kw-list'),
    desc, h('div', { class: 'row' }, h('span', { class: 'hint' }, 'Hierarchie mit „/“, z. B. Urlaub/Italien. Gilt auch für gespeicherte Versionen.'), state));
}

/** Library: keywords + description for many photos. */
export async function keywordsDialog(ids) {
  const { h } = C;
  const add = h('input', { type: 'text', placeholder: 'z. B. Urlaub/Italien, Familie', list: 'kw-bulk-list' });
  const all = await loadTags();
  const rm = h('div', { class: 'kw-remove' });
  for (const t of all) rm.append(h('label', { class: 'check' }, h('input', { type: 'checkbox', value: t.id }), h('span', {}, t.value)));
  const descOn = h('input', { type: 'checkbox' });
  const desc = h('textarea', { rows: 3, placeholder: 'Beschreibung für alle ausgewählten Fotos', disabled: true });
  descOn.addEventListener('change', () => { desc.disabled = !descOn.checked; if (descOn.checked) desc.focus(); });
  [add, desc].forEach((x) => x.addEventListener('keydown', (e) => e.stopPropagation()));
  const go = h('button', { class: 'primary' }, 'Übernehmen');
  go.addEventListener('click', async () => {
    const json = { ids, addTags: splitTags(add.value), removeTags: [...rm.querySelectorAll('input:checked')].map((x) => x.value) };
    if (descOn.checked) json.description = desc.value;
    if (!json.addTags.length && !json.removeTags.length && !descOn.checked) { C.modal(null); return; }
    go.disabled = true;
    try {
      await C.api('/api/meta', { method: 'POST', json });
      loadTags(true);
      C.modal(null);
      C.toast(`Stichwörter${descOn.checked ? ' und Beschreibung' : ''} für ${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'} gespeichert`, { ms: 2000 });
    } catch (e) { go.disabled = false; C.toast(e.message, { error: true }); }
  });
  C.modal([h('div', { class: 'kw-dialog' },
    h('h3', {}, `Stichwörter · ${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'}`),
    h('div', { class: 'field col' }, h('span', {}, 'Hinzufügen (mit Komma trennen)'), add, tagDatalist('kw-bulk-list')),
    all.length ? h('div', { class: 'field col' }, h('span', {}, 'Entfernen'), rm) : null,
    h('label', { class: 'check' }, descOn, h('span', {}, 'Beschreibung ersetzen')), desc,
    h('div', { class: 'hint' }, 'Wird in Immich gespeichert (Tags und Beschreibung), auch für gespeicherte Darkroom-Versionen.'),
    h('div', { class: 'actions' }, h('button', { onclick: () => C.modal(null) }, 'Abbrechen'), go))]);
  add.focus();
}

// ---------------------------------------------------------------- export to files (download)
const EX_DEF = { format: 'jpeg', quality: 90, long: 0, suffix: '', wmText: '', wmPos: 'br', wmSize: 3, wmOpacity: 60, stripGps: false, drafts: true };
function exSettings() {
  try { return { ...EX_DEF, ...JSON.parse(localStorage.getItem('darkroom-export') || '{}') }; } catch { return { ...EX_DEF }; }
}

export function exportDialog(ids, { current = false } = {}) {
  const { h } = C;
  const o = exSettings();
  const fmt = h('select', {}, h('option', { value: 'jpeg' }, 'JPEG (sRGB)'), h('option', { value: 'tiff' }, 'TIFF 16 Bit (sRGB)'), h('option', { value: 'original' }, 'Original (unverändert)'));
  fmt.value = o.format;
  const q = h('input', { type: 'range', min: 40, max: 100, value: o.quality });
  const ql = h('span', { class: 'num' }, String(o.quality));
  const size = h('select', {}, ...[[0, 'Volle Auflösung'], [6000, '6000 px'], [4096, '4096 px'], [3000, '3000 px'], [2048, '2048 px'], [1600, '1600 px'], [1080, '1080 px'], [-1, 'Eigene …']]
    .map(([v, t]) => h('option', { value: v }, t)));
  const custom = h('input', { type: 'number', min: 200, max: 20000, step: 10, class: 'num-in', placeholder: 'px' });
  if ([0, 6000, 4096, 3000, 2048, 1600, 1080].includes(+o.long)) size.value = String(o.long); else { size.value = '-1'; custom.value = o.long; }
  const suffix = h('input', { type: 'text', value: o.suffix, placeholder: 'z. B. _web', maxlength: 40 });
  const wm = h('input', { type: 'text', value: o.wmText, placeholder: '© Name (leer = kein Wasserzeichen)', maxlength: 200 });
  const wpos = h('select', {}, ...[['br', 'unten rechts'], ['bl', 'unten links'], ['tr', 'oben rechts'], ['tl', 'oben links'], ['c', 'Mitte']].map(([v, t]) => h('option', { value: v }, t)));
  wpos.value = o.wmPos;
  const wsize = h('input', { type: 'range', min: 1, max: 12, step: 0.5, value: o.wmSize });
  const wop = h('input', { type: 'range', min: 10, max: 100, step: 5, value: o.wmOpacity });
  const gps = h('input', { type: 'checkbox', checked: o.stripGps });
  const dr = h('input', { type: 'checkbox', checked: o.drafts });
  const rendered = h('div', {});
  const qrow = h('div', { class: 'field' }, h('span', {}, 'Qualität'), q, ql);
  const sync = () => {
    rendered.classList.toggle('hidden', fmt.value === 'original');
    qrow.classList.toggle('hidden', fmt.value !== 'jpeg');
    custom.classList.toggle('hidden', size.value !== '-1');
    ql.textContent = q.value;
    $wm.classList.toggle('dim', !wm.value.trim());
  };
  const $wm = h('div', { class: 'wm-opts' },
    h('div', { class: 'field' }, h('span', {}, 'Position'), wpos),
    h('div', { class: 'field' }, h('span', {}, 'Größe'), wsize),
    h('div', { class: 'field' }, h('span', {}, 'Deckkraft'), wop));
  [fmt, q, size, wm].forEach((x) => x.addEventListener('input', sync));
  [suffix, wm, custom].forEach((x) => x.addEventListener('keydown', (e) => e.stopPropagation()));
  rendered.append(
    qrow,
    h('div', { class: 'field' }, h('span', {}, 'Lange Kante'), size, custom),
    h('div', { class: 'field' }, h('span', {}, 'Wasserzeichen'), wm), $wm,
    h('label', { class: 'check' }, gps, h('span', {}, 'Standort (GPS) entfernen')),
    ...(current ? [] : [h('label', { class: 'check' }, dr, h('span', {}, 'Ungespeicherte Entwürfe verwenden'))]));
  const prog = h('div', { class: 'progress hidden' }, h('div', { class: 'bar' }));
  const status = h('div', { class: 'hint' }, 'Bearbeitete Fotos werden mit ihren Einstellungen entwickelt, mit EXIF, Stichwörtern, Beschreibung und Bewertung. Mehrere Fotos kommen als ZIP.');
  const go = h('button', { class: 'primary' }, ids.length > 1 ? `${ids.length} Fotos exportieren` : 'Exportieren');
  const cancel = h('button', {}, 'Abbrechen');
  let job = null, timer = 0;
  const stop = () => { clearTimeout(timer); timer = 0; };
  cancel.addEventListener('click', async () => {
    stop();
    if (job && job.state !== 'done') C.api(`/api/download/${job.id}`, { method: 'DELETE' }).catch(() => {});
    C.modal(null);
  });
  go.addEventListener('click', async () => {
    sync();
    const long = size.value === '-1' ? Math.max(0, +custom.value || 0) : +size.value;
    const s = { format: fmt.value, quality: +q.value, long, suffix: suffix.value, wmText: wm.value, wmPos: wpos.value, wmSize: +wsize.value, wmOpacity: +wop.value, stripGps: gps.checked, drafts: dr.checked };
    localStorage.setItem('darkroom-export', JSON.stringify(s));
    go.disabled = true;
    if (current) await C.saveDraft?.();
    try {
      job = await C.api('/api/download', { method: 'POST', json: {
        ids, format: s.format, quality: s.quality, long: s.long, suffix: s.suffix, stripGps: s.stripGps, drafts: current || s.drafts,
        watermark: { text: s.wmText, pos: s.wmPos, size: s.wmSize, opacity: s.wmOpacity / 100 } } });
    } catch (e) { go.disabled = false; C.toast(e.message, { error: true }); return; }
    prog.classList.remove('hidden');
    const poll = async () => {
      try { job = await C.api(`/api/download/${job.id}`); } catch (e) { status.textContent = e.message; return; }
      prog.firstChild.style.width = `${Math.round((job.done / Math.max(1, job.total)) * 100)}%`;
      status.textContent = job.state === 'done' ? `Fertig: ${job.name} (${(job.size / 1048576).toFixed(1)} MB)`
        : job.state === 'failed' ? `Fehlgeschlagen: ${job.errors.map((e) => e.error).join('; ') || 'unbekannt'}`
          : `${job.done} von ${job.total} entwickelt…`;
      if (job.errors.length && job.state === 'done') status.textContent += ` · ${job.errors.length} fehlgeschlagen`;
      if (job.state === 'done') {
        const a = C.h('a', { href: `/api/download/${job.id}/file`, download: job.name, class: 'button primary' }, 'Herunterladen');
        go.replaceWith(a); cancel.textContent = 'Schließen';
        a.click();
        return;
      }
      if (job.state === 'failed' || job.state === 'cancelled') { go.disabled = false; return; }
      timer = setTimeout(poll, 700);
    };
    poll();
  });
  sync();
  C.modal([h('div', { class: 'export-dialog settings' },
    h('h3', {}, `Exportieren · ${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'}`),
    h('div', { class: 'field' }, h('span', {}, 'Format'), fmt),
    rendered,
    h('div', { class: 'field' }, h('span', {}, 'Dateiname + '), suffix),
    prog, status,
    h('div', { class: 'actions' }, cancel, go))]);
}

// ---------------------------------------------------------------- compare view (2-4 photos)
export function compareView(ids) {
  const { h, $ } = C;
  ids = ids.slice(0, 4);
  const items = () => C.items();
  const extra = new Map();
  const item = (id) => items().find((a) => a.id === id) || extra.get(id) || extra.set(id, { id, name: '' }).get(id);
  const root = h('div', { id: 'compare', class: 'compare' });
  const grid = h('div', { class: 'cmp-grid' });
  const syncBox = h('input', { type: 'checkbox', checked: true });
  let active = 0;
  const view = { z: 1, cx: 0.5, cy: 0.5 };
  const panes = [];
  const close = () => {
    root.remove(); document.removeEventListener('keydown', onKey, true); window.removeEventListener('resize', layoutAll);
  };
  const head = h('div', { class: 'cmp-head' },
    h('b', {}, 'Vergleichen'),
    h('span', { class: 'muted cmp-hint' }, '1–5 Sterne · P Favorit · X ablehnen · ←/→ wählen · Doppelklick zoomt'),
    h('span', { class: 'grow' }),
    h('label', { class: 'check' }, syncBox, h('span', {}, 'Zoom koppeln')),
    h('button', { class: 'small', onclick: () => { const id = panes[active]?.id; close(); if (id) C.openEdit(id); } }, 'Bearbeiten'),
    h('button', { class: 'small primary', onclick: close }, 'Fertig'));
  root.append(head, grid);

  function placeAll(src) {
    for (const p of panes) {
      if (syncBox.checked && p !== src) Object.assign(p.v, src ? src.v : view);
      place(p);
    }
  }
  function place(p) {
    const { img, vp } = p;
    if (!img.naturalWidth) return;
    const W = vp.clientWidth, H = vp.clientHeight, iw = img.naturalWidth, ih = img.naturalHeight;
    const s = Math.min(W / iw, H / ih) * p.v.z;
    const half = (L, n) => (n * s <= L ? [0.5, 0.5] : [L / (2 * n * s), 1 - L / (2 * n * s)]);
    const [ax, bx] = half(W, iw), [ay, by] = half(H, ih);
    p.v.cx = Math.min(bx, Math.max(ax, p.v.cx));
    p.v.cy = Math.min(by, Math.max(ay, p.v.cy));
    img.style.transform = `translate(${W / 2 - p.v.cx * iw * s}px, ${H / 2 - p.v.cy * ih * s}px) scale(${s})`;
    p.zl.textContent = p.v.z > 1.01 ? `${Math.round(p.v.z * 100)} %` : '';
  }
  function layoutAll() { panes.forEach(place); }
  function zoomAt(p, z, ex, ey) {
    const { img, vp } = p;
    const r = vp.getBoundingClientRect();
    const W = r.width, H = r.height, iw = img.naturalWidth, ih = img.naturalHeight;
    if (!iw) return;
    const s0 = Math.min(W / iw, H / ih) * p.v.z;
    // image point under the pointer stays put
    const ux = p.v.cx + (ex - r.left - W / 2) / (iw * s0), uy = p.v.cy + (ey - r.top - H / 2) / (ih * s0);
    p.v.z = Math.min(8, Math.max(1, z));
    const s1 = Math.min(W / iw, H / ih) * p.v.z;
    p.v.cx = ux - (ex - r.left - W / 2) / (iw * s1);
    p.v.cy = uy - (ey - r.top - H / 2) / (ih * s1);
    place(p); placeAll(p);
  }
  function setActive(i) {
    active = (i + panes.length) % panes.length;
    panes.forEach((p, j) => p.el.classList.toggle('active', j === active));
  }
  function info(p) {
    const a = item(p.id);
    p.meta.innerHTML = '';
    const stars = h('span', { class: 'cmp-stars' });
    for (let i = 1; i <= 5; i++) {
      stars.append(h('button', { class: 'star' + (a.rating >= i ? ' on' : ''), title: `${i} Sterne`, onclick: (e) => { e.stopPropagation(); rate(p, { rating: a.rating === i ? null : i }); } }, '★'));
    }
    p.meta.append(
      h('span', { class: 'cmp-name', title: a.name }, a.name || ''), stars,
      h('button', { class: 'flag fav' + (a.favorite ? ' on' : ''), title: 'Favorit (P)', onclick: (e) => { e.stopPropagation(); rate(p, { favorite: !a.favorite }); } }, '♥'),
      h('button', { class: 'flag rej' + (a.rating === -1 ? ' on' : ''), title: 'Ablehnen (X)', onclick: (e) => { e.stopPropagation(); rate(p, { rating: a.rating === -1 ? null : -1 }); } }, '✕'),
      ...(panes.length > 2 ? [h('button', { class: 'flag', title: 'Aus dem Vergleich nehmen', onclick: (e) => { e.stopPropagation(); removePane(p); } }, '⊖')] : []));
    p.el.classList.toggle('rejected', a.rating === -1);
  }
  async function rate(p, patch) {
    await C.setFlags([p.id], patch);
    if (!items().some((x) => x.id === p.id)) Object.assign(item(p.id), patch);
    info(p);
  }
  function removePane(p) {
    const i = panes.indexOf(p);
    panes.splice(i, 1); p.el.remove();
    grid.dataset.n = String(panes.length);
    panes.forEach(info);
    setActive(Math.min(active, panes.length - 1));
    requestAnimationFrame(layoutAll);
  }
  for (const id of ids) {
    const img = h('img', { src: `/api/thumb/${id}?size=preview`, alt: '', draggable: 'false' });
    const vp = h('div', { class: 'cmp-vp' }, img);
    const zl = h('span', { class: 'cmp-zoom' });
    const meta = h('div', { class: 'cmp-meta' });
    const el = h('div', { class: 'cmp-pane' }, vp, zl, meta);
    const p = { id, img, vp, el, meta, zl, v: { ...view } };
    img.addEventListener('load', () => place(p));
    const ptr = new Map();
    let pinch = null;
    vp.addEventListener('pointerdown', (e) => {
      setActive(panes.indexOf(p));
      vp.setPointerCapture(e.pointerId);
      ptr.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (ptr.size === 2) {
        const [a, b] = [...ptr.values()];
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), z: p.v.z };
      }
    });
    vp.addEventListener('pointermove', (e) => {
      const last = ptr.get(e.pointerId);
      if (!last) return;
      const cur = { x: e.clientX, y: e.clientY };
      ptr.set(e.pointerId, cur);
      if (ptr.size === 2 && pinch) {
        const [a, b] = [...ptr.values()];
        zoomAt(p, pinch.z * Math.hypot(a.x - b.x, a.y - b.y) / Math.max(1, pinch.d), (a.x + b.x) / 2, (a.y + b.y) / 2);
        return;
      }
      const W = vp.clientWidth, H = vp.clientHeight;
      const s = Math.min(W / img.naturalWidth, H / img.naturalHeight) * p.v.z;
      p.v.cx -= (cur.x - last.x) / (img.naturalWidth * s);
      p.v.cy -= (cur.y - last.y) / (img.naturalHeight * s);
      place(p); placeAll(p);
    });
    const up = (e) => { ptr.delete(e.pointerId); if (ptr.size < 2) pinch = null; };
    vp.addEventListener('pointerup', up);
    vp.addEventListener('pointercancel', up);
    vp.addEventListener('wheel', (e) => { e.preventDefault(); zoomAt(p, p.v.z * Math.exp(-e.deltaY * 0.0025), e.clientX, e.clientY); }, { passive: false });
    vp.addEventListener('dblclick', (e) => zoomAt(p, p.v.z > 1.05 ? 1 : 3, e.clientX, e.clientY));
    panes.push(p); grid.append(el); info(p);
  }
  grid.dataset.n = String(panes.length);
  syncBox.addEventListener('change', () => { if (syncBox.checked) placeAll(panes[active]); });
  function onKey(e) {
    if (e.target.closest?.('input, textarea, select') && e.target !== syncBox) return;
    const p = panes[active];
    const k = e.key;
    let used = true;
    if (k === 'Escape') close();
    else if (k === 'ArrowRight' || k === 'Tab') setActive(active + (e.shiftKey ? -1 : 1));
    else if (k === 'ArrowLeft') setActive(active - 1);
    else if (k === 'Enter') { close(); C.openEdit(p.id); }
    else if (/^[0-5]$/.test(k)) rate(p, { rating: +k || null });
    else if (k.toLowerCase() === 'p') rate(p, { favorite: !item(p.id).favorite });
    else if (k.toLowerCase() === 'x') rate(p, { rating: item(p.id).rating === -1 ? null : -1 });
    else if (k.toLowerCase() === 'u') rate(p, { rating: null });
    else if (k === 'z' || k === ' ') { zoomAt(p, p.v.z > 1.05 ? 1 : 3, p.vp.getBoundingClientRect().left + p.vp.clientWidth / 2, p.vp.getBoundingClientRect().top + p.vp.clientHeight / 2); }
    else used = false;
    if (used) { e.preventDefault(); e.stopPropagation(); }
  }
  document.addEventListener('keydown', onKey, true);
  window.addEventListener('resize', layoutAll);
  document.body.append(root);
  setActive(0);
  requestAnimationFrame(layoutAll);
  return { close, panes };
}

// ---------------------------------------------------------------- photo merge (HDR / panorama) -> new DNG in Immich
export function mergeDialog(ids) {
  const { h } = C;
  let kind = ids.length <= 5 ? 'hdr' : 'pano';
  const radio = (v, label, sub) => {
    const r = h('input', { type: 'radio', name: 'merge-kind', value: v, checked: kind === v });
    r.addEventListener('change', () => { kind = v; sync(); });
    return h('label', { class: 'check' }, r, h('span', {}, h('b', {}, label), h('br'), h('span', { class: 'muted' }, sub)));
  };
  const chk = (label, on) => { const i = h('input', { type: 'checkbox', checked: on }); return [i, h('label', { class: 'check' }, i, h('span', {}, label))]; };
  const [align, alignL] = chk('Automatisch ausrichten (aus der Hand fotografiert)', true);
  const ghost = h('select', {}, ...[['0', 'Aus'], ['1', 'Niedrig'], ['2', 'Mittel'], ['3', 'Hoch']].map(([v, t]) => h('option', { value: v }, t)));
  const [hStack, hStackL] = chk('Mit den Ausgangsfotos stapeln', true);
  const [hLens, hLensL] = chk('Objektivprofil vorher anwenden', false);
  const [hAuto, hAutoL] = chk('Auto-Tonwert beim ersten Öffnen', true);
  const [pAuto, pAutoL] = chk('Auto-Tonwert beim ersten Öffnen', false);
  const proj = h('select', {}, ...[['spherical', 'Kugel (für weite Panoramen)'], ['cylindrical', 'Zylinder'], ['perspective', 'Perspektivisch (gerade Linien, wenige Fotos)']].map(([v, t]) => h('option', { value: v }, t)));
  const [crop, cropL] = chk('Automatisch zuschneiden (keine leeren Ränder)', true);
  const [pLens, pLensL] = chk('Objektivprofil vorher anwenden (empfohlen)', true);
  const [pStack, pStackL] = chk('Mit den Ausgangsfotos stapeln', false);
  const hdrBox = h('div', { class: 'merge-opts' }, alignL, h('div', { class: 'field' }, h('span', {}, 'Geisterbilder'), ghost), hAutoL, hLensL, hStackL);
  const panoBox = h('div', { class: 'merge-opts' }, h('div', { class: 'field' }, h('span', {}, 'Projektion'), proj), cropL, pLensL, pAutoL, pStackL);
  const prog = h('div', { class: 'progress hidden' }, h('div', { class: 'bar' }));
  const status = h('div', { class: 'hint' }, 'Das Ergebnis wird als neues DNG in Immich gespeichert und lässt sich wie ein RAW entwickeln. Die Ausgangsfotos bleiben unverändert.');
  const go = h('button', { class: 'primary' }, 'Zusammenfügen');
  const close = h('button', {}, 'Abbrechen');
  let timer = 0;
  close.addEventListener('click', () => { clearTimeout(timer); C.modal(null); });
  function sync() {
    hdrBox.classList.toggle('hidden', kind !== 'hdr');
    panoBox.classList.toggle('hidden', kind !== 'pano');
    go.disabled = kind === 'hdr' && ids.length > 9;
  }
  go.addEventListener('click', async () => {
    const options = kind === 'hdr'
      ? { align: align.checked, deghost: +ghost.value, stack: hStack.checked, lens: hLens.checked, autoTone: hAuto.checked }
      : { projection: proj.value, autoCrop: crop.checked, lens: pLens.checked, stack: pStack.checked, autoTone: pAuto.checked };
    go.disabled = true;
    [...hdrBox.querySelectorAll('input,select'), ...panoBox.querySelectorAll('input,select')].forEach((x) => { x.disabled = true; });
    let job;
    try { job = await C.api('/api/merge', { method: 'POST', json: { kind, ids, options } }); } catch (e) { go.disabled = false; C.toast(e.message, { error: true }); return; }
    prog.classList.remove('hidden');
    close.textContent = 'Im Hintergrund weiter';
    const poll = async () => {
      try { job = await C.api(`/api/merge/${job.id}`); } catch (e) { status.textContent = e.message; return; }
      prog.firstChild.style.width = `${Math.round(job.progress * 100)}%`;
      status.textContent = job.state === 'failed' ? `Fehlgeschlagen: ${job.error}` : job.step;
      if (job.state === 'done') {
        prog.firstChild.style.width = '100%';
        status.textContent = `Fertig: ${job.name} ist in Immich.`;
        close.textContent = 'Schließen';
        const open = h('button', { class: 'primary' }, 'Öffnen');
        open.addEventListener('click', () => { C.modal(null); C.openEdit(job.newId); });
        go.replaceWith(open);
        C.reload?.();
        return;
      }
      if (job.state === 'failed') { close.textContent = 'Schließen'; return; }
      timer = setTimeout(poll, 800);
    };
    poll();
  });
  sync();
  C.modal([h('div', { class: 'merge-dialog settings' },
    h('h3', {}, `Zusammenfügen · ${ids.length} Fotos`),
    h('div', { class: 'save-mode' },
      radio('hdr', 'HDR', 'Belichtungsreihe zu einem Bild mit großem Dynamikumfang'),
      radio('pano', 'Panorama', 'Überlappende Fotos zu einem Panorama')),
    hdrBox, panoBox, prog, status,
    h('div', { class: 'actions' }, close, go))]);
}

// ---------------------------------------------------------------- AI denoise -> "…-Enhanced-NR.dng" per photo
export async function denoiseDialog(ids, { current = false } = {}) {
  const { h } = C;
  let inf;
  try { inf = await C.api('/api/denoise'); } catch (e) { C.toast(e.message, { error: true }); return; }
  const amt = h('input', { type: 'range', min: 0, max: 100, value: +(localStorage.getItem('darkroom-nr') || 50) });
  const al = h('span', { class: 'num' }, amt.value);
  amt.addEventListener('input', () => { al.textContent = amt.value; });
  const st = h('input', { type: 'checkbox', checked: true });
  const prog = h('div', { class: 'progress hidden' }, h('div', { class: 'bar' }));
  const dev = inf.device === 'gpu' ? 'Grafikkarte (CUDA)' : 'Prozessor (CPU – kann pro Foto einige Minuten dauern)';
  const status = h('div', { class: 'hint' }, inf.available
    ? `Erzeugt pro Foto ein neues DNG „…-Enhanced-NR.dng“ in Immich, das wie ein RAW weiterbearbeitet wird (Einstellungen werden übernommen). Rechnet auf: ${dev}.`
    : `Nicht verfügbar: ${inf.reason}`);
  const go = h('button', { class: 'primary', disabled: !inf.available }, ids.length > 1 ? `${ids.length} Fotos entrauschen` : 'Entrauschen');
  const close = h('button', {}, 'Abbrechen');
  let timer = 0;
  close.addEventListener('click', () => { clearTimeout(timer); C.modal(null); });
  go.addEventListener('click', async () => {
    localStorage.setItem('darkroom-nr', amt.value);
    go.disabled = true; amt.disabled = true; st.disabled = true;
    if (current) await C.saveDraft?.(); // settings carried over to the new file
    let job;
    try { job = await C.api('/api/denoise', { method: 'POST', json: { ids, strength: +amt.value, stack: st.checked } }); } catch (e) { go.disabled = false; C.toast(e.message, { error: true }); return; }
    prog.classList.remove('hidden');
    close.textContent = 'Im Hintergrund weiter';
    const poll = async () => {
      try { job = await C.api(`/api/merge/${job.id}`); } catch (e) { status.textContent = e.message; return; }
      prog.firstChild.style.width = `${Math.round(job.progress * 100)}%`;
      status.textContent = job.state === 'failed' ? `Fehlgeschlagen: ${job.error}` : `${job.step}${job.device === 'gpu' ? ' (GPU)' : job.device === 'cpu' ? (job.fellBack ? ' (CPU – GPU-Speicher reichte nicht)' : ' (CPU)') : ''}`;
      if (job.state === 'done') {
        prog.firstChild.style.width = '100%';
        status.textContent = job.total > 1 ? `Fertig: ${job.total} Fotos entrauscht.` : `Fertig: ${job.name} ist in Immich.`;
        close.textContent = 'Schließen';
        const open = h('button', { class: 'primary' }, 'Öffnen');
        open.addEventListener('click', () => { C.modal(null); C.openEdit(job.newIds[0]); });
        go.replaceWith(open);
        C.reload?.();
        return;
      }
      if (job.state === 'failed') { close.textContent = 'Schließen'; return; }
      timer = setTimeout(poll, 1000);
    };
    poll();
  });
  C.modal([h('div', { class: 'merge-dialog settings' },
    h('h3', {}, `KI-Entrauschen · ${ids.length} ${ids.length === 1 ? 'Foto' : 'Fotos'}`),
    h('div', { class: 'field' }, h('span', {}, 'Stärke'), amt, al),
    h('label', { class: 'check' }, st, h('span', {}, 'Mit dem Original stapeln')),
    prog, status,
    h('div', { class: 'actions' }, close, go))]);
}
