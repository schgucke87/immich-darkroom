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

  // ------------------------------------------------------------------ tool: geotagging from Dawarich
  const ZONES = ['Europe/Berlin', 'Europe/Vienna', 'Europe/Zurich', 'Europe/London', 'Europe/Lisbon', 'Europe/Madrid', 'Europe/Rome',
    'Europe/Athens', 'Europe/Istanbul', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
    'Asia/Dubai', 'Asia/Bangkok', 'Asia/Tokyo', 'Australia/Sydney', 'UTC'];
  const isoDay = (d) => d.toISOString().slice(0, 10);
  const geoTool = {
    id: 'geotag',
    title: 'Geotagging (Dawarich)',
    state: { data: null, info: null, selected: new Set(), loading: false, start: isoDay(new Date(Date.now() - 30 * 864e5)), end: isoDay(new Date()) },

    async load() {
      const st = this.state;
      try { st.info = await api('/api/geotag?check=1'); } catch (e) { toast('Geotagging: ' + e.message, { error: true }); }
      st.data = st.data || { matches: null };
      this.render();
    },

    async scan() {
      const st = this.state;
      st.loading = true; this.render();
      try {
        const end = new Date(st.end); end.setDate(end.getDate() + 1);
        st.data = await api('/api/geotag/scan', { method: 'POST', json: { start: new Date(st.start).toISOString(), end: end.toISOString() } });
        st.selected = new Set(st.data.matches.map((m) => m.id));
      } catch (e) {
        toast('Suche fehlgeschlagen: ' + e.message, { error: true, ms: 8000 });
      } finally { st.loading = false; this.render(); }
    },

    async apply() {
      const st = this.state;
      const items = st.data.matches.filter((m) => st.selected.has(m.id));
      if (!items.length) return;
      st.loading = true; this.render();
      try {
        const res = await api('/api/geotag/apply', { method: 'POST', json: { items } });
        const ok = new Set(res.tagged);
        st.data.matches = st.data.matches.filter((m) => !ok.has(m.id));
        st.selected = new Set([...st.selected].filter((id) => !ok.has(id)));
        toast(`${res.tagged.length} ${res.tagged.length === 1 ? 'Foto' : 'Fotos'} mit Standort versehen.` + (res.failed.length ? ` ${res.failed.length} fehlgeschlagen: ${res.failed[0].error}` : ''), { error: !!res.failed.length, ms: 7000 });
      } catch (e) {
        toast('Fehler: ' + e.message, { error: true });
      } finally { st.loading = false; this.render(); }
    },

    async saveSettings(patch) {
      try { this.state.info = { ...this.state.info, ...(await api('/api/geotag/settings', { method: 'PUT', json: patch })) }; }
      catch (e) { toast(e.message, { error: true }); }
      this.render();
    },

    render() {
      const el = this.el;
      if (!el) return;
      const st = this.state, info = st.info;
      el.innerHTML = '';
      el.append(h('div', { class: 'tool-head' }, h('h2', {}, this.title),
        h('p', { class: 'muted' }, 'Fotos ohne Standort bekommen die Position, die dein Dawarich-Server zur Aufnahmezeit aufgezeichnet hat. ',
          'Der Standort wird in Immich gespeichert (Karte, Orte, Suche); die Originaldatei bleibt unverändert. Fotos, die schon einen Standort haben, werden nie verändert.')));
      if (!info) { el.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Lädt…')); return; }
      if (!info.configured) {
        el.append(h('div', { class: 'geo-box' },
          h('b', {}, 'Dawarich ist noch nicht eingerichtet.'),
          h('p', {}, 'Im Container zwei Variablen setzen und neu starten:'),
          h('pre', {}, 'DAWARICH_URL=http://<dawarich-host>:3000\nDAWARICH_API_KEY=<API-Key aus Dawarich → Konto/Einstellungen>')));
        return;
      }
      const s = info.settings;
      const dw = info.dawarich;
      el.append(h('div', { class: 'geo-status ' + (dw?.ok ? 'ok' : 'err') },
        dw?.ok ? `✓ Verbunden mit ${info.url}` + (dw.lastPoint ? ` · letzter Punkt ${new Date(dw.lastPoint * 1000).toLocaleString('de-DE')}` : '') : `✗ ${dw?.error || 'Keine Verbindung'} (${info.url})`));

      // settings
      const tol = h('input', { type: 'number', min: 1, max: 720, value: s.tolerance, style: 'width:70px' });
      const tz = h('input', { type: 'text', value: s.timezone, list: 'tz-list', style: 'width:170px' });
      const acc = h('input', { type: 'number', min: 0, step: 10, value: s.maxAccuracy || 0, style: 'width:80px' });
      const auto = h('input', { type: 'checkbox', checked: s.auto });
      const iv = h('input', { type: 'number', min: 1, max: 168, value: s.interval, style: 'width:60px' });
      tol.addEventListener('change', () => this.saveSettings({ tolerance: +tol.value }));
      tz.addEventListener('change', () => this.saveSettings({ timezone: tz.value.trim() }));
      acc.addEventListener('change', () => this.saveSettings({ maxAccuracy: +acc.value }));
      auto.addEventListener('change', () => this.saveSettings({ auto: auto.checked }));
      iv.addEventListener('change', () => this.saveSettings({ interval: +iv.value }));
      const runBtn = h('button', { class: 'small', disabled: info.running }, info.running ? 'Läuft…' : 'Jetzt ausführen');
      runBtn.addEventListener('click', async () => {
        runBtn.disabled = true; runBtn.textContent = 'Läuft…';
        try { const r = await api('/api/geotag/run', { method: 'POST' }); st.info = { ...st.info, ...r }; toast(r.result?.error ? 'Fehler: ' + r.result.error : `Automatik: ${r.result.tagged} von ${r.result.checked} neuen Fotos ohne Standort getaggt.`, { error: !!r.result?.error, ms: 7000 }); }
        catch (e) { toast(e.message, { error: true }); }
        this.render();
      });
      const lr = info.lastResult;
      const last = info.lastRun ? `Letzter Lauf ${new Date(info.lastRun * 1000).toLocaleString('de-DE')}: ` + (lr?.error ? `Fehler – ${lr.error}` : `${lr.checked} neue Fotos ohne Standort, ${lr.tagged} getaggt, ${lr.unmatched} ohne passenden Punkt`) : 'Noch nicht gelaufen.';
      el.append(h('div', { class: 'geo-settings' },
        h('datalist', { id: 'tz-list' }, ...ZONES.map((z) => h('option', { value: z }))),
        h('label', {}, h('span', {}, 'Max. Zeitabstand zum nächsten Dawarich-Punkt'), h('span', {}, tol, ' Minuten')),
        h('label', {}, h('span', {}, 'Zeitzone für Fotos ohne Zeitzonen-Angabe (viele Kameras)'), tz),
        h('label', {}, h('span', {}, 'Ungenaue Punkte ignorieren ab (0 = alle verwenden)'), h('span', {}, acc, ' m')),
        h('label', { class: 'check' }, auto, h('span', {}, h('b', {}, 'Automatisch: neue Fotos ohne Standort taggen'), h('br'),
          h('span', { class: 'muted' }, 'Alle ', iv, ' Stunden werden neu hochgeladene Fotos geprüft und – wenn Dawarich einen passenden Punkt hat – getaggt.'))),
        h('div', { class: 'row gap' }, runBtn, h('span', { class: 'muted small-text' }, last))));

      // manual scan
      const from = h('input', { type: 'date', value: st.start });
      const to = h('input', { type: 'date', value: st.end });
      from.addEventListener('change', () => { st.start = from.value; });
      to.addEventListener('change', () => { st.end = to.value; });
      const scanBtn = h('button', { class: 'primary', disabled: st.loading }, st.loading ? 'Sucht…' : 'Fotos ohne Standort suchen');
      scanBtn.addEventListener('click', () => this.scan());
      const ms = st.data?.matches;
      const sel = (ms || []).filter((m) => st.selected.has(m.id));
      const applyBtn = h('button', { class: 'primary', disabled: !sel.length || st.loading }, `${sel.length} Standorte übernehmen`);
      applyBtn.addEventListener('click', () => this.apply());
      el.append(h('h3', { class: 'geo-h' }, 'Von Hand'),
        h('div', { class: 'tool-bar' }, h('span', {}, 'Aufgenommen von'), from, h('span', {}, 'bis'), to, scanBtn, h('span', { class: 'grow' }), ms ? applyBtn : null));
      const list = h('div', { class: 'geo-list' });
      if (st.loading && !ms) list.append(h('div', { class: 'empty' }, h('span', { class: 'spinner' }), ' Suche…'));
      else if (ms) {
        list.append(h('div', { class: 'muted', style: 'padding:8px 2px' }, `${st.data.withoutLocation} Fotos ohne Standort im Zeitraum · ${ms.length} mit passendem Dawarich-Punkt · ${st.data.unmatched} ohne`));
        if (ms.length) {
          const all = h('input', { type: 'checkbox', checked: sel.length === ms.length });
          all.addEventListener('change', () => { st.selected = new Set(all.checked ? ms.map((m) => m.id) : []); this.render(); });
          list.append(h('div', { class: 'geo-row head' }, all, h('span', {}, ''), h('span', {}, 'Foto'), h('span', {}, 'Aufnahme'), h('span', {}, 'Standort')));
        }
        for (const m of ms) {
          const cb = h('input', { type: 'checkbox', checked: st.selected.has(m.id) });
          cb.addEventListener('change', () => { cb.checked ? st.selected.add(m.id) : st.selected.delete(m.id); this.render(); });
          const mins = Math.round(m.dt / 60);
          list.append(h('div', { class: 'geo-row' }, cb,
            h('img', { src: `/api/thumb/${m.id}`, loading: 'lazy', alt: '' }),
            h('div', {}, h('div', { class: 'name' }, m.name), h('div', { class: 'muted small-text' }, m.type === 'VIDEO' ? 'Video' : 'Foto')),
            h('div', {}, new Date(m.taken).toLocaleString('de-DE'), h('div', { class: 'muted small-text' }, m.zone)),
            h('div', {}, h('a', { href: `https://www.openstreetmap.org/?mlat=${m.lat}&mlon=${m.lon}#map=16/${m.lat}/${m.lon}`, target: '_blank', rel: 'noopener' }, `${m.lat.toFixed(5)}, ${m.lon.toFixed(5)}`),
              h('div', { class: 'muted small-text' }, `${m.method} · ${mins < 1 ? '< 1 min' : mins + ' min'} Abstand`))));
        }
      }
      el.append(list);
    },
  };

  const TOOLS = [cleanupTool, geoTool];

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
      if (tool.state.data && tool.id !== 'geotag') tool.render(); else tool.load(false);
    }
  }
  return { open };
}
