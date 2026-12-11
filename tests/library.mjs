// Library filters + adding photos to albums (needs a fresh mock).
// Usage: node tests/library.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const names = () => page.$$eval('#grid .cell', (cs) => cs.map((c) => c.title).sort());
const settle = async () => { await page.waitForTimeout(300); await page.waitForFunction(() => !window.__darkroom.lib.loading); await page.waitForTimeout(150); };
const filter = async (label, value) => {
  await page.locator('#filter-panel label', { hasText: label }).locator('select').selectOption(value);
  await settle();
};

await page.goto(base + '/');
await page.waitForSelector('.cell img');
ok((await names()).length === 3, 'three photos without filter');
await page.locator('#btn-filter').click();
await page.waitForSelector('#filter-panel:not(.hidden)');
await filter('Dateityp', 'raw');
ok(JSON.stringify(await names()) === JSON.stringify(['DSC_0002.NEF', 'IMG_0001.CR2']), 'RAW filter');
await filter('Dateityp', 'other');
ok(JSON.stringify(await names()) === JSON.stringify(['PHONE_0003.jpg']), 'non-RAW filter');
await filter('Dateityp', '');
// location: tag one photo, then filter
const st0 = await state();
const nef = Object.values(st0.assets).find((a) => a.originalFileName === 'DSC_0002.NEF');
await fetch(`${mock}/api/assets/${nef.id}`, { method: 'PUT', headers: { 'x-api-key': 'test-key', 'content-type': 'application/json' }, body: JSON.stringify({ latitude: 48.1, longitude: 11.5 }) });
await filter('Standort', 'no');
ok(JSON.stringify(await names()) === JSON.stringify(['IMG_0001.CR2', 'PHONE_0003.jpg']), 'without location');
await filter('Standort', 'yes');
ok(JSON.stringify(await names()) === JSON.stringify(['DSC_0002.NEF']), 'with location');
await filter('Standort', '');
// camera suggestions
await page.waitForFunction(() => document.querySelectorAll('#filter-panel label:nth-of-type(5) option').length >= 4);
await filter('Kamera-Hersteller', 'Canon');
ok(JSON.stringify(await names()) === JSON.stringify(['IMG_0001.CR2']), 'camera make from suggestions');
ok(/Canon/.test(await page.locator('#filter-sum').textContent()) && await page.locator('#filter-count').textContent() === '1', 'active filter summary + badge');
await page.screenshot({ path: `${out}/filters.png` });
await page.locator('#filter-sum .clear').click();
await settle();
ok((await names()).length === 3, 'reset filters');
await page.locator('#filter-panel label.check input').check();
await settle();
ok((await names()).length === 2, 'not in any album (one photo is in "Urlaub")');
await page.locator('#filter-panel label.check input').uncheck();
await settle();

// add two selected photos to a new album
await page.locator('#btn-select').click();
await page.locator('#grid .cell').nth(0).click();
await page.locator('#grid .cell').nth(1).click();
await page.locator('#sel-album').click();
await page.waitForSelector('#modal:not(.hidden) .album-pick');
await page.locator('#modal input[type=search]').fill('Sommer 2023');
await page.screenshot({ path: `${out}/album-pick.png` });
await page.locator('#modal .album-pick button.new').click();
await page.waitForFunction(() => /angelegt/.test(document.querySelector('#toast').textContent));
let st = await state();
const counts = (n) => Object.values(st.assets).filter((a) => a.albums.includes(n)).length;
ok(counts('Sommer 2023') === 2, 'new album with the two selected photos');
ok(await page.locator('#albums li', { hasText: 'Sommer 2023' }).count() === 1, 'album list in the sidebar updated');
// existing album
await page.locator('#btn-select').click();
await page.locator('#grid .cell').nth(2).click();
await page.locator('#sel-album').click();
await page.waitForSelector('#modal .album-pick button:not(.new)');
await page.locator('#modal .album-pick button', { hasText: 'Sommer 2023' }).click();
await page.waitForFunction(() => /hinzugefügt/.test(document.querySelector('#toast').textContent));
st = await state();
ok(counts('Sommer 2023') === 3, 'third photo added to the existing album');

// develop: album panel, remove + add
await page.goto(`${base}/#/edit/${nef.id}`);
await page.waitForFunction(() => window.__darkroom.px && document.querySelectorAll('#album-body .album-chip').length, null, { timeout: 90000 });
ok(/Sommer 2023/.test(await page.locator('#album-body').textContent()), 'develop shows the albums of the photo');
await page.locator('#album-body .album-chip', { hasText: 'Sommer 2023' }).locator('.x').click();
await page.waitForFunction(() => !/Sommer 2023/.test(document.querySelector('#album-body').textContent));
await page.locator('#album-body button', { hasText: 'Zu Album hinzufügen' }).click();
await page.locator('#modal .album-pick button', { hasText: 'Urlaub' }).click();
await page.waitForFunction(() => /Urlaub/.test(document.querySelector('#album-body').textContent));
st = await state();
const n2 = Object.values(st.assets).find((a) => a.id === nef.id);
ok(n2.albums.includes('Urlaub') && !n2.albums.includes('Sommer 2023'), 'develop: removed from one album, added to another');
await page.screenshot({ path: `${out}/develop-albums.png` });
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join('; ') : ''));
await browser.close();
