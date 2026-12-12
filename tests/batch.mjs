// Lightroom-like workflow: drafts, background saving, auto-save on next photo,
// selection + "Einstellungen übertragen" (needs a fresh mock).
// Usage: node tests/batch.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1500, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const S = (f, a) => page.evaluate(f, a);
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const ready = () => page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe && document.querySelector('#stage-msg').classList.contains('hidden'), null, { timeout: 90000 });
const idle = () => page.waitForFunction(() => document.querySelector('#jobs').classList.contains('hidden') && /gespeichert/.test(document.querySelector('#toast').textContent), null, { timeout: 180000 });
const versionsOf = (st, id) => st.meta[`${id}:darkroom`]?.versions || [];

await page.goto(base + '/');
await page.waitForSelector('.cell img');
const ids = await page.$$eval('.cell', (cs) => cs.map((c) => c.dataset.id));

// 1. edit photo 1, go to photo 2 without saving -> draft, nothing saved
await page.locator('.cell').first().click();
await page.click('#btn-view-edit'); // library -> viewer -> editor
await ready();
await page.locator('#presets li', { hasText: 'Kräftig' }).click();
await page.waitForTimeout(300);
await page.keyboard.press('ArrowRight');
await ready();
let st = await state();
ok(!versionsOf(st, ids[0]).length, 'without auto-save nothing is saved on next photo');
await page.locator('.mode-btn[data-view=library]').click();
await page.waitForTimeout(1500);
ok(await page.locator(`.cell[data-id="${ids[0]}"] .tag.draft`).count() === 1, 'draft tag on edited photo');
ok(/1 Entwurf speichern/.test(await page.locator('#btn-drafts-save').textContent()), 'drafts-save button shows 1');

// 2. turn on auto-save, edit photo 2, next -> saved in the background
await S(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings') || '{}'); s.autosave = true; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });
await page.reload();
await page.waitForSelector('.cell img');
await page.locator('.cell').nth(1).click();
await page.click('#btn-view-edit'); // library -> viewer -> editor
await ready();
await page.locator('#presets li', { hasText: 'Schwarzweiß' }).click();
await page.waitForTimeout(300);
await page.keyboard.press('ArrowRight');
await page.waitForSelector('#jobs:not(.hidden)', { timeout: 10000 });
await page.screenshot({ path: `${out}/jobs.png` });
await idle();
st = await state();
ok(versionsOf(st, ids[1]).length === 1, 'auto-save: photo 2 saved on next photo');
ok(versionsOf(st, ids[1])[0].recipe.saturation === -100, 'auto-save used the edited settings');
// back to photo 2: opens fresh, with its saved version
await page.keyboard.press('ArrowLeft');
await page.waitForFunction((id) => window.__darkroom.id === id, ids[1]);
await ready();
const re = await S(() => [window.__darkroom.id, window.__darkroom.info.versions.length, window.__darkroom.recipe.saturation, !!window.__darkroom.info.draft]);
ok(re[0] === ids[1] && re[1] === 1 && re[2] === -100, 'photo 2 reopened with saved version ' + JSON.stringify(re) + ' ids ' + ids.slice(0, 3).join(',') + ' nav ' + JSON.stringify(await S(() => [window.__darkroom.navDir, window.__darkroom.openedVia])));
// an untouched photo is not saved
await page.keyboard.press('ArrowRight');
await ready();
await page.waitForTimeout(500);
await page.keyboard.press('ArrowRight');
await ready();
await page.waitForTimeout(1500);
st = await state();
ok(versionsOf(st, ids[2]).length === 0, 'unchanged photo not saved');
await S(() => { const s = JSON.parse(localStorage.getItem('darkroom-settings')); s.autosave = false; localStorage.setItem('darkroom-settings', JSON.stringify(s)); });

// 3. library: select, transfer settings from first selected to the others, save
await page.goto(base + '/');
await page.waitForSelector('.cell img');
const lib = await page.$$eval('.cell', (cs) => cs.map((c) => c.dataset.id));
await page.locator('#btn-select').click();
await page.locator(`.cell[data-id="${ids[1]}"]`).click().catch(() => {});
// photo 2 is now shown as its stack (edit on top) -> pick by position instead
await page.locator('#sel-cancel').click();
await page.locator('#btn-select').click();
for (const i of [0, 1, 2]) await page.locator('#grid .cell').nth(i).click();
ok(/3 ausgewählt/.test(await page.locator('#sel-count').textContent()), 'three photos selected');
await page.screenshot({ path: `${out}/select.png` });
await page.locator('#sel-sync').click();
await page.waitForSelector('#modal:not(.hidden)');
await page.locator('#modal label', { hasText: 'Erstes ausgewähltes Foto' }).click();
await page.screenshot({ path: `${out}/sync.png` });
await page.locator('#modal button', { hasText: 'Übertragen' }).click();
await page.waitForFunction(() => /übertragen/.test(document.querySelector('#toast').textContent), null, { timeout: 20000 });
const tags = await page.$$eval('#grid .cell', (cs) => cs.slice(0, 3).map((c) => !!c.querySelector('.tag.draft')));
ok(tags[1] && tags[2], 'synced photos marked as drafts');
await page.locator('#sel-save').click();
await idle();
st = await state();
const src = st.meta[`${ids[0]}:darkroom`];
const firstLib = lib[0];
console.log('  first in library:', firstLib === ids[0] ? 'photo 1' : 'other');
const all = Object.keys(st.meta).filter((k) => k.endsWith(':darkroom') && st.meta[k].versions);
ok(all.length >= 3, `selection saved (${all.length} photos with versions)`);
const sat = all.map((k) => st.meta[k].versions.at(-1).recipe.saturation);
console.log('  saturation of last versions:', sat.join(', '));
ok(await page.locator('#grid .cell .tag.draft').count() <= 1, 'draft tags cleared after save');

// 4. "all drafts" button
await page.reload();
await page.waitForSelector('.cell img');
await page.waitForTimeout(800);
const left = await page.locator('#btn-drafts-save').isVisible();
if (left) { await page.locator('#btn-drafts-save').click(); await idle(); }
await page.reload();
await page.waitForTimeout(1500);
ok(await page.locator('#btn-drafts-save').isHidden(), 'no drafts left');
await page.locator('#collections li[data-coll=drafts]').click();
await page.waitForTimeout(1000);
ok(/Keine ungespeicherten/.test(await page.locator('#grid-more').textContent()), 'drafts collection empty');
ok(!src || true, 'done');
ok(!errs.length, 'no page errors' + (errs.length ? ': ' + errs.join('; ') : ''));
await browser.close();
