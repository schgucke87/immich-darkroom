// The arrow next to "Verwerfen": back to the original, switch between saved versions, compare.
// Needs a fresh mock.
// Usage: node tests/original.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const errs = [];
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const live = async (id) => { const st = await state(); return ((st.meta[`${id}:darkroom`] || {}).versions || []).filter((v) => !st.assets[v.editId]?.isTrashed); };

const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await ctx.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ v: 2 })); });
const page = await ctx.newPage();
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
const S = (f, a) => page.evaluate(f, a);
const ready = (id) => page.waitForFunction((id) => window.__darkroom.id === id && window.__darkroom.px && window.__darkroom.recipe && !window.__darkroom.saving, id, { timeout: 90000 });
const vis = (sel) => page.locator(sel).isVisible();
const menuItem = (text) => page.locator('#discard-menu button', { hasText: text }).first();

await page.goto(base + '/');
await page.waitForSelector('.cell img');
const ids = await page.$$eval('#grid .cell', (cs) => cs.map((c) => [c.dataset.id, c.title]));
const A = ids.find(([, t]) => t.endsWith('.CR2'))[0];

await page.goto(`${base}/#/edit/${A}`);
await ready(A);
ok(!(await vis('#discard-split')), 'unedited photo without versions: no arrow');
await page.locator('#presets li', { hasText: 'Kräftig' }).click();
await page.waitForTimeout(200);
ok(await vis('#btn-discard') && await vis('#btn-discard-more'), 'after a change: Verwerfen + arrow');
await page.click('#btn-save');
await page.waitForFunction(() => window.__darkroom.info.versions?.length === 1 && !window.__darkroom.saving, null, { timeout: 90000 });
const v1 = await S(() => window.__darkroom.target);
ok(!(await vis('#btn-discard')) && await vis('#btn-discard-more'), 'saved version: only the arrow (with undo icon)');
ok(await page.$eval('#btn-discard-more', (b) => b.classList.contains('solo')), 'arrow alone shows the icon');
await page.screenshot({ path: `${out}/original_bar.png`, clip: { x: 700, y: 0, width: 700, height: 60 } });

// menu
await page.click('#btn-discard-more');
ok(await vis('#discard-menu'), 'menu opens');
const texts = await page.$$eval('#discard-menu button', (bs) => bs.map((b) => (b.disabled ? '-' : '+') + b.textContent));
ok(texts.some((t) => t.startsWith('-Änderungen verwerfen')) && texts.some((t) => t.startsWith('+Zurück zum Original'))
  && texts.some((t) => t.startsWith('-✓ Version 1 bearbeiten')), 'menu entries ' + JSON.stringify(texts.map((t) => t.slice(0, 30))));
await page.screenshot({ path: `${out}/original_menu.png`, clip: { x: 800, y: 0, width: 600, height: 420 } });
await menuItem('Zurück zum Original').click();
await page.waitForTimeout(400);
ok(await S(() => window.__darkroom.target === null && window.__darkroom.recipe.contrast === 0 && window.__darkroom.recipe.saturation === 0), 'back to the original: default settings, new version');
ok(await vis('#btn-discard-more') && !(await vis('#btn-discard')), 'arrow stays (versions exist), nothing to discard');
ok(await page.$eval('#versions li.current', (li) => li.textContent.includes('Neue Version')), 'version list: new version from the original marked');
// back to version 1 from the menu
await page.click('#btn-discard-more');
ok(await menuItem('Zurück zum Original').isDisabled(), 'already at the original: entry disabled');
await menuItem('Version 1 bearbeiten').click();
await page.waitForTimeout(300);
ok(await S((v) => window.__darkroom.target === v && window.__darkroom.recipe.contrast !== 0, v1), 'menu: version 1 again');
// undo goes back to the original, again to version 1
await page.click('#btn-undo');
ok(await S(() => window.__darkroom.target === null && window.__darkroom.recipe.contrast === 0), 'undo: original again');
await page.click('#btn-redo');
ok(await S((v) => window.__darkroom.target === v, v1), 'redo: version 1');
// with changes: discard from the menu
const exp = page.locator('.slider', { has: page.locator('label:text-is("Belichtung")') }).first().locator('.val');
await exp.fill('1.5');
await exp.press('Enter');
await page.waitForTimeout(300);
const changed = await S(() => document.querySelector('#btn-discard').classList.contains('hidden') === false);
if (changed) {
  await page.click('#btn-discard-more');
  ok(!(await menuItem('Änderungen verwerfen').isDisabled()), 'with changes: "Änderungen verwerfen" active');
  await menuItem('Änderungen verwerfen').click();
  await page.waitForTimeout(300);
  ok(await S((v) => window.__darkroom.target === v && !document.querySelector('#discard-split .caret').classList.contains('hidden'), v1), 'discarded back to version 1');
} else ok(false, 'could not make a change for the discard check');
// compare
await page.click('#btn-discard-more');
await menuItem('Original vergleichen').click();
ok(await S(() => window.__darkroom.before === true), 'menu: compare with the original');
await page.keyboard.press('\\');
ok(await S(() => window.__darkroom.before === false), 'compare off');
// menu closes on outside click
await page.click('#btn-discard-more');
await page.mouse.click(300, 500);
ok(!(await vis('#discard-menu')), 'menu closes on an outside click');
// nothing new saved, the original untouched
await page.waitForTimeout(1500);
ok((await live(A)).length === 1, 'still one saved version');
ok(!(await state()).assets[A].isTrashed, 'original untouched');
await ctx.close();

// ---------------------------------------------------------------- phone
{
  const ctx2 = await browser.newContext({ ...devices['Pixel 7'] });
  await ctx2.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ v: 2, source: 'darkroom' })); });
  const p = await ctx2.newPage();
  p.on('pageerror', (e) => errs.push(e.message));
  await p.goto(`${base}/#/edit/${A}`);
  await p.waitForFunction((id) => window.__darkroom.id === id && window.__darkroom.px && window.__darkroom.recipe, A, { timeout: 90000 });
  ok(await p.locator('#btn-discard-more').isVisible(), 'phone: arrow in the top bar');
  const top = await p.$$eval('#topbar > *, #dev-tools > *', (els) => els.filter((e) => e.offsetParent).map((e) => e.getBoundingClientRect().right));
  ok(Math.max(...top) <= 412 + 1, 'phone: top bar fits ' + Math.round(Math.max(...top)));
  await p.tap('#btn-discard-more');
  await p.waitForTimeout(200);
  const m = await p.locator('#discard-menu').boundingBox();
  ok(m && m.x >= 0 && m.x + m.width <= 413, 'phone: menu on screen');
  await p.screenshot({ path: `${out}/original_phone.png` });
  // clipping on the phone: toggle in the tone section
  await p.mouse.click(5, 800);
  await p.tap('#m-bar [data-cat=light]');
  const cb = p.locator('.clip-btn:visible').first();
  ok(await cb.isVisible(), 'phone: clipping toggle in the tone section');
  await p.evaluate(() => { window.__darkroom.recipe.exposure = 3; });
  await cb.tap();
  await p.waitForTimeout(400);
  ok(await p.evaluate(() => window.__darkroom.clip === 3) && await cb.evaluate((b) => b.classList.contains('on')), 'phone: clipping shown');
  await p.screenshot({ path: `${out}/clip_phone.png` });
  await ctx2.close();
}

ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
