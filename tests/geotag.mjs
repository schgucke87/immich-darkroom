// Geotagging from Dawarich (needs a fresh mock Immich + tests/mock_dawarich.py on :2284 and
// the app started with DAWARICH_URL=http://localhost:2284 DAWARICH_API_KEY=dw-key).
// Usage: node tests/geotag.mjs <outdir>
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
const byName = (st, n) => Object.values(st.assets).find((a) => a.originalFileName === n);

await page.goto(base + '/#/tools/geotag');
await page.waitForSelector('.geo-status');
ok(/Verbunden/.test(await page.locator('.geo-status').textContent()), 'Dawarich connection shown');
await page.locator('input[type=date]').first().fill('2023-04-01');
await page.locator('input[type=date]').first().dispatchEvent('change');
await page.locator('input[type=date]').nth(1).fill('2023-05-31');
await page.locator('input[type=date]').nth(1).dispatchEvent('change');
await page.locator('button', { hasText: 'Fotos ohne Standort suchen' }).click();
await page.waitForSelector('.geo-row:not(.head)');
ok(await page.locator('.geo-row:not(.head)').count() === 2, 'two photos with a matching point');
ok(/1 ohne/.test(await page.locator('.geo-list').textContent()), 'one photo without matching point');
await page.screenshot({ path: `${out}/geotag.png` });
await page.locator('button', { hasText: 'Standorte übernehmen' }).click();
await page.waitForFunction(() => /mit Standort versehen/.test(document.querySelector('#toast').textContent));
let st = await state();
const nef = byName(st, 'DSC_0002.NEF'), phone = byName(st, 'PHONE_0003.jpg'), cr2 = byName(st, 'IMG_0001.CR2');
ok(nef.exifInfo.latitude === 50.08 && nef.exifInfo.longitude === 10.01, 'camera photo (no time zone): Berlin local time used -> 08:00 UTC point');
ok(phone.exifInfo.latitude === 50.1 && phone.exifInfo.longitude === 10.03, 'phone photo (with time zone): 10:00 UTC point');
ok(cr2.exifInfo.latitude == null, 'photo without Dawarich data untouched');

// a saved edit gets the location of its original
await page.goto(`${base}/#/edit/${nef.id}`);
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe, null, { timeout: 90000 });
await page.locator('#btn-save').click();
await page.waitForFunction(() => /gespeichert/.test(document.querySelector('#toast').textContent), null, { timeout: 90000 });
st = await state();
const edit = Object.values(st.assets).find((a) => a.originalFileName.startsWith('DSC_0002_edit'));
ok(edit && edit.exifInfo.latitude === 50.08, 'saved edit carries the location');

// automatic run: nothing new without location except none -> run reports
const r = await (await fetch(base + '/api/geotag/run', { method: 'POST' })).json();
ok(r.result && r.result.checked === 1 && r.result.tagged === 0, `auto run checks new uploads (${JSON.stringify(r.result)})`);
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join('; ') : ''));
await browser.close();
