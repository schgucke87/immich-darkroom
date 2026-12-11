// Keywords + description, export to files, compare view (needs a fresh mock).
// Usage: node tests/manage.mjs <outdir>
import { createRequire } from 'node:module';
import { writeFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n);
const settle = async () => { await page.waitForTimeout(300); await page.waitForFunction(() => !window.__darkroom.lib.loading); await page.waitForTimeout(150); };

await page.goto(base + '/');
await page.waitForSelector('.cell img');

// ---- bulk keywords from the library selection
await page.click('#btn-select');
await page.click('.cell[title="IMG_0001.CR2"]');
await page.click('.cell[title="PHONE_0003.jpg"]');
await page.click('#sel-kw');
await page.fill('.kw-dialog input[type=text]', 'Urlaub/Italien, Familie');
await page.click('.kw-dialog label.check input');
await page.fill('.kw-dialog textarea', 'Sommer 2023');
await page.click('.kw-dialog .actions .primary');
await page.waitForTimeout(600);
let st = await state();
const tagsOf = (a) => a.tags.map((t) => t.value).sort();
let cr2 = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_0001.CR2');
let jpg = Object.values(st.assets).find((a) => a.originalFileName === 'PHONE_0003.jpg');
ok(JSON.stringify(tagsOf(cr2)) === '["Familie","Urlaub/Italien"]' && JSON.stringify(tagsOf(jpg)) === '["Familie","Urlaub/Italien"]', 'bulk tags added to both photos');
ok(cr2.exifInfo.description === 'Sommer 2023' && jpg.exifInfo.description === 'Sommer 2023', 'bulk description');
ok(!(await byName('DSC_0002.NEF')).tags.length, 'unselected photo untouched');

// ---- compare view (2 photos selected)
ok(!(await page.isDisabled('#sel-compare')), 'compare enabled for 2 photos');
await page.click('#sel-compare');
await page.waitForSelector('#compare .cmp-pane img');
await page.waitForFunction(() => [...document.querySelectorAll('#compare img')].every((i) => i.naturalWidth > 0));
ok((await page.$$('#compare .cmp-pane')).length === 2, 'two panes');
await page.keyboard.press('4');
await page.waitForTimeout(500);
const firstName = await page.textContent('#compare .cmp-pane.active .cmp-name');
ok((await byName(firstName)).exifInfo.rating === 4 && (await page.$$('#compare .cmp-pane.active .star.on')).length === 4, 'key 4 rates the active pane');
await page.keyboard.press('ArrowRight');
await page.keyboard.press('x');
await page.waitForTimeout(500);
const second = await page.textContent('#compare .cmp-pane.active .cmp-name');
ok(second !== firstName && (await byName(second)).exifInfo.rating === -1, 'arrow + X rejects the second photo');
// synced zoom: wheel on pane 1 zooms pane 2 too
const vp = await page.$('#compare .cmp-pane:first-child .cmp-vp');
const b = await vp.boundingBox();
await page.mouse.move(b.x + b.width * 0.3, b.y + b.height * 0.3);
await page.mouse.wheel(0, -400);
await page.waitForTimeout(200);
const zooms = await page.$$eval('#compare .cmp-zoom', (z) => z.map((x) => x.textContent));
ok(zooms[0] && zooms[0] === zooms[1], `zoom coupled (${zooms.join(' / ')})`);
await page.mouse.down(); await page.mouse.move(b.x + b.width * 0.5, b.y + b.height * 0.5, { steps: 4 }); await page.mouse.up();
const tf = await page.$$eval('#compare img', (im) => im.map((i) => i.style.transform));
ok(tf[0] !== '' && tf[1] !== '' && tf.every((t) => t.includes('scale')), 'panned both');
await page.screenshot({ path: `${out}/compare.png` });
await page.keyboard.press('Escape');
ok(!(await page.$('#compare')), 'Esc closes the compare view');
ok((await page.textContent(`.cell[title="${firstName}"] .stars`)) === '★★★★', 'grid shows the rating from the compare view');

// ---- tag filter
await page.click('#sel-cancel');
await page.click('#btn-filter');
const tagSel = page.locator('#filter-panel label', { hasText: 'Stichwort' }).locator('select');
await page.waitForFunction(() => [...document.querySelectorAll('#filter-panel select')].some((s) => [...s.options].some((o) => o.text === 'Familie')));
await tagSel.selectOption({ label: 'Familie' });
await settle();
let names = await page.$$eval('#grid .cell', (cs) => cs.map((c) => c.title).sort());
ok(JSON.stringify(names) === '["IMG_0001.CR2","PHONE_0003.jpg"]', 'tag filter: ' + names.join(','));
ok((await page.textContent('#filter-sum')).includes('# Familie'), 'filter summary shows the tag');
await tagSel.selectOption('');
await settle();
await page.click('#btn-filter');

