// Stars / favourite / reject (library + develop) and the clipping overlay (needs a fresh mock).
// Usage: node tests/flags.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n);
const settle = async () => { await page.waitForTimeout(300); await page.waitForFunction(() => !window.__darkroom.lib.loading); await page.waitForTimeout(150); };

await page.goto(base + '/');
await page.waitForSelector('.cell img');
// library: hover + key
await page.hover('.cell[title="IMG_0001.CR2"]');
await page.keyboard.press('3');
await page.waitForTimeout(500);
ok((await byName('IMG_0001.CR2')).exifInfo.rating === 3, 'key 3 on hovered photo -> 3 stars in Immich');
ok((await page.textContent('.cell[title="IMG_0001.CR2"] .stars')) === '★★★', 'stars shown on the thumbnail');
await page.hover('.cell[title="DSC_0002.NEF"]');
await page.keyboard.press('x');
await page.waitForTimeout(500);
ok((await byName('DSC_0002.NEF')).exifInfo.rating === -1, 'X rejects');
ok(await page.$eval('.cell[title="DSC_0002.NEF"]', (c) => c.classList.contains('rejected')), 'rejected photo dimmed');
// selection + menu
await page.click('#btn-select');
await page.click('.cell[title="PHONE_0003.jpg"]');
await page.click('.cell[title="IMG_0001.CR2"]');
await page.click('#sel-rate');
await page.locator('.rate-menu button', { hasText: '♥ Favorit' }).click();
await page.waitForTimeout(500);
ok((await byName('PHONE_0003.jpg')).isFavorite && (await byName('IMG_0001.CR2')).isFavorite, 'favourite for the selection');
await page.click('#sel-cancel');
// filters
await page.click('#btn-filter');
await page.locator('#filter-panel label', { hasText: 'Markierung' }).locator('select').selectOption('notrejected');
await settle();
let names = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.title).sort());
ok(JSON.stringify(names) === JSON.stringify(['IMG_0001.CR2', 'PHONE_0003.jpg']), 'filter: without rejected');
await page.locator('#filter-panel label', { hasText: 'Markierung' }).locator('select').selectOption('rejected');
await settle();
names = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.title));
ok(JSON.stringify(names) === JSON.stringify(['DSC_0002.NEF']), 'filter: only rejected');
await page.locator('#filter-panel label', { hasText: 'Markierung' }).locator('select').selectOption('');
await settle();
await page.screenshot({ path: `${out}/flags-grid.png` });
// develop
const cr2 = await byName('IMG_0001.CR2');
await page.goto(`${base}/#/edit/${cr2.id}`);
await page.waitForFunction(() => window.__darkroom.px);
ok((await page.$$('#rating .star.on')).length === 3, 'develop shows the 3 stars');
await page.keyboard.press('5');
await page.waitForTimeout(500);
ok((await byName('IMG_0001.CR2')).exifInfo.rating === 5 && (await page.$$('#rating .star.on')).length === 5, 'key 5 in develop');
await page.click('#rating .flag.fav');
await page.waitForTimeout(500);
ok((await byName('IMG_0001.CR2')).isFavorite === false, 'heart button toggles favourite off');
// clipping overlay: push exposure, count red pixels
const red = () => page.evaluate(() => {
  const c = document.querySelector('#canvas');
  const g = document.createElement('canvas'); g.width = 200; g.height = 150;
  const x = g.getContext('2d'); x.drawImage(c, 0, 0, 200, 150);
  const d = x.getImageData(0, 0, 200, 150).data; let n = 0;
  for (let i = 0; i < d.length; i += 4) if (d[i] > 240 && d[i + 1] < 60 && d[i + 2] < 60) n++;
  return n;
});
await page.evaluate(() => { const S = window.__darkroom; S.recipe.exposure = 4; });
await page.keyboard.press('j');
await page.waitForTimeout(600);
const n1 = await red();
await page.keyboard.press('j');
await page.waitForTimeout(600);
const n0 = await red();
ok(n1 > 500 && n0 < n1 / 10, `clipping overlay on/off (${n1} vs ${n0} red px)`);
await page.keyboard.press('j');
await page.waitForTimeout(400);
await page.screenshot({ path: `${out}/flags-develop.png` });
ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
await browser.close();
