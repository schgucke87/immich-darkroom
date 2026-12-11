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
async function save(mode) {
  await page.locator('#btn-save').click();
  await page.waitForSelector('#modal:not(.hidden)');
  if (mode) await page.locator(`#modal input[value=${mode}]`).check();
  await page.screenshot({ path: `${out}/save-${mode || 'new'}.png` });
  await page.locator('#modal button.primary').click();
  await page.waitForSelector('#modal.hidden', { state: 'attached', timeout: 90000 });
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
await save('duplicate');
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
await save('replace');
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
ok(!errs.length, 'no page errors ' + errs.join('; '));
await browser.close();
