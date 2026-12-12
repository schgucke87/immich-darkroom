// Library timeline view (grouped by day) and "Vor … Jahren" memories.
// Usage: node tests/timeline.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };

async function run(viewport, mobile) {
  const ctx = await browser.newContext(mobile ? { viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  // mock photos are from 1-3 May 2023: "today" is 2 May 2026 -> "Vor 3 Jahren"
  await page.clock.setFixedTime(new Date('2026-05-02T10:00:00'));
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell');
  ok(!!(await page.$('#grid.timeline .day')), 'timeline is the default view');
  // memories
  await page.waitForSelector('#memories:not(.hidden) .mem-card');
  const mem = await page.$$eval('.mem-card', (cs) => cs.map((c) => c.textContent));
  ok(mem.length === 1 && mem[0].includes('Vor 3 Jahren') && mem[0].includes('2023 · 1 Foto'), 'memory card: ' + JSON.stringify(mem));
  // collapse / expand, remembered
  await page.click('.mem-head');
  ok(await page.$eval('#memories', (m) => m.classList.contains('collapsed') && getComputedStyle(m.querySelector('.mem-row')).display === 'none'), 'memories collapse');
  await page.reload();
  await page.waitForSelector('#memories:not(.hidden)');
  ok(await page.$eval('#memories', (m) => m.classList.contains('collapsed')), 'collapsed state remembered');
  await page.click('.mem-head');
  ok(!(await page.$eval('#memories', (m) => m.classList.contains('collapsed'))), 'expand again');
  await page.waitForSelector('#grid.timeline .day');
  const days = await page.$$eval('#grid .day', (ds) => ds.map((d) => [d.dataset.day, d.querySelector('.day-head').textContent, d.querySelectorAll('.cell').length]));
  ok(days.length === 3 && days[0][0] === '2023-05-03' && days[0][1].includes('3. Mai 2023'), 'grouped by day, newest first: ' + JSON.stringify(days));
  const months = await page.$$eval('#grid .month-head', (m) => m.map((x) => x.textContent));
  ok(months.length === 1 && months[0] === 'Mai 2023', 'month heading: ' + months);
  // cells keep the photo's aspect ratio (from the thumbnail)
  await page.waitForFunction(() => [...document.querySelectorAll('#grid .cell img')].every((i) => i.complete));
  await page.waitForTimeout(200);
  const shapes = await page.$$eval('#grid .cell', (cs) => cs.map((c) => { const r = c.getBoundingClientRect(); const i = c.querySelector('img'); return [+(r.width / r.height).toFixed(2), +(i.naturalWidth / i.naturalHeight).toFixed(2)]; }));
  ok(shapes.every(([a, b]) => Math.abs(a / b - 1) < 0.15), 'cells in the photo aspect ratio ' + JSON.stringify(shapes));
  await page.screenshot({ path: `${out}/timeline${mobile ? '_mobile' : ''}.png` });
  // select a whole day
  if (!mobile) await page.hover('#grid .day >> nth=1');
  else await page.evaluate(() => { window.__darkroom.selecting = true; document.body.classList.add('selecting'); });
  await page.click('#grid .day >> nth=1 >> .day-pick');
  const sel = await page.evaluate(() => [...window.__darkroom.sel]);
  ok(sel.length === 1 && (await page.$eval('#grid .day >> nth=1', (d) => d.classList.contains('all-picked'))), 'day selected');
  ok(await page.isVisible('#sel-bar'), 'selection bar');
  await page.evaluate(() => document.querySelector('#sel-cancel').click());
  // click a memory: shows that day
  await page.click('.mem-card');
  await page.waitForFunction(() => window.__darkroom.lib.filters.day === '2023-05-02' && !window.__darkroom.lib.loading && document.querySelectorAll('#grid .cell').length === 1);
  ok((await page.textContent('#filter-sum')).includes('2. Mai 2023'), 'filter summary: ' + (await page.textContent('#filter-sum')));
  ok((await page.textContent('#memories .mem-back')).includes('Dienstag, 2. Mai 2023') && !(await page.$('#memories .mem-card')), 'back bar instead of the memories: ' + (await page.textContent('#memories')));
  const name = await page.$eval('#grid .cell', (c) => c.title);
  ok(name === 'IMG_0001.CR2', 'the photo from that day: ' + name);
  await page.locator('.mem-back button').click();
  await page.waitForFunction(() => document.querySelectorAll('#grid .cell').length === 3);
  ok(await page.isVisible('#memories .mem-card'), 'memories back');
  // search: plain grid (relevance order)
  await page.fill('#search', 'IMG');
  await page.waitForFunction(() => !document.querySelector('#grid.timeline') && document.querySelectorAll('#grid .cell').length === 1);
  ok(!!(await page.$('#grid.justified')), 'search results without day groups, in the aspect ratio');
  await page.fill('#search', '');
  await page.waitForSelector('#grid.timeline .day');
  // grid view, aspect ratio (default): rows without days
  await page.evaluate(() => document.querySelector('#btn-settings').click());
  ok((await page.$$eval('#set-libview option', (o) => o.map((x) => x.value))).join() === 'timeline,grid', 'two views to choose from');
  ok(await page.isChecked('#set-aspect'), 'aspect ratio on by default');
  await page.selectOption('#set-libview', 'grid');
  await page.waitForSelector('#grid.justified > .cell');
  ok(!(await page.$('#grid .day')) && (await page.$$('#grid > .cell')).length === 3, 'grid without days, in rows');
  await page.waitForFunction(() => [...document.querySelectorAll('#grid .cell img')].every((i) => i.complete));
  await page.waitForTimeout(200);
  const js = await page.$$eval('#grid .cell', (cs) => cs.map((c) => { const r = c.getBoundingClientRect(); const i = c.querySelector('img'); return [r.width / r.height, i.naturalWidth / i.naturalHeight]; }));
  ok(js.every(([a, b]) => Math.abs(a / b - 1) < 0.15), 'grid cells in the photo aspect ratio');
  // square grid
  await page.uncheck('#set-aspect');
  await page.waitForSelector('#grid.square > .cell');
  const sq = await page.$$eval('#grid .cell', (cs) => cs.map((c) => { const r = c.getBoundingClientRect(); return r.width / r.height; }));
  ok(!(await page.$('#grid.timeline')) && sq.length === 3 && sq.every((x) => Math.abs(x - 1) < 0.02), 'square grid ' + JSON.stringify(sq));
  // timeline with square tiles
  await page.selectOption('#set-libview', 'timeline');
  await page.waitForSelector('#grid.timeline.square .day .cell');
  const tq = await page.$$eval('#grid .cell', (cs) => cs.map((c) => { const r = c.getBoundingClientRect(); return r.width / r.height; }));
  ok(tq.length === 3 && tq.every((x) => Math.abs(x - 1) < 0.02), 'timeline with square tiles ' + JSON.stringify(tq));
  await page.selectOption('#set-libview', 'grid');
  await page.uncheck('#set-memories');
  await page.locator('.modal .actions button', { hasText: 'Fertig' }).click();
  ok(await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings')); return s.libView === 'grid' && s.libAspect === false; }), 'stored');
  ok(await page.$eval('#memories', (m) => m.classList.contains('hidden')), 'memories can be turned off');
  await ctx.close();
}
async function albumsAndNav(viewport, mobile) {
  const ctx = await browser.newContext(mobile ? { viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errs.push(e.message));
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell');
  const tag = mobile ? 'mobile' : 'desktop';
  if (mobile) {
    ok(await page.isVisible('#m-nav') && !(await page.isVisible('#topbar .modes')), 'mobile: bottom navigation instead of the top tabs');
    const nav = await page.locator('#m-nav').boundingBox();
    ok(nav.y + nav.height >= viewport.height - 1, 'mobile: navigation at the bottom');
    const wrap = await page.locator('#grid-wrap').boundingBox();
    ok(wrap.y + wrap.height <= nav.y + 1, 'mobile: photos end above the navigation');
    ok(!(await page.isVisible('#albums li')), 'mobile: albums not in the chip row');
    await page.click('#m-nav [data-view=albums]');
  } else {
    ok(!(await page.isVisible('#m-nav')), 'desktop: no bottom navigation');
    await page.click('#topbar .mode-btn[data-view=albums]');
  }
  await page.waitForSelector('#album-grid .album-card');
  const cards = await page.$$eval('.album-card', (cs) => cs.map((c) => c.textContent));
  await page.waitForFunction(() => document.querySelector('.album-card img')?.complete);
  ok(cards.length === 1 && cards[0].includes('Urlaub') && cards[0].includes('1 Foto'), `${tag}: album cards ${JSON.stringify(cards)}`);
  ok(await page.evaluate(() => location.hash === '#/albums' && document.body.dataset.view === 'albums'), `${tag}: albums view + route`);
  ok(await page.$eval(mobile ? '#m-nav [data-view=albums]' : '.mode-btn[data-view=albums]', (b) => b.classList.contains('active')), `${tag}: albums tab active`);
  await page.fill('#album-search', 'xyz');
  await page.waitForSelector('#album-grid .grid-more');
  await page.fill('#album-search', 'url');
  await page.waitForSelector('#album-grid .album-card');
  await page.screenshot({ path: `${out}/albums_${tag}.png` });
  await page.click('.album-card');
  await page.waitForFunction(() => location.hash.startsWith('#/album/') && window.__darkroom.lib.albumId && !window.__darkroom.lib.loading && document.querySelectorAll('#grid .cell').length === 1);
  ok(true, `${tag}: album opens in the library`);
  if (mobile) {
    ok((await page.textContent('#coll-album')).includes('Urlaub') && await page.isVisible('#coll-album'), 'mobile: album chip');
    await page.screenshot({ path: `${out}/album_open_mobile.png` });
    await page.click('#coll-album .chip-x');
    await page.waitForFunction(() => !window.__darkroom.lib.albumId && !window.__darkroom.lib.loading && document.querySelectorAll('#grid .cell').length === 3);
    ok(await page.isHidden('#coll-album'), 'mobile: album closed with ×');
    // open a photo: navigation hides, back shows it again
    await page.click('#grid .cell >> nth=0');
    await page.waitForFunction(() => document.body.dataset.view === 'viewer');
    ok(await page.isVisible('#m-nav'), 'mobile: navigation stays in the viewer');
    await page.click('#btn-view-edit');
    await page.waitForFunction(() => window.__darkroom.px);
    ok(await page.isHidden('#m-nav'), 'mobile: no navigation while developing');
    await page.click('#m-back');
    await page.waitForFunction(() => document.body.dataset.view === 'viewer');
    await page.click('#m-back');
    await page.waitForFunction(() => document.body.dataset.view === 'library');
    ok(await page.isVisible('#m-nav'), 'mobile: navigation back in the library');
    await page.click('#m-nav [data-view=tools]');
    await page.waitForFunction(() => document.body.dataset.view === 'tools');
    ok(await page.$eval('#m-nav [data-view=tools]', (b) => b.classList.contains('active')), 'mobile: tools tab');
  } else {
    ok(await page.$eval('#albums li.active', (li) => li.textContent.includes('Urlaub')), 'desktop: album marked in the sidebar');
  }
  await ctx.close();
}
await run({ width: 1400, height: 900 }, false);
await run({ width: 390, height: 844 }, true);
await albumsAndNav({ width: 1400, height: 900 }, false);
await albumsAndNav({ width: 390, height: 844 }, true);
// settings from older versions: three views and Darkroom's preview as the default
for (const [old, want] of [[{ libView: 'justified', source: 'darkroom' }, ['grid', true]], [{ libView: 'grid' }, ['grid', false]], [{ libView: 'timeline' }, ['timeline', true]], [null, ['timeline', true]]]) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  if (old) await page.addInitScript((o) => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', '1'); localStorage.setItem('darkroom-settings', JSON.stringify(o)); } }, old);
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell');
  await page.evaluate(() => document.querySelector('#btn-settings').click());
  const got = [await page.inputValue('#set-libview'), await page.isChecked('#set-aspect'), await page.inputValue('#set-source')];
  ok(got[0] === want[0] && got[1] === want[1] && got[2] === 'immich', `settings ${JSON.stringify(old)} -> ${JSON.stringify(got)}`);
  const cls = await page.$eval('#grid', (g) => g.className);
  ok(cls.includes(want[0] === 'timeline' ? 'timeline' : (want[1] ? 'justified' : 'square')), 'grid class ' + cls);
  await ctx.close();
}
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