// ---- develop: keywords panel
cr2 = await byName('IMG_0001.CR2');
await page.goto(`${base}/#/edit/${cr2.id}`);
await page.waitForFunction(() => window.__darkroom.px);
await page.waitForSelector('#kw-body .album-chip');
ok((await page.$$eval('#kw-body .album-chip', (c) => c.map((x) => x.textContent.replace('×', '')))).join(',') === 'Familie,Italien', 'develop shows the tags');
ok((await page.inputValue('#kw-body textarea')) === 'Sommer 2023', 'develop shows the description');
await page.fill('#kw-body .kw-input', 'Rathaus');
await page.keyboard.press('Enter');
await page.waitForTimeout(500);
ok(tagsOf(await byName('IMG_0001.CR2')).includes('Rathaus'), 'tag added in develop');
await page.locator('#kw-body .album-chip', { hasText: 'Familie' }).locator('.x').click();
await page.waitForTimeout(500);
ok(!tagsOf(await byName('IMG_0001.CR2')).includes('Familie'), 'tag removed in develop');
await page.fill('#kw-body textarea', 'Rathausuhr');
await page.click('#kw-body .album-chips'); // blur
await page.locator('#stage').click({ position: { x: 5, y: 5 } }).catch(() => {});
await page.waitForTimeout(500);
ok((await byName('IMG_0001.CR2')).exifInfo.description === 'Rathausuhr', 'description saved on blur');
ok(!(await page.evaluate(() => window.__darkroom.recipe.exposure)), 'typing did not trigger shortcuts');

// ---- save keeps tags on the new version
await page.evaluate(() => { const d = window.__darkroom; d.recipe.exposure = 0.5; });
await page.click('#btn-save');
await page.waitForFunction(() => !window.__darkroom.saving, null, { timeout: 120000 });
await page.waitForTimeout(500);
st = await state();
const edit = Object.values(st.assets).find((a) => a.originalFileName === 'IMG_0001_edit.jpg');
ok(edit && JSON.stringify(tagsOf(edit)) === '["Rathaus","Urlaub/Italien"]', 'saved version got the tags: ' + (edit && tagsOf(edit)));
ok(edit && edit.exifInfo.description === 'Rathausuhr' && edit.exifInfo.rating === 4, 'saved version got description + rating');

// ---- export from develop (current, unsaved changes) with watermark
await page.evaluate(() => { const d = window.__darkroom; d.recipe.exposure = -1; });
await page.keyboard.press('Control+Shift+E');
await page.waitForSelector('.export-dialog');
await page.selectOption('.export-dialog select >> nth=1', '1080');
await page.fill('.export-dialog input[placeholder^="©"]', '© Test');
const dl1 = page.waitForEvent('download', { timeout: 120000 });
await page.click('.export-dialog .actions .primary');
const d1 = await dl1;
const p1 = `${out}/export-one.jpg`;
await d1.saveAs(p1);
ok(d1.suggestedFilename() === 'IMG_0001.jpg', 'single export file name: ' + d1.suggestedFilename());
writeFileSync(`${out}/export-one.name`, d1.suggestedFilename());
await page.waitForSelector('.export-dialog a.button');
ok((await page.textContent('.export-dialog .hint')).includes('Fertig'), 'dialog shows done');
await page.keyboard.press('Escape');

// ---- export many from the library -> ZIP
await page.goto(base + '/');
await page.waitForSelector('.cell img');
await page.click('#btn-select');
await page.click('#sel-all');
await page.click('#sel-export');
await page.selectOption('.export-dialog select >> nth=0', 'jpeg');
await page.selectOption('.export-dialog select >> nth=1', '1080');
await page.fill('.export-dialog input[placeholder^="©"]', '');
await page.fill('.export-dialog input[placeholder^="z. B."]', '_web');
const dl2 = page.waitForEvent('download', { timeout: 180000 });
await page.click('.export-dialog .actions .primary');
const d2 = await dl2;
await d2.saveAs(`${out}/export-many.zip`);
ok(/^darkroom-export-.*\.zip$/.test(d2.suggestedFilename()), 'many -> zip: ' + d2.suggestedFilename());
await page.screenshot({ path: `${out}/export-dialog.png` });
await page.keyboard.press('Escape');

ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
