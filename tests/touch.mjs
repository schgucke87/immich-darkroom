// Touch gestures in the desktop layout (touch laptop / tablet): swipe with visible slide,
// snap back, touch slider drag, pinch zoom. Usage: node tests/touch.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const b = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await b.newContext({ viewport: { width: 1400, height: 850 }, hasTouch: true });
const page = await ctx.newPage();
const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
const cdp = await ctx.newCDPSession(page);
const touch = (type, pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], i) => ({ x, y, id: i })) });
const ready = () => page.waitForFunction(() => window.__darkroom.px && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 90000 });
await page.goto((process.env.APP || 'http://localhost:8080') + '/'); await page.waitForSelector('.cell img');
await page.locator('.cell').first().click(); await page.click('#btn-view-edit'); // library -> viewer -> editor
await ready();
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
ok(!await page.evaluate(() => document.body.classList.contains('mobile')), 'desktop layout');
const r = await page.locator('#stage').boundingBox();
const cx = r.x + r.width / 2, cy = r.y + r.height / 2;
const id0 = await page.evaluate(() => window.__darkroom.id);
await page.waitForTimeout(2500);
await touch('touchStart', [[cx + 150, cy]]);
for (let i = 1; i <= 10; i++) { await touch('touchMove', [[cx + 150 - i * 30, cy]]); await page.waitForTimeout(16); }
await page.screenshot({ path: process.argv[2] + '/mid.png' });
ok(await page.evaluate(() => !document.querySelector('#peek').classList.contains('hidden') && /translate3d/.test(document.querySelector('#canvas').style.transform)), 'photo follows the finger, neighbour visible');
await touch('touchEnd', []);
await page.waitForTimeout(120);
await page.screenshot({ path: process.argv[2] + '/anim.png' });
await page.waitForTimeout(1500);
const t0 = Date.now();
await page.waitForFunction(() => document.querySelector('#canvas').style.visibility !== 'hidden' && document.querySelector('#peek').classList.contains('hidden'), null, { timeout: 30000 });
console.log('slide + photo ready after', Date.now() - t0, 'ms after release');
ok(id0 !== await page.evaluate(() => window.__darkroom.id), 'swipe opened next photo');
await ready();
// short swipe snaps back
const id1 = await page.evaluate(() => window.__darkroom.id);
await touch('touchStart', [[cx, cy]]);
for (let i = 1; i <= 5; i++) { await touch('touchMove', [[cx - i * 15, cy]]); await page.waitForTimeout(40); }
await page.waitForTimeout(400);
await touch('touchEnd', []);
await page.waitForTimeout(500);
ok(id1 === await page.evaluate(() => window.__darkroom.id) && await page.evaluate(() => !document.querySelector('#canvas').style.transform && document.querySelector('#peek').classList.contains('hidden')), 'short swipe snaps back');
// slider jog by touch in desktop layout
const row = page.locator('.slider', { hasText: 'Belichtung' }).first();
const rb = await row.locator('label').boundingBox();
await touch('touchStart', [[rb.x + 10, rb.y + 5]]);
for (let i = 1; i <= 6; i++) { await touch('touchMove', [[rb.x + 10 + i * 15, rb.y + 5]]); await page.waitForTimeout(16); }
await touch('touchEnd', []);
const ex = await page.evaluate(() => window.__darkroom.recipe.exposure);
ok(ex > 0.5 && ex < 4, 'touch drag on slider row: exposure ' + ex);
// pinch
await touch('touchStart', [[cx - 50, cy], [cx + 50, cy]]);
for (let i = 1; i <= 8; i++) { await touch('touchMove', [[cx - 50 - i * 25, cy], [cx + 50 + i * 25, cy]]); await page.waitForTimeout(16); }
await touch('touchEnd', []);
ok(typeof await page.evaluate(() => window.__darkroom.zoom) === 'number', 'pinch zoom');
ok(!errs.length, 'no page errors ' + errs.join('; '));
await b.close();
