// Lens profile correction, manual lens corrections, Transform / Upright (needs a fresh mock).
// Usage: node tests/optics.mjs <outdir>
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
await page.waitForFunction(() => window.__darkroom.lens);
const info = await page.textContent('#lens-info');
ok(info.includes('24-105') && info.includes('erkannt'), 'lens detected from EXIF: ' + info.slice(0, 60));
await openPanel('Objektivkorrekturen');
await page.waitForTimeout(300);
const p0 = await pixels();
await page.locator('.check-row', { hasText: 'Profilkorrektur aktivieren' }).click();
await page.waitForTimeout(600);
const p1 = await pixels();
ok(diff(p0, p1) > 1, `profile correction changes the preview (${diff(p0, p1).toFixed(2)})`);
ok(await page.evaluate(() => window.__darkroom.recipe.lens.profile === true), 'recipe.lens.profile on');
// corners get brighter (vignetting correction)
const corner = (p) => (p[0] + p[1] + p[2]) / 3;
ok(corner(p1) > corner(p0), `corner brighter after vignetting correction (${corner(p0)} -> ${corner(p1)})`);
// manual distortion slider
await page.evaluate(() => { const S = window.__darkroom; S.recipe.lens.manual = 40; });
await page.locator('#panels .slider', { hasText: 'Rot/Cyan-Saum' }).locator('input.val').fill('50');
await page.keyboard.press('Enter');
await page.waitForTimeout(500);
ok(diff(p1, await pixels()) > 0.5, 'manual corrections change the preview');
// lens picker
await page.locator('#lens-info a').click();
await page.fill('.lens-pick input', 'nikkor z 24-70');
await page.waitForSelector('.pick-list li');
await page.locator('.pick-list li').first().click();
await page.waitForFunction(() => window.__darkroom.lensKey?.includes('Nikon'));
ok((await page.textContent('#lens-info')).includes('gewählt'), 'lens chosen by hand');
await page.locator('#lens-info a').click();
await page.locator('.lens-pick button', { hasText: 'Automatisch erkennen' }).click();
await page.waitForFunction(() => !window.__darkroom.recipe.lens.lensId && window.__darkroom.lens?.profile?.lens.includes('24-105'));
ok(true, 'back to automatic lens');
// transform
await openPanel('Transformieren');
await page.locator('#panels .slider', { hasText: 'Vertikal' }).first().locator('input.val').fill('40');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
ok(await page.evaluate(() => window.__darkroom.recipe.geometry.persp.v === 40), 'vertical transform set');
await page.locator('.check-row', { hasText: 'Zuschnitt beschränken' }).click();
await page.waitForTimeout(300);
const crop = await page.evaluate(() => window.__darkroom.recipe.geometry.crop);
ok(crop[2] < 0.999 && crop[3] < 0.999, 'constrain crop shrinks the crop: ' + crop.map((x) => x.toFixed(3)));
await page.locator('#panels button', { hasText: 'Auto' }).filter({ hasText: /^Auto$/ }).last().click();
await page.waitForFunction(() => window.__darkroom.history.at(-1)?.label === 'Upright' || document.querySelector('#toast')?.textContent.includes('Upright'), null, { timeout: 30000 });
const g = await page.evaluate(() => window.__darkroom.recipe.geometry);
ok(Math.abs(g.persp.v) < 100 && Math.abs(g.angle) <= 45, `upright result v=${g.persp.v} h=${g.persp.h} angle=${g.angle}`);
await page.screenshot({ path: `${out}/optics.png` });
// save with all of it: server render must work
await page.keyboard.press('Control+s');
await page.waitForFunction(() => document.querySelector('#toast')?.textContent.includes('gespeichert'), null, { timeout: 120000 });
ok(true, 'saved: ' + await page.textContent('#toast'));
ok(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
await browser.close();
