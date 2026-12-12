// Viewer (library -> look at the photo -> "Bearbeiten"), hiding the editing panels,
// EXIF details. Needs a fresh mock.
// Usage: node tests/viewer.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const errs = [];
const watch = (page) => { page.on('pageerror', (e) => errs.push(e.message)); page.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); }); };
const shown = (page) => page.waitForFunction(() => document.body.dataset.view === 'viewer' && document.querySelector('#v-img').dataset.id === location.hash.split('/')[2]
  && !document.querySelector('#v-img').classList.contains('loading') && document.querySelector('#v-img').naturalWidth > 0);

// ---------------------------------------------------------------- desktop
{
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  watch(page);
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell img');
  const order = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.dataset.id));
  const cr2 = await page.getAttribute('.cell[title="IMG_0001.CR2"]', 'data-id');
  const hist0 = await page.evaluate(() => history.length);
  await page.click('.cell[title="IMG_0001.CR2"]');
  await shown(page);
  ok(await page.evaluate((id) => location.hash === `#/view/${id}`, cr2), 'click in the library opens the viewer');
  ok(await page.isVisible('#btn-view-edit') && await page.isHidden('#dev-tools'), 'viewer toolbar with "Bearbeiten"');
  const shape = await page.evaluate(() => { const i = document.querySelector('#v-img'), r = i.getBoundingClientRect(); return [r.width / r.height, i.naturalWidth / i.naturalHeight]; });
  ok(Math.abs(shape[0] / shape[1] - 1) < 0.02, 'photo shown whole, in its aspect ratio');
  await page.screenshot({ path: `${out}/viewer.png` });
  // next / previous
  const i0 = order.indexOf(cr2), dir = i0 < order.length - 1 ? 1 : -1;
  await page.keyboard.press(dir > 0 ? 'ArrowRight' : 'ArrowLeft');
  await shown(page);
  ok(await page.evaluate((id) => location.hash === `#/view/${id}`, order[i0 + dir]), 'arrow key: neighbour photo');
  ok(await page.evaluate((n) => history.length === n + 1, hist0), 'browsing does not fill the history');
  await page.keyboard.press(dir > 0 ? 'ArrowLeft' : 'ArrowRight');
  await shown(page);
  // rating from the viewer
  await page.keyboard.press('3');
  await page.waitForTimeout(500);
  ok((await state()).assets[cr2].exifInfo.rating === 3 && (await page.$$('#v-rating .star.on')).length === 3, 'rating with 3 in the viewer');
  // zoom: wheel zooms in and loads the full size; double click back
  const box = await page.locator('#v-stage').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  for (let k = 0; k < 6; k++) { await page.mouse.wheel(0, -400); await page.waitForTimeout(40); }
  await page.waitForFunction(() => document.querySelector('#v-img').dataset.full === '1', null, { timeout: 15000 }).catch(() => {});
  const z = await page.evaluate(() => [document.querySelector('#v-stage').classList.contains('zoomed'), document.querySelector('#v-img').src, document.querySelector('#v-img').dataset.full]);
  ok(z[0] && z[1].includes('size=fullsize'), 'wheel zoom, full size loaded ' + JSON.stringify(z));
  await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
  await page.waitForTimeout(400);
  ok(!(await page.evaluate(() => document.querySelector('#v-stage').classList.contains('zoomed'))), 'double click: fit again');
  // info + EXIF
  await page.keyboard.press('i');
  ok(await page.isVisible('#v-info') && (await page.textContent('#v-info')).includes('Canon'), 'I: photo info in the viewer');
  await page.keyboard.press('Shift+I');
  await page.waitForSelector('.exif-modal details:nth-of-type(2)');
  const groups = await page.$$eval('.exif-modal details summary', (ss) => ss.map((s) => s.firstChild.textContent));
  ok(groups[0] === 'Übersicht' && groups.includes('ExifIFD') && !groups.includes('System'), 'EXIF dialog: overview + exiftool groups ' + groups.slice(0, 6).join(','));
  await page.fill('.exif-search', 'ISO');
  const vis = await page.$$eval('.exif-modal tr:not(.hide)', (rs) => rs.map((r) => r.textContent));
  ok(vis.length > 0 && vis.every((t) => /iso/i.test(t)), `search filters the rows (${vis.length})`);
  await page.screenshot({ path: `${out}/viewer_exif.png` });
  await page.keyboard.press('Escape');
  await page.keyboard.press('i');
  // edit
  await page.keyboard.press('e');
  await page.waitForFunction(() => document.body.dataset.view === 'develop' && window.__darkroom.px);
  ok(await page.evaluate((id) => location.hash === `#/edit/${id}`, cr2), 'E: editor');
  const w0 = (await page.locator('#stage').boundingBox()).width;
  await page.keyboard.press('Tab');
  await page.waitForTimeout(300);
  const w1 = (await page.locator('#stage').boundingBox()).width;
  ok(await page.isHidden('#right') && await page.isHidden('#develop .side.left') && w1 > w0 + 400, `Tab hides the side panels (${Math.round(w0)} -> ${Math.round(w1)})`);
  await page.screenshot({ path: `${out}/editor_panels_off.png` });
  await page.click('#btn-panels');
  await page.waitForTimeout(300);
  ok(await page.isVisible('#right'), 'button shows them again');
  ok((await page.textContent('#exif-body')).includes('Canon'), 'editor: EXIF panel');
  await page.click('#btn-exif-all');
  await page.waitForSelector('.exif-modal details:nth-of-type(2)');
  ok(true, 'editor: all EXIF data');
  await page.keyboard.press('Escape');
  // back: editor -> viewer -> library (the photo is marked)
  await page.click('#m-back');
  await shown(page);
  ok(await page.evaluate((id) => location.hash === `#/view/${id}`, cr2), 'back: viewer');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => document.body.dataset.view === 'library');
  ok(await page.waitForFunction((id) => document.querySelector(`.cell[data-id="${id}"]`)?.classList.contains('selected'), cr2, { timeout: 10000 }).then(() => true, () => false), 'back in the library, photo marked');
  // setting: open straight in the editor
  await page.evaluate(() => document.querySelector('#btn-settings').click());
  await page.selectOption('#set-open', 'editor');
  await page.locator('.modal .actions button', { hasText: 'Fertig' }).click();
  await page.click('.cell[title="IMG_0001.CR2"]');
  await page.waitForFunction(() => document.body.dataset.view === 'develop');
  ok(true, 'setting "Editor": click opens the editor directly');
  await page.evaluate(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings')); s.openIn = 'viewer'; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
  await page.close();
}

