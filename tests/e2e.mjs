// End-to-end UI test against the mock Immich. Usage: node tests/e2e.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1600, height: 950 } });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });

await page.goto(base);
await page.waitForSelector('.cell img');
await page.waitForTimeout(2500);
await shot('01-library');

await page.click('.cell[title="IMG_0001.CR2"]');
await page.click('#btn-view-edit'); // library -> viewer -> editor
await page.waitForFunction(() => window.__darkroom?.px && window.__darkroom.recipe && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 60000 });
await page.waitForTimeout(800);
await shot('02-develop-default');

// set some sliders through their text inputs
async function setSlider(panelTitle, label, value) {
  const scope = panelTitle ? page.locator('details.panel', { has: page.locator(`summary:has-text("${panelTitle}")`) }) : page;
  const row = scope.locator('.slider', { has: page.locator(`label:text-is("${label}")`) }).first();
  const val = row.locator('.val');
  await val.click(); await val.fill(String(value)); await val.press('Enter');
}
await page.click('summary:has-text("Grundeinstellungen") .sum-actions', { trial: true }).catch(() => {});
await page.click('button:has-text("Auto") >> nth=1'); // auto tone
await page.waitForTimeout(300);
await setSlider('', 'Tiefen', 45);
await setSlider('', 'Klarheit', 25);
await setSlider('', 'Dynamik', 25);
await page.waitForTimeout(500);
await shot('03-develop-edited');

// HSL + curve panels open
await page.click('summary:has-text("Gradationskurve")');
await page.locator('#curve').scrollIntoViewIfNeeded();
const cv = await page.locator('#curve').boundingBox();
await page.mouse.click(cv.x + cv.width * 0.25, cv.y + cv.height * 0.8);
await page.mouse.click(cv.x + cv.width * 0.75, cv.y + cv.height * 0.2);
await page.click('summary:has-text("Effekte")');
await setSlider('Effekte', 'Betrag', -35);
await page.waitForTimeout(400);
await shot('04-curve-vignette');

// crop tool: straighten + aspect
await page.click('#btn-crop');
await page.selectOption('#aspect', '1.5');
await page.locator('.slider', { has: page.locator('label:text-is("Winkel")') }).locator('.val').fill('3.5');
await page.locator('.slider', { has: page.locator('label:text-is("Winkel")') }).locator('.val').press('Enter');
await page.waitForTimeout(400);
await shot('05-crop');
await page.keyboard.press('Enter');
await page.waitForTimeout(400);
await shot('06-cropped');

// 1:1 tile from the server
await page.click('#btn-100');
await page.waitForFunction(() => !document.querySelector('#tile').classList.contains('hidden'), null, { timeout: 60000 });
await page.waitForTimeout(500);
await shot('07-zoom-100');
await page.click('#btn-fit');

// before/after
await page.keyboard.press('\\');
await page.waitForTimeout(300);
await shot('08-before');
await page.keyboard.press('\\');

// save
await page.click('#btn-save-more');
await shot('09a-save-menu');
await page.keyboard.press('Escape');
await page.click('#btn-save');
await page.waitForFunction(() => !window.__darkroom.saving && /gespeichert/i.test(document.querySelector('#toast').textContent), null, { timeout: 120000 });
console.log('toast:', await page.textContent('#toast'));
await shot('09-saved');

// JPEG with EXIF orientation
await page.goto(base + '/#/');
await page.waitForSelector('.cell img');
await page.click('.cell[title="PHONE_0003.jpg"]');
await page.click('#btn-view-edit'); // library -> viewer -> editor
await page.waitForFunction(() => window.__darkroom?.px && window.__darkroom.recipe && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 60000 });
await page.waitForTimeout(600);
await shot('10-jpeg');
console.log('errors:', JSON.stringify(errors));
await browser.close();
