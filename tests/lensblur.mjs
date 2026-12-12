// Lens blur (Objektivunschärfe): depth map, focus pick, depth view, server render.
// Usage: node tests/lensblur.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('console', (m) => { if (m.type() === 'error' && !m.text().includes('500')) errs.push(m.text()); });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const cr2 = Object.values((await state()).assets).find((a) => a.originalFileName === 'IMG_0001.CR2');
const pixels = () => page.evaluate(() => {
  const c = document.querySelector('#canvas');
  const g = document.createElement('canvas'); g.width = 160; g.height = 120;
  const x = g.getContext('2d'); x.drawImage(c, 0, 0, 160, 120);
  return Array.from(x.getImageData(0, 0, 160, 120).data);
});
const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;
const openPanel = (id) => page.evaluate((id) => { const d = [...document.querySelectorAll('#panels details')].find((x) => x.querySelector('summary')?.textContent.includes(id)); if (d) d.open = true; d?.scrollIntoView(); }, id);

await page.goto(`${base}/#/edit/${cr2.id}`);
await page.waitForFunction(() => window.__darkroom.px);
await openPanel('Objektivunschärfe');
await page.waitForTimeout(300);
ok((await page.textContent('#lb-info')).includes('KI'), 'hint before first use');
const p0 = await pixels();
// the first attempt fails (slowly): overlay while it runs, then a way to try again
let calls = 0;
await page.route('**/api/depth/**', async (route) => {
  calls++;
  await new Promise((r) => setTimeout(r, 1500));
  await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ detail: 'Testfehler' }) });
});
await page.click('#btn-focus');
await page.waitForTimeout(500);
const scan = await page.evaluate(() => {
  const s = document.querySelector('#depth-scan'), r = s.getBoundingClientRect(), c = document.querySelector('#canvas').getBoundingClientRect();
  return { vis: !s.classList.contains('hidden'), text: s.textContent, fit: Math.abs(r.width - Math.min(c.width, document.querySelector('#stage').clientWidth)) < 2 && r.height > 50 };
});
ok(scan.vis && scan.text.includes('Tiefe wird erkannt') && scan.fit, 'overlay over the photo while the depth is estimated ' + JSON.stringify(scan));
await page.waitForSelector('#btn-depth-retry', { timeout: 10000 });
ok(await page.isHidden('#depth-scan') && (await page.textContent('#lb-info')).includes('Testfehler'), 'error shown, overlay gone: ' + (await page.textContent('#lb-info')));
await page.waitForTimeout(300);
ok(calls === 1, 'no automatic retry loop (' + calls + ' calls)');
await page.unroute('**/api/depth/**');
await page.evaluate(() => { const b = document.querySelector('#btn-depth'); new MutationObserver(() => { if (b.classList.contains('active')) window.__revealed = true; }).observe(b, { attributes: true }); });
await page.click('#btn-depth-retry');
await page.waitForFunction(() => window.__darkroom.depth, null, { timeout: 60000 });
ok(!(await page.$('#btn-depth-retry')), 'retry works');
ok(await page.evaluate(() => window.__revealed), 'depth map shown for a moment');
await page.waitForFunction(() => !window.__darkroom.showDepth, null, { timeout: 5000 });
await page.waitForTimeout(200);
const st = await page.evaluate(() => ({ amount: window.__darkroom.recipe.lensBlur.amount, tool: window.__darkroom.tool, d: [window.__darkroom.depth.w, window.__darkroom.depth.h] }));
ok(st.amount === 50 && st.tool === 'focus', `focus tool on, amount 50 (${JSON.stringify(st)})`);
ok(Math.max(...st.d) === 1024, 'depth map at the working size');
const box = await page.locator('#canvas').boundingBox();
await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.45);
await page.waitForTimeout(500);
const lb = await page.evaluate(() => window.__darkroom.recipe.lensBlur);
ok(lb.fx > 0.4 && lb.fx < 0.6 && lb.focus >= 0 && lb.focus <= 100 && (await page.evaluate(() => window.__darkroom.tool)) == null, `focus picked (${JSON.stringify(lb)})`);
const p1 = await pixels();
ok(diff(p0, p1) > 1, `lens blur changes the preview (${diff(p0, p1).toFixed(2)})`);
await page.screenshot({ path: `${out}/lensblur.png` });
// more blur -> more change
await page.locator('#panels .slider', { hasText: 'Unschärfe' }).locator('input.val').fill('100');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
const p2 = await pixels();
ok(diff(p0, p2) > diff(p0, p1), `amount 100 blurs more (${diff(p0, p2).toFixed(2)})`);
// depth view
await page.click('#btn-depth');
await page.waitForTimeout(300);
const pd = await pixels();
ok(diff(p2, pd) > 10, `depth view (${diff(p2, pd).toFixed(1)})`);
await page.screenshot({ path: `${out}/lensblur_depth.png` });
await page.click('#btn-depth');
await page.waitForTimeout(300);
ok(diff(p2, await pixels()) < 0.5, 'depth view off again');
// before/after shows the photo without blur
await page.click('#btn-before');
await page.waitForTimeout(300);
const pb = await pixels();
await page.click('#btn-before');
ok(diff(p0, pb) < 1.5, `before view without blur (${diff(p0, pb).toFixed(2)})`);
// server render (1:1 tile) with the same recipe: blurred as well
const recipe = await page.evaluate(() => window.__darkroom.recipe);
const tile = async (r) => page.evaluate(async ([id, r]) => {
  const res = await fetch(`/api/tile/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: r, region: [0, 0, 1, 1], scale: 0.1 }) });
  const b = await createImageBitmap(await res.blob());
  const g = document.createElement('canvas'); g.width = 160; g.height = 120;
  const x = g.getContext('2d'); x.drawImage(b, 0, 0, 160, 120);
  return Array.from(x.getImageData(0, 0, 160, 120).data);
}, [cr2.id, r]);
const t1 = await tile(recipe);
const t0 = await tile({ ...recipe, lensBlur: { ...recipe.lensBlur, amount: 0 } });
ok(diff(t0, t1) > 1, `server render blurs (${diff(t0, t1).toFixed(2)})`);
ok(diff(t1, p2) < 4, `server render matches the preview (${diff(t1, p2).toFixed(2)} per channel)`);
// draft keeps it
await page.waitForTimeout(1500);
const dr = await page.evaluate(async (id) => (await (await fetch(`/api/asset/${id}`)).json()).draft, cr2.id);
ok(dr?.lensBlur?.amount === 100 && dr.lensBlur.fx != null, 'draft has the lens blur');
ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