// ---------------------------------------------------------------- phone
{
  const ctx = await browser.newContext({ ...devices['Pixel 7'] });
  const page = await ctx.newPage();
  watch(page);
  await page.goto(base + '/');
  await page.waitForSelector('#grid .cell img');
  const order = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.dataset.id));
  await page.locator('#grid .cell').first().tap();
  await shown(page);
  ok(await page.isVisible('#m-nav') && await page.isVisible('#btn-view-edit'), 'phone: viewer with the bottom navigation');
  // swipe to the next photo
  const box = await page.locator('#v-stage').boundingBox();
  const cdp = await ctx.newCDPSession(page);
  const touch = async (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y }] });
  const y = box.y + box.height / 2;
  await touch('touchStart', box.x + box.width * 0.8, y);
  for (let k = 1; k <= 8; k++) await touch('touchMove', box.x + box.width * (0.8 - k * 0.07), y);
  await touch('touchEnd');
  await page.waitForTimeout(400);
  await shown(page);
  ok(await page.evaluate((id) => location.hash === `#/view/${id}`, order[1]), 'phone: swipe to the next photo');
  await page.screenshot({ path: `${out}/viewer_mobile.png` });
  await page.waitForTimeout(1200); // a tap that stops Chrome's synthetic fling gives no click
  // edit, hide the editing bar
  await page.tap('#btn-view-edit');
  await page.waitForFunction(() => document.body.dataset.view === 'develop' && window.__darkroom.px);
  const h0 = (await page.locator('#stage').boundingBox()).height;
  ok(await page.isVisible('#m-bar') && await page.isVisible('#m-panels'), 'phone: editing bar + close button');
  await page.tap('#m-panels');
  await page.waitForTimeout(400);
  const h1 = (await page.locator('#stage').boundingBox()).height;
  ok(await page.isHidden('#m-bar') && h1 > h0 + 100, `phone: editing bar hidden, photo bigger (${Math.round(h0)} -> ${Math.round(h1)})`);
  await page.screenshot({ path: `${out}/editor_mobile_panels_off.png` });
  await page.tap('#m-panels');
  await page.waitForTimeout(300);
  ok(await page.isVisible('#m-bar'), 'phone: editing bar back');
  await page.tap('#m-back');
  await shown(page);
  await page.tap('#m-back');
  await page.waitForFunction(() => document.body.dataset.view === 'library');
  ok(await page.isVisible('#m-nav'), 'phone: back to the library');
  await ctx.close();
}
ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
await browser.close();
