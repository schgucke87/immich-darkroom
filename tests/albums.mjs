// Size of the thumbnails (photos / albums), back from an album to the overview it was opened from,
// tapping a photo on a tablet opens it (long press selects). Needs a fresh mock.
// Usage: node tests/albums.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch();
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const watch = (page) => { page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); }); };
const lib = (page, n) => page.waitForFunction((k) => document.body.dataset.view === 'library' && !window.__darkroom.lib.loading
  && document.querySelectorAll('#grid .cell').length === k, n);
const slide = (page, sel, v) => page.$eval(sel, (i, x) => { i.value = String(x); i.dispatchEvent(new Event('input', { bubbles: true })); }, v);
const cellBox = (page) => page.$eval('#grid .cell', (c) => { const r = c.getBoundingClientRect(); return [r.width, r.height]; });

// ---------------------------------------------------------------- desktop: sizes and back navigation
{
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  watch(page);
  await page.goto(base + '/');
  await lib(page, 3);
  await page.waitForFunction(() => [...document.querySelectorAll('#grid .cell img')].every((i) => i.complete));
  ok(await page.isVisible('#thumb-size'), 'size slider in the library bar');
  const b0 = await cellBox(page);
  await slide(page, '#thumb-size', 6);
  const b1 = await cellBox(page);
  ok(b1[1] > b0[1] * 1.6, `bigger tiles ${b0.map(Math.round)} -> ${b1.map(Math.round)}`);
  ok(await page.$eval('#grid .cell img', (i) => i.src.includes('size=preview')), 'big tiles use the preview image');
  await slide(page, '#thumb-size', 0);
  const b2 = await cellBox(page);
  ok(b2[1] < b0[1] * 0.7, `smaller tiles ${b2.map(Math.round)}`);
  ok(await page.$eval('#grid .cell img', (i) => !i.src.includes('size=')), 'small tiles use the thumbnail');
  // square grid follows the size too
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings')); s.libAspect = false; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
  await page.reload();
  await lib(page, 3);
  ok(await page.inputValue('#thumb-size') === '0', 'size kept after reload');
  const sq0 = await cellBox(page);
  await slide(page, '#thumb-size', 5);
  const sq1 = await cellBox(page);
  ok(sq1[0] > sq0[0] * 2 && Math.abs(sq1[0] - sq1[1]) < 2, `square tiles grow ${Math.round(sq0[0])} -> ${Math.round(sq1[0])}`);
  await page.screenshot({ path: `${out}/size_library.png` });
  await slide(page, '#thumb-size', 3);

  // albums: own size
  await page.click('#topbar .mode-btn[data-view=albums]');
  await page.waitForSelector('#album-grid .album-card');
  const cw = () => page.$eval('.album-card', (c) => c.getBoundingClientRect().width);
  const a0 = await cw();
  await slide(page, '#album-size', 7);
  const a1 = await cw();
  ok(a1 > a0 * 1.8, `album size ${Math.round(a0)} -> ${Math.round(a1)}`);
  ok(await page.inputValue('#thumb-size') === '3' && await page.evaluate(() => JSON.parse(localStorage.getItem('darkroom-settings')).albumSize === 7), 'album size stored apart from the photo size');
  await page.screenshot({ path: `${out}/size_albums.png` });
  await slide(page, '#album-size', 3);

  // Alben -> album -> back = Alben
  await page.click('.album-card');
  await lib(page, 1);
  ok(await page.evaluate(() => /^#\/album\//.test(location.hash)), 'album has its own route');
  ok(await page.$eval('.mode-btn[data-view=albums]', (b) => b.classList.contains('active')), 'Alben tab stays active inside the album');
  // album -> viewer -> Esc = album again
  await page.click('#grid .cell');
  await page.waitForFunction(() => document.body.dataset.view === 'viewer');
  await page.keyboard.press('Escape');
  await lib(page, 1);
  ok(await page.evaluate(() => /^#\/album\//.test(location.hash) && window.__darkroom.lib.albumId), 'viewer -> back: still in the album');
  // album -> viewer -> browser back = album
  await page.click('#grid .cell');
  await page.waitForFunction(() => document.body.dataset.view === 'viewer');
  await page.goBack();
  await lib(page, 1);
  ok(await page.evaluate(() => /^#\/album\//.test(location.hash)), 'back gesture from the viewer: album');
  await page.goBack();
  await page.waitForFunction(() => document.body.dataset.view === 'albums' && location.hash === '#/albums');
  ok(await page.evaluate(() => !window.__darkroom.lib.albumId), 'back from the album: albums overview');

  // Fotos -> album from the sidebar -> back = all photos
  await page.click('#topbar .mode-btn[data-view=library]');
  await lib(page, 3);
  await page.click('#albums li');
  await lib(page, 1);
  ok(await page.evaluate(() => /^#\/album\//.test(location.hash)), 'sidebar album: own route');
  await page.goBack();
  await lib(page, 3);
  ok(await page.evaluate(() => location.hash === '#/' && !window.__darkroom.lib.albumId), 'back from the album: all photos');
  ok(await page.$eval('#collections li[data-coll=all]', (li) => li.classList.contains('active')), '"Alle Fotos" marked again');
  // reload inside an album
  await page.click('#albums li');
  await lib(page, 1);
  await page.reload();
  await lib(page, 1);
  ok(await page.$eval('#albums li.active', (li) => li.textContent.includes('Urlaub')), 'reload keeps the album');
  // favourites leave the album route
  await page.click('#collections li[data-coll=fav]');
  await page.waitForFunction(() => !window.__darkroom.lib.loading && window.__darkroom.lib.fav);
  ok(await page.evaluate(() => location.hash === '#/' && !window.__darkroom.lib.albumId), 'other collection leaves the album');
  await page.close();
}

// ---------------------------------------------------------------- phone: album tab, chip, back gesture
{
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(base + '/');
  await lib(page, 3);
  ok(await page.isVisible('#thumb-size'), 'phone: size slider visible');
  await page.tap('#m-nav [data-view=albums]');
  await page.waitForSelector('#album-grid .album-card');
  const cols = () => page.$eval('#album-grid', (g) => getComputedStyle(g).gridTemplateColumns.split(' ').length);
  ok(await cols() === 2, 'phone: two album columns by default');
  await slide(page, '#album-size', 0);
  ok(await cols() >= 3, `phone: smaller album covers, ${await cols()} columns`);
  await slide(page, '#album-size', 3);
  await page.tap('.album-card');
  await lib(page, 1);
  ok(await page.isVisible('#coll-album') && (await page.textContent('#coll-album')).includes('Urlaub'), 'phone: album chip');
  ok(await page.$eval('#m-nav [data-view=albums]', (b) => b.classList.contains('active')), 'phone: Alben tab active');
  await page.screenshot({ path: `${out}/album_phone.png` });
  await page.goBack();
  await page.waitForFunction(() => document.body.dataset.view === 'albums');
  ok(true, 'phone: back gesture returns to the albums');
  await ctx.close();
}

// ---------------------------------------------------------------- phone: memories and the viewer's bottom bar
{
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  watch(page);
  await page.clock.setFixedTime(new Date('2026-05-02T10:00:00')); // mock photos: 1-3 May 2023 -> "Vor 3 Jahren"
  await page.goto(base + '/');
  await lib(page, 3);
  await page.tap('#m-nav [data-view=albums]');
  await page.waitForSelector('#album-grid .album-card');
  await page.tap('#m-nav [data-view=library]');
  await lib(page, 3);
  await page.waitForSelector('#memories:not(.hidden) .mem-card');
  await page.tap('.mem-card');
  await lib(page, 1);
  ok(await page.evaluate(() => location.hash === '#/day/2023-05-02'), 'memory: own route');
  // a photo of that day, back with the arrow: still the day
  await page.tap('#grid .cell');
  await page.waitForFunction(() => document.body.dataset.view === 'viewer');
  ok(await page.isVisible('#m-nav') && await page.$eval('#m-nav [data-view=library]', (b) => b.classList.contains('active')), 'viewer: bottom bar shown, Fotos active');
  const nav = await page.locator('#m-nav').boundingBox(), st = await page.locator('#v-stage').boundingBox();
  ok(st.y + st.height <= nav.y + 1, 'viewer: photo area ends above the bottom bar');
  await page.screenshot({ path: `${out}/viewer_nav_phone.png` });
  await page.tap('#m-back');
  await lib(page, 1);
  ok(await page.evaluate(() => location.hash === '#/day/2023-05-02'), 'viewer -> back arrow: the memory day again');
  await page.goBack();
  await lib(page, 3);
  ok(await page.evaluate(() => location.hash === '#/' && !window.__darkroom.lib.filters.day), 'back gesture from a memory: all photos, not the albums');
  ok(await page.$eval('#m-nav [data-view=library]', (b) => b.classList.contains('active')), 'Fotos tab active');
  // viewer -> "Fotos" in the bottom bar
  await page.tap('#grid .cell >> nth=1');
  await page.waitForFunction(() => document.body.dataset.view === 'viewer');
  const h0 = await page.evaluate(() => history.length);
  await page.tap('#m-nav [data-view=library]');
  await lib(page, 3);
  ok(await page.evaluate((n) => location.hash === '#/' && history.length === n, h0), 'viewer: "Fotos" goes back to the overview');
  // viewer of an album photo -> "Alben" = the album
  await page.tap('#m-nav [data-view=albums]');
  await page.waitForSelector('#album-grid .album-card');
  await page.tap('.album-card');
  await lib(page, 1);
  await page.tap('#grid .cell');
  await page.waitForFunction(() => document.body.dataset.view === 'viewer');
  ok(await page.$eval('#m-nav [data-view=albums]', (b) => b.classList.contains('active')), 'album photo: Alben tab active');
  await page.tap('#m-nav [data-view=albums]');
  await lib(page, 1);
  ok(await page.evaluate(() => /^#\/album\//.test(location.hash)), 'viewer: "Alben" goes back to the album');
  await ctx.close();
}

// ---------------------------------------------------------------- tablet (iPad): a tap opens the photo, a long press selects
{
  const ctx = await browser.newContext({ ...devices['iPad (gen 7)'] });
  const page = await ctx.newPage();
  watch(page);
  // like older iPad Safari: a contextmenu event right after a plain tap
  await page.addInitScript(() => addEventListener('touchend', (e) => {
    e.target.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
  }, true));
  await page.goto(base + '/');
  await lib(page, 3);
  const cdp = await ctx.newCDPSession(page);
  const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
  const centre = async (sel) => { const b = await page.locator(sel).boundingBox(); return [b.x + b.width / 2, b.y + b.height / 2]; };
  await page.tap('#grid .cell >> nth=0');
  await page.waitForFunction(() => document.body.dataset.view === 'viewer');
  ok(await page.evaluate(() => !window.__darkroom.selecting && window.__darkroom.sel.size === 0), 'tablet: a tap opens the photo, no selection');
  await page.goBack();
  await lib(page, 3);
  await page.waitForTimeout(300);
  // long press -> selection
  const p0 = await centre('#grid .cell >> nth=0');
  await touch('touchStart', [p0]);
  await page.waitForTimeout(800);
  await touch('touchEnd', []);
  await page.waitForTimeout(400);
  ok(await page.evaluate(() => window.__darkroom.selecting && window.__darkroom.sel.size === 1 && document.body.dataset.view === 'library'), 'tablet: long press selects');
  await page.waitForTimeout(1200);
  await page.tap('#grid .cell >> nth=1');
  await page.waitForTimeout(300);
  ok(await page.evaluate(() => window.__darkroom.sel.size === 2 && document.body.dataset.view === 'library'), 'tablet: in selection mode a tap adds the photo');
  await page.evaluate(() => document.querySelector('#sel-cancel').click());
  // a long press that moves (scrolling) selects nothing
  await touch('touchStart', [p0]);
  await touch('touchMove', [[p0[0], p0[1] + 40]]);
  await page.waitForTimeout(700);
  await touch('touchEnd', []);
  await page.waitForTimeout(300);
  ok(await page.evaluate(() => !window.__darkroom.selecting), 'tablet: moving finger does not select');
  // pinch: bigger tiles
  const s0 = await page.inputValue('#thumb-size');
  const c = await centre('#grid-wrap');
  await touch('touchStart', [[c[0] - 40, c[1]], [c[0] + 40, c[1]]]);
  for (let d = 50; d <= 140; d += 10) await touch('touchMove', [[c[0] - d, c[1]], [c[0] + d, c[1]]]);
  await touch('touchEnd', []);
  const s1 = await page.inputValue('#thumb-size');
  ok(+s1 > +s0, `tablet: pinch makes the tiles bigger (${s0} -> ${s1})`);
  await page.screenshot({ path: `${out}/tablet.png` });
  await ctx.close();
}

ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
