// Masks (linear, radial, brush) and spot removal (needs a fresh mock).
// Usage: node tests/local.mjs <outdir>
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
const jpg = Object.values((await state()).assets).find((a) => a.originalFileName === 'PHONE_0003.jpg');
const S = (f) => page.evaluate(f);
// mean brightness of a region of the canvas (fractions of the canvas box)
const bright = (x0, y0, x1, y1) => page.evaluate(([x0, y0, x1, y1]) => {
  const c = document.querySelector('#canvas');
  const g = document.createElement('canvas'); g.width = 200; g.height = 150;
  const x = g.getContext('2d'); x.drawImage(c, 0, 0, 200, 150);
  const d = x.getImageData(Math.round(x0 * 200), Math.round(y0 * 150), Math.round((x1 - x0) * 200), Math.round((y1 - y0) * 150)).data;
  let s = 0; for (let i = 0; i < d.length; i += 4) s += d[i] + d[i + 1] + d[i + 2];
  return s / (d.length / 4) / 3;
}, [x0, y0, x1, y1]);
const box = async () => page.$eval('#canvas', (c) => { const r = c.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
const at = async (fx, fy) => { const b = await box(); return [b.x + fx * b.w, b.y + fy * b.h]; };
const setVal = async (label, v) => {
  await page.locator('.mask-detail .slider', { hasText: label }).first().locator('input.val').fill(String(v));
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
};

await page.goto(`${base}/#/edit/${jpg.id}`);
await page.waitForFunction(() => window.__darkroom.px);
await page.click('#btn-masks');
// radial mask in the centre, exposure +2
await page.locator('.masks button', { hasText: '+ Radial' }).click();
const [cx, cy] = await at(0.5, 0.5);
await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 120, cy + 80, { steps: 5 }); await page.mouse.up();
ok(await S(() => !!window.__darkroom.recipe.masks[0].geo), 'radial mask drawn by dragging');
const c0 = await bright(0.45, 0.45, 0.55, 0.55), e0 = await bright(0, 0, 0.1, 0.1);
await setVal('Belichtung', 2);
const c1 = await bright(0.45, 0.45, 0.55, 0.55), e1 = await bright(0, 0, 0.1, 0.1);
ok(c1 > c0 + 15 && Math.abs(e1 - e0) < 3, `radial: centre brighter (${c0.toFixed(0)} -> ${c1.toFixed(0)}), corner unchanged (${e0.toFixed(0)} -> ${e1.toFixed(0)})`);
await page.locator('.mask-detail .check-row', { hasText: 'Umkehren' }).click();
await page.waitForTimeout(300);
ok(await bright(0, 0, 0.1, 0.1) > e0 + 15, 'inverted: corner brighter now');
// linear gradient from the top
await page.locator('.masks button', { hasText: '+ Linear' }).click();
const [lx, ly] = await at(0.5, 0.02), [lx2, ly2] = await at(0.5, 0.35);
await page.mouse.move(lx, ly); await page.mouse.down(); await page.mouse.move(lx2, ly2, { steps: 5 }); await page.mouse.up();
const t0 = await bright(0.3, 0.0, 0.4, 0.06);
await setVal('Belichtung', -2);
ok(await bright(0.3, 0.0, 0.4, 0.06) < t0 - 15, 'linear: top darker');
// brush
await page.locator('.masks button', { hasText: '+ Pinsel' }).click();
const b0 = await bright(0.15, 0.75, 0.35, 0.85);
const [p1x, p1y] = await at(0.12, 0.8), [p2x, p2y] = await at(0.38, 0.8);
await page.mouse.move(p1x, p1y); await page.mouse.down(); await page.mouse.move(p2x, p2y, { steps: 15 }); await page.mouse.up();
await setVal('Belichtung', 2);
const b1 = await bright(0.15, 0.75, 0.35, 0.85);
ok(b1 > b0 + 15, `brush: painted area brighter (${b0.toFixed(0)} -> ${b1.toFixed(0)})`);
ok(await S(() => window.__darkroom.recipe.masks[2].strokes[0].pts.length > 6), 'stroke recorded');
// erase part of it
await page.locator('.mask-detail button', { hasText: 'Radieren' }).click();
const [q1x, q1y] = await at(0.25, 0.7), [q2x, q2y] = await at(0.25, 0.9);
await page.mouse.move(q1x, q1y); await page.mouse.down(); await page.mouse.move(q2x, q2y, { steps: 8 }); await page.mouse.up();
await page.waitForTimeout(300);
ok(await bright(0.23, 0.77, 0.27, 0.83) < await bright(0.15, 0.77, 0.19, 0.83), 'erased part is darker than painted part');
// overlay
await page.keyboard.press('o');
await page.waitForTimeout(300);
await page.screenshot({ path: `${out}/masks.png` });
await page.keyboard.press('o');
// undo / redo keep masks consistent
await page.keyboard.press('Control+z');
await page.keyboard.press('Control+z');
await page.waitForTimeout(300);
ok(await S(() => window.__darkroom.recipe.masks.length === 3), 'undo keeps the masks list valid');
await page.keyboard.press('Control+Shift+z'); await page.keyboard.press('Control+Shift+z');
// spot removal
await page.keyboard.press('q');
ok(await S(() => window.__darkroom.tool === 'heal'), 'Q: spot removal tool');
const [sx, sy] = await at(0.62, 0.4);
await page.mouse.click(sx, sy);
await page.waitForTimeout(300);
const spot = await S(() => window.__darkroom.recipe.spots[0]);
ok(spot && Math.hypot(spot.sx - spot.x, spot.sy - spot.y) > spot.r * 1.5 && spot.g.length === 3, 'spot with automatic source ' + JSON.stringify(spot));
await page.screenshot({ path: `${out}/spots.png` });
// drag the source circle
const src = await page.$eval('#local-overlay .src', (c) => [+c.getAttribute('cx'), +c.getAttribute('cy')]);
const sb = await page.$eval('#stage', (s) => { const r = s.getBoundingClientRect(); return [r.left, r.top]; });
await page.mouse.move(sb[0] + src[0], sb[1] + src[1]); await page.mouse.down(); await page.mouse.move(sb[0] + src[0] + 40, sb[1] + src[1] + 10, { steps: 4 }); await page.mouse.up();
const spot2 = await S(() => window.__darkroom.recipe.spots[0]);
ok(spot2.sx !== spot.sx && spot2.x === spot.x, 'source moved, destination kept');
await page.keyboard.press('Delete');
ok(await S(() => window.__darkroom.recipe.spots.length === 0), 'Delete removes the spot');
await page.mouse.click(sx, sy);
await page.keyboard.press('q');
// save: server renders masks + spot
await page.keyboard.press('Control+s');
await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('gespeichert'), null, { timeout: 120000 });
ok(true, 'saved with masks and spot');
// compare server export with preview (rough): fetch saved version
const st = await state();
const ed = Object.values(st.assets).find((a) => a.originalFileName.startsWith('PHONE_0003_edit'));
ok(!!ed, 'edit uploaded');
const res = await page.evaluate(async (id) => {
  const img = new Image(); img.src = `/api/thumb/${id}?size=preview`; await img.decode().catch(() => {});
  const g = document.createElement('canvas'); g.width = 200; g.height = 150;
  const x = g.getContext('2d'); x.drawImage(img, 0, 0, 200, 150);
  const c = document.createElement('canvas'); c.width = 200; c.height = 150;
  c.getContext('2d').drawImage(document.querySelector('#canvas'), 0, 0, 200, 150);
  const a = x.getImageData(0, 0, 200, 150).data, b = c.getContext('2d').getImageData(0, 0, 200, 150).data;
  let s = 0; for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]);
  return s / (a.length / 4) / 3;
}, ed.id);
ok(res < 12, `export looks like the preview (mean diff ${res.toFixed(1)})`);
ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
await browser.close();
