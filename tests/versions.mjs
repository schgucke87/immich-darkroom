// Versions / "Als Duplikat speichern" against the mock Immich (needs a fresh mock).
// Usage: node tests/versions.mjs <outdir>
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
const ready = () => page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe && !window.__darkroom.saving, null, { timeout: 60000 });
// mode: null = main button; otherwise the menu entry with this label
async function save(item) {
  if (!item) await page.locator('#btn-save').click();
  else {
    await page.locator('#btn-save-more').click();
    await page.waitForSelector('#save-menu:not(.hidden)');
    await page.screenshot({ path: `${out}/menu-${item.replace(/\W+/g, '_')}.png` });
    await page.locator('#save-menu button', { hasText: item }).first().click();
  }
  await page.waitForFunction(() => !window.__darkroom.saving && /gespeichert/i.test(document.querySelector('#toast').textContent), null, { timeout: 90000 });
  await page.evaluate(() => { document.querySelector('#toast').textContent = ''; });
  await page.waitForTimeout(300);
}
const preset = (n) => page.locator('#presets li', { hasText: n }).click();

await page.goto(base + '/');
await page.waitForSelector('.cell img');
const orig = await page.locator('.cell[title$=".CR2"]').first().getAttribute('data-id');
await page.goto(`${base}/#/edit/${orig}`);
await ready();
ok(await page.locator('#versions-panel').isHidden(), 'no versions panel before first save');
await preset('Kräftig');
await save();
let st = await state();
let meta = st.meta[`${orig}:darkroom`];
ok(meta.versions?.length === 1 && meta.versions[0].n === 1, 'first save -> version 1');
const v1 = meta.versions[0].editId;

await preset('Schwarzweiß');
await save('Als Duplikat speichern');
st = await state();
meta = st.meta[`${orig}:darkroom`];
ok(meta.versions.length === 2 && meta.versions[1].n === 2, 'duplicate -> version 2 added');
const v2 = meta.versions[1].editId;
ok(!st.assets[v1]?.isTrashed, 'version 1 kept');
ok(st.assets[v2]?.originalFileName.endsWith('_edit2.jpg'), 'version 2 filename _edit2');
const stack = Object.values(st.stacks).find((s) => (s.assets || []).includes(orig));
ok(stack && stack.assets.includes(v1) && stack.assets.includes(v2) && stack.primaryAssetId === v2, 'stack holds original + both versions, newest on top');
ok(await page.locator('#versions li').count() === 3, 'versions list shows 2 versions + new');
await page.screenshot({ path: `${out}/versions.png` });

// switch to version 1, change it, update it in place
await page.locator('#versions li', { hasText: 'Version 1' }).click();
ok(await S(() => window.__darkroom.recipe.saturation) !== -100 && await S((v) => window.__darkroom.target === v, v1), 'version 1 loaded with its own settings');
await S(() => { const s = window.__darkroom; s.recipe.exposure = 0.42; });
await save();
st = await state();
meta = st.meta[`${orig}:darkroom`];
const nv1 = meta.versions.find((v) => v.n === 1);
ok(meta.versions.length === 2 && nv1.editId !== v1 && nv1.recipe.exposure === 0.42, 'update replaced version 1');
ok(st.assets[v1]?.isTrashed && !st.assets[v2]?.isTrashed, 'old v1 trashed, v2 untouched');

// open version 2 directly -> original with version 2
await page.goto(`${base}/#/edit/${v2}`);
await page.waitForFunction((o) => window.__darkroom.id === o, orig, { timeout: 30000 });
await ready();
ok(await S((v) => window.__darkroom.target === v && window.__darkroom.recipe.saturation === -100, v2), 'opening an edit loads its version');

// draft keeps the version it belongs to
await S(() => { window.__darkroom.recipe.contrast = 33; });
await page.evaluate(() => fetch(`/api/draft/${window.__darkroom.id}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: window.__darkroom.recipe, editId: window.__darkroom.target }) }));
await page.reload();
await ready();
ok(await S((v) => window.__darkroom.target === v && window.__darkroom.recipe.contrast === 33, v2), 'draft restored for version 2');

// trash version 2 in Immich -> disappears
await fetch(`${mock}/api/assets`, { method: 'DELETE', headers: { 'content-type': 'application/json', 'x-api-key': 'test-key' }, body: JSON.stringify({ ids: [v2], force: false }) });
await page.goto(`${base}/#/`); await page.goto(`${base}/#/edit/${orig}`);
await page.reload(); await ready();
ok(await S(() => window.__darkroom.info.versions.length) === 1, 'trashed version is dropped from the list');

// ---------------------------------------------------------------- stacking choice + library view
const libNames = async () => {
  await page.goto(`${base}/#/`); await page.reload();
  await page.waitForSelector('.cell img');
  await page.waitForTimeout(300);
  return page.$$eval('.cell', (cs) => cs.map((c) => c.title + (c.querySelector('.tag:not(.raw)')?.textContent ? ' ' + c.querySelector('.tag:not(.raw)').textContent : '')));
};
let names = await libNames();
ok(!names.includes('IMG_0001.CR2') && names.some((n) => n.startsWith('IMG_0001_edit.jpg ▤')), 'library: stacked original hidden, edit shown with stack count');
const phone = await page.locator('.cell[title="PHONE_0003.jpg"]').getAttribute('data-id');
await page.goto(`${base}/#/edit/${phone}`); await ready();
await preset('Kräftig');
await save('Als eigenständiges Foto speichern');
st = await state();
meta = st.meta[`${phone}:darkroom`];
const p1 = meta.versions[0].editId;
ok(meta.versions[0].stacked === false && !Object.values(st.stacks).some((x) => x.assets.includes(phone) || x.assets.includes(p1)), 'unedited photo saved as separate photo, no stack');
names = await libNames();
ok(names.includes('PHONE_0003.jpg') && names.includes('PHONE_0003_edit.jpg'), 'library shows original and separate edit');
await page.goto(`${base}/#/edit/${phone}`); await ready();
await preset('Schwarzweiß');
await page.locator('#versions li', { hasText: 'Neue Version' }).click();
await preset('Schwarzweiß');
await save();
st = await state();
const p2 = st.meta[`${phone}:darkroom`].versions[1].editId;
let ps = Object.values(st.stacks).find((x) => x.assets.includes(phone));
ok(ps && ps.primaryAssetId === p2 && !ps.assets.includes(p1), 'stacked duplicate: stack [v2, original], separate v1 stays out');
await page.reload(); await ready();
ok(await S((v) => window.__darkroom.target === v, p2), 'editing v2');
await save('Duplikat als eigenständiges Foto');
st = await state();
meta = st.meta[`${phone}:darkroom`];
ps = Object.values(st.stacks).find((x) => x.assets.includes(phone));
const p3 = meta.versions[2]?.editId;
ok(meta.versions.length === 3 && meta.versions[2].stacked === false && ps && ps.primaryAssetId === p2 && !ps.assets.includes(p3), 'unstacked duplicate of v2 stays out of the stack');
names = await libNames();
ok(!names.includes('PHONE_0003.jpg') && ['PHONE_0003_edit.jpg', 'PHONE_0003_edit3.jpg'].every((n) => names.includes(n)) && names.some((n) => n.startsWith('PHONE_0003_edit2.jpg ▤')), 'library: stack shown once, separate versions next to it');
await page.screenshot({ path: `${out}/library.png` });

ok(!errs.length, 'no page errors ' + errs.join('; '));
await browser.close();
