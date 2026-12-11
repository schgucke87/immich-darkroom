// AI denoise from the library and from develop (needs a fresh mock and the
// app started with DENOISE_MODEL pointing to a model; any N x 3 x 256 x 256
// ONNX model works for the test).
// Usage: node tests/denoise.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const H = { 'x-api-key': 'test-key' };
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n);
const waitDone = () => page.waitForFunction(() => /Fertig|Fehlgeschlagen/.test(document.querySelector('.merge-dialog .hint')?.textContent || ''), null, { timeout: 300000 });

const info = await (await fetch(base + '/api/denoise')).json();
ok(info.available, 'denoise available: ' + JSON.stringify(info));

// ---- library
const cr2 = await byName('IMG_0001.CR2');
await fetch(`${mock}/api/assets/${cr2.id}`, { method: 'PUT', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ rating: 3 }) });
await page.goto(base + '/');
await page.waitForSelector('.cell img');
await page.click('#btn-select');
await page.click('.cell[title="IMG_0001.CR2"]');
await page.click('#sel-denoise');
await page.waitForSelector('.merge-dialog input[type=range]');
await page.$eval('.merge-dialog input[type=range]', (r) => { r.value = '70'; r.dispatchEvent(new Event('input')); });
await page.click('.merge-dialog .actions .primary');
await waitDone();
const msg = await page.textContent('.merge-dialog .hint');
ok(msg.includes('IMG_0001-Enhanced-NR.dng'), 'library denoise done: ' + msg);
await page.screenshot({ path: `${out}/denoise-dialog.png` });
let nr = await byName('IMG_0001-Enhanced-NR.dng');
let st = await state();
const stack = Object.values(st.stacks).find((s) => s.assets.includes(nr.id));
ok(stack && stack.primaryAssetId === nr.id && stack.assets.includes(cr2.id), 'stacked on top of the original');
ok(nr.exifInfo.rating === 3, 'rating carried over');
ok(st.meta[`${nr.id}:darkroom`]?.merged?.options?.strength === 70, 'options recorded');
await page.locator('.merge-dialog .actions .primary', { hasText: 'Öffnen' }).click();
await page.waitForFunction(() => window.__darkroom.px, null, { timeout: 60000 });
let r = await page.evaluate(() => ({ mode: window.__darkroom.mode, nr: window.__darkroom.recipe.nr }));
ok(r.mode === 'raw' && r.nr.luma === 0 && r.nr.color === 0, 'opens as raw with manual NR off ' + JSON.stringify(r));

// ---- develop: settings are carried over
const nef = await byName('DSC_0002.NEF');
await page.goto(`${base}/#/edit/${nef.id}`);
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.id);
await page.evaluate(() => { window.__darkroom.recipe.exposure = 1.2; });
await page.locator('#panels details[data-pid="detail"] summary').click();
await page.locator('button', { hasText: 'KI-Entrauschen…' }).click();
await page.click('.merge-dialog .actions .primary');
await waitDone();
await page.locator('.merge-dialog .actions .primary', { hasText: 'Öffnen' }).click();
await page.waitForFunction(() => window.__darkroom.px && window.__darkroom.info?.asset?.name === 'DSC_0002-Enhanced-NR.dng', null, { timeout: 60000 });
r = await page.evaluate(() => window.__darkroom.recipe.exposure);
ok(Math.abs(r - 1.2) < 1e-6, 'develop settings carried over (exposure ' + r + ')');
await page.screenshot({ path: `${out}/denoise-develop.png` });
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
