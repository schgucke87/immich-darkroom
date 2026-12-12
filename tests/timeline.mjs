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
  ok(!(await page.$('#grid.timeline')), 'square grid by default');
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
  // settings: timeline
  if (mobile) {
    await page.evaluate(() => document.querySelector('#btn-settings').click());
  } else await page.click('#btn-settings');
  await page.selectOption('#set-libview', 'timeline');
  await page.locator('.modal .actions button', { hasText: 'Fertig' }).click();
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
  ok(true, 'search results without day groups');
  await page.fill('#search', '');
  await page.waitForSelector('#grid.timeline .day');
  // switch back
  await page.evaluate(() => document.querySelector('#btn-settings').click());
  await page.selectOption('#set-libview', 'grid');
  await page.uncheck('#set-memories');
  await page.locator('.modal .actions button', { hasText: 'Fertig' }).click();
  ok(!(await page.$('#grid.timeline')) && (await page.$$('#grid > .cell')).length === 3, 'back to the square grid');
  ok(await page.$eval('#memories', (m) => m.classList.contains('hidden')), 'memories can be turned off');
  await ctx.close();
}
await run({ width: 1400, height: 900 }, false);
await run({ width: 390, height: 844 }, true);
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
