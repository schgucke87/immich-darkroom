// "Aufräumen" view.  Each tool registers itself in TOOLS; more can be
// added later (same pattern: id, title, render(container)).

export function fmtBytes(n) {
  if (n == null) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toLocaleString('de-DE', { maximumFractionDigits: i >= 3 ? 2 : 1 })} ${u[i]}`;
}
const fmtDate = (s) => (s ? new Date(s).toLocaleDateString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit' }) : '');

export function initTools(ctx) {
  const { $, h, api, toast, modal } = ctx;

  // ------------------------------------------------------------------ tool: originals with edits
  const cleanupTool = {
    id: 'originals',
    title: 'Originale mit Bearbeitung',
    state: { data: null, selected: new Set(), rawOnly: true, loading: false },

    async load(refresh) {
      const st = this.state;
      st.loading = true;
      this.render();
      try {
        st.data = await api(`/api/cleanup${refresh ? '?refresh=1' : ''}`);
        const valid = new Set(st.data.items.map((it) => it.original.id));
        st.selected = new Set([...st.selected].filter((id) => valid.has(id)));
      } catch (e) {
        toast('Scan fehlgeschlagen: ' + e.message, { error: true });
      } finally {
        st.loading = false;
        this.render();
      }
    },

    visible() {
      const st = this.state;
      return (st.data?.items || []).filter((it) => !st.rawOnly || it.original.raw);
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state;
      const items = this.visible();
      const selectable = items.filter((it) => !it.original.external);
      const sel = items.filter((it) => st.selected.has(it.original.id));
      const selBytes = sel.reduce((a, it) => a + (it.original.size || 0), 0);
      const allBytes = selectable.reduce((a, it) => a + (it.original.size || 0), 0);
      el.innerHTML = '';

      const head = h('div', { class: 'tool-head' },
        h('h2', {}, this.title),
        h('p', { class: 'muted' },
          'Originale, zu denen eine mit Darkroom gespeicherte Bearbeitung existiert. Ausgewählte Originale wandern in den ',
          h('b', {}, 'Immich-Papierkorb'),
          '. Speicherplatz wird erst frei, wenn der Papierkorb geleert ist (Immich: standardmäßig nach 30 Tagen). ',
          'Danach lassen sich diese Fotos nicht mehr nachbearbeiten – die Bearbeitung bleibt als normales Foto erhalten.'));

      const rawCb = h('input', { type: 'checkbox', checked: st.rawOnly });
      rawCb.addEventListener('change', () => { st.rawOnly = rawCb.checked; this.render(); });
      const scanBtn = h('button', { disabled: st.loading }, st.loading ? 'Suche läuft…' : 'Neu scannen');
      scanBtn.addEventListener('click', () => this.load(true));
      const allCb = h('input', { type: 'checkbox', title: 'Alle auswählen' });
      allCb.checked = selectable.length > 0 && selectable.every((it) => st.selected.has(it.original.id));
      allCb.indeterminate = !allCb.checked && selectable.some((it) => st.selected.has(it.original.id));
      allCb.addEventListener('change', () => {
        selectable.forEach((it) => (allCb.checked ? st.selected.add(it.original.id) : st.selected.delete(it.original.id)));
        this.render();
      });
      const trashBtn = h('button', { class: 'danger', disabled: !sel.length || st.loading }, `${sel.length} in den Papierkorb`);
      trashBtn.addEventListener('click', () => this.confirmTrash(sel, selBytes));

      const bar = h('div', { class: 'tool-bar' },
        scanBtn,
        h('label', { class: 'row gap' }, rawCb, 'Nur RAW-Originale'),
        h('span', { class: 'grow' }),
        h('span', { class: 'muted' }, `${items.length} Fotos · ${fmtBytes(allBytes)} · ausgewählt: `, h('b', {}, `${sel.length} (${fmtBytes(selBytes)})`)),
        trashBtn);

      const list = h('div', { class: 'pair-list' });
      if (st.loading && !st.data) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Suche nach Bearbeitungen…'));
      else if (!items.length) list.append(h('div', { class: 'empty' }, st.data ? 'Keine passenden Originale gefunden.' : ''));
      else {
        list.append(h('div', { class: 'pair head' }, allCb, h('span', {}, 'Original'), h('span', {}, ''), h('span', {}, 'Bearbeitung'), h('span', {}, '')));
        for (const it of items) list.append(this.row(it));
      }
      if (st.data?.scannedAt) {
        list.append(h('div', { class: 'muted small-text', style: 'padding:10px 4px' },
          `Stand: ${new Date(st.data.scannedAt * 1000).toLocaleString('de-DE')}`));
      }
      el.append(head, bar, list);
    },

    row(it) {
      const st = this.state;
      const o = it.original, e = it.edit;
      const cb = h('input', { type: 'checkbox', disabled: o.external, checked: st.selected.has(o.id) });
      cb.addEventListener('change', () => { cb.checked ? st.selected.add(o.id) : st.selected.delete(o.id); this.render(); });
      const thumb = (a) => h('img', { src: `/api/thumb/${a.id}`, loading: 'lazy', alt: '' });
      const row = h('div', { class: 'pair' + (st.selected.has(o.id) ? ' selected' : '') },
        cb,
        h('div', { class: 'pa' }, thumb(o), h('div', {},
          h('div', { class: 'name' }, o.name, o.raw ? h('span', { class: 'tag raw' }, 'RAW') : null),
          h('div', { class: 'muted' }, `${fmtDate(o.date)} · ${fmtBytes(o.size)}`),
          o.external ? h('div', { class: 'warn' }, 'Externe Bibliothek – Löschen gibt keinen Speicher frei') : null)),
        h('span', { class: 'arrow' }, '→'),
        h('div', { class: 'pa' }, thumb(e), h('div', {},
          h('div', { class: 'name' }, e.name),
          h('div', { class: 'muted' }, `gespeichert ${fmtDate(it.savedAt)} · ${fmtBytes(e.size)}${it.editCount > 1 ? ` · ${it.editCount} Versionen` : ''}`))),
        h('a', { href: `#/edit/${o.id}`, class: 'open', title: 'In Darkroom öffnen' }, 'Öffnen'));
      row.addEventListener('click', (ev) => {
        if (ev.target.closest('a, input') || o.external) return;
        cb.checked = !cb.checked; cb.dispatchEvent(new Event('change'));
      });
      return row;
    },

    confirmTrash(sel, bytes) {
      const go = h('button', { class: 'danger' }, `${sel.length} Originale in den Papierkorb`);
      const cancel = h('button', { onclick: () => modal(null) }, 'Abbrechen');
      const status = h('div', { class: 'hint' });
      go.addEventListener('click', async () => {
        go.disabled = true; cancel.disabled = true;
        status.innerHTML = '<span class="spinner"></span> Wird geprüft und verschoben…';
        try {
          const res = await api('/api/cleanup/trash', { method: 'POST', json: { ids: sel.map((it) => it.original.id) } });
          res.trashed.forEach((id) => this.state.selected.delete(id));
          modal(null);
          toast(`${res.trashed.length} Originale (${fmtBytes(res.bytes)}) in den Immich-Papierkorb verschoben.` +
            (res.skipped.length ? ` ${res.skipped.length} übersprungen (Bearbeitung fehlt oder geändert).` : ''), { ms: 8000 });
          await this.load(false);
        } catch (e) {
          status.textContent = 'Fehler: ' + e.message;
          go.disabled = false; cancel.disabled = false;
        }
      });
      modal([
        h('h3', {}, 'Originale in den Papierkorb verschieben?'),
        h('p', {}, `${sel.length} Originale, zusammen ${fmtBytes(bytes)}.`),
        h('ul', { class: 'hint' },
          h('li', {}, 'Die bearbeiteten Versionen bleiben erhalten.'),
          h('li', {}, 'Die Darkroom-Einstellungen hängen am Original – danach ist kein Nachbearbeiten mehr möglich.'),
          h('li', {}, 'Bis der Immich-Papierkorb geleert wird, kannst du die Originale in Immich wiederherstellen.')),
        h('p', { class: 'hint' }, 'Vor dem Verschieben prüft Darkroom bei jedem Foto noch einmal, ob die Bearbeitung in Immich existiert.'),
        status,
        h('div', { class: 'actions' }, cancel, go),
      ]);
    },
  };

  const TOOLS = [cleanupTool];

  // ------------------------------------------------------------------ view shell
  let current = null;
  function open(id) {
    const tool = TOOLS.find((t) => t.id === id) || TOOLS[0];
    const nav = $('#tool-nav');
    nav.innerHTML = '';
    for (const t of TOOLS) {
      const li = h('li', { class: t === tool ? 'active' : '' }, t.title);
      li.addEventListener('click', () => { location.hash = `#/tools/${t.id}`; });
      nav.append(li);
    }
    const main = $('#tool-main');
    if (current !== tool) {
      main.innerHTML = '';
      tool.el = h('div', { class: 'tool' });
      main.append(tool.el);
      current = tool;
      if (tool.state.data) tool.render(); else tool.load(false);
    }
  }
  return { open };
}
