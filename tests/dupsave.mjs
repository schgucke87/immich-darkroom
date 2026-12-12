// Background save + quick "back" (Android back button) must not store a second,
// identical version; versions can be deleted. Needs a fresh mock.
// Usage: node tests/dupsave.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const ctx = await browser.newContext({ viewport: { width: 1400, height: 900 } });
await ctx.addInitScript(() => { if (!localStorage.getItem('darkroom-settings')) localStorage.setItem('darkroom-settings', JSON.stringify({ autosave: true, v: 2 })); });
const page = await ctx.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
page.on('dialog', (d) => d.accept());
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const S = (f, a) => page.evaluate(f, a);
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const meta = async (id) => (await state()).meta[`${id}:darkroom`] || {};
const live = async (id) => { const st = await state(); return ((st.meta[`${id}:darkroom`] || {}).versions || []).filter((v) => !st.assets[v.editId]?.isTrashed); };
const ready = (id) => page.waitForFunction((id) => window.__darkroom.id === id && window.__darkroom.px && window.__darkroom.recipe && !window.__darkroom.saving, id, { timeout: 90000 });
async function idle() {
  await page.waitForFunction(() => !window.__darkroom.saving, null, { timeout: 90000 }).catch(() => {});
  await page.waitForTimeout(800); // a save may still be on its way to the queue
  for (let i = 0; i < 240; i++) {
    const j = await (await fetch(`${base}/api/batch`)).json();
    if (!j.pending) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error('background saves did not finish');
}

await page.goto(base + '/');
await page.waitForSelector('.cell img');
const ids = await page.$$eval('#grid .cell', (cs) => cs.map((c) => [c.dataset.id, c.title]));
const A = ids.find(([, t]) => t.endsWith('.CR2'))[0];
const B = ids.find(([i]) => i !== A)[0];

// 1) edit A, go to B, press "back" right away (A is still being saved), leave again
await page.goto(`${base}/#/edit/${A}`);
await ready(A);
await page.locator('#presets li', { hasText: 'Kräftig' }).click();
await page.waitForTimeout(200);
await S((b) => { location.hash = `#/edit/${b}`; }, B);
await page.waitForTimeout(30);
await page.goBack();
await ready(A);
await page.waitForTimeout(300);
await S((b) => { location.hash = `#/edit/${b}`; }, B);
await ready(B);
await page.waitForTimeout(300);
await page.goBack();
await ready(A);
await S((b) => { location.hash = `#/edit/${b}`; }, B);
await ready(B);
await idle();
let vs = await live(A);
ok(vs.length === 1, `back while saving: one version (${vs.length})`);

// 2) server: a draft identical to a saved version is not saved again
const rec = (await meta(A)).versions[0].recipe;
await fetch(`${base}/api/draft/${A}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: rec, editId: null }) });
await fetch(`${base}/api/batch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [A] }) });
await idle();
vs = await live(A);
ok(vs.length === 1, `identical draft not saved again (${vs.length})`);
ok(!(await (await fetch(`${base}/api/asset/${A}`)).json()).draft, 'its draft is gone');

// 3) a stale draft that equals a version opens as that version
await fetch(`${base}/api/draft/${A}`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ recipe: rec, editId: null }) });
await page.goto(`${base}/#/edit/${A}`);
await page.reload();
await ready(A);
ok(await S((v) => window.__darkroom.target === v, vs[0].editId), 'stale draft -> opened as Version 1');
await S((b) => { location.hash = `#/edit/${b}`; }, B);
await ready(B);
await idle();
ok((await live(A)).length === 1, 'leaving it saves nothing');

// 4) delete versions
await page.goto(`${base}/#/edit/${A}`);
await ready(A);
await page.locator('#presets li', { hasText: 'Schwarzweiß' }).click();
await page.locator('#btn-save-more').click();
await page.locator('#save-menu button', { hasText: 'Als Duplikat speichern' }).first().click();
await page.waitForFunction(() => !window.__darkroom.saving && window.__darkroom.info.versions.length === 2, null, { timeout: 90000 });
vs = await live(A);
const [v1, v2] = vs.map((v) => v.editId);
ok(vs.length === 2 && await S((v) => window.__darkroom.target === v, v2), 'two versions, editing version 2');
await page.screenshot({ path: `${out}/versions_delete.png` });
await page.locator('#versions li', { hasText: 'Version 2' }).locator('.v-del').click();
await page.waitForFunction(() => window.__darkroom.info.versions.length === 1, null, { timeout: 30000 });
let st = await state();
let stack = Object.values(st.stacks).find((s) => (s.assets || []).includes(A));
ok(st.assets[v2].isTrashed && !st.assets[v1].isTrashed && !st.assets[A].isTrashed, 'version 2 in the trash, version 1 and the original kept');
ok(stack && stack.primaryAssetId === v1, 'stack: version 1 on top again');
ok((await meta(A)).editId === v1 && (await meta(A)).versions.length === 1, 'metadata updated');
ok(await S((v) => window.__darkroom.target === v && window.__darkroom.recipe.saturation !== -100, v1), 'editor switched to version 1');
ok(await page.locator('#versions li').count() === 2, 'list: version 1 + new');
await page.locator('#versions li', { hasText: 'Version 1' }).locator('.v-del').click();
await page.waitForFunction(() => window.__darkroom.info.versions.length === 0, null, { timeout: 30000 });
st = await state();
stack = Object.values(st.stacks).find((s) => (s.assets || []).includes(A) && (s.assets || []).filter((i) => !st.assets[i]?.isTrashed).length > 1);
ok(st.assets[v1].isTrashed && !stack, 'last version deleted, no stack left');
ok(await page.locator('#versions-panel').isHidden() && await S(() => window.__darkroom.target === null), 'no versions left: panel hidden, editing a new version');
ok(!st.assets[A].isTrashed, 'original never touched');
// 5) "Verwerfen": back to the saved state, nothing is saved
await page.goto(`${base}/#/edit/${B}`);
await ready(B);
ok(await page.locator('#btn-discard').isHidden(), 'discard hidden without changes');
await page.locator('#presets li', { hasText: 'Kräftig' }).click();
await page.waitForTimeout(1600); // draft written
ok(await page.locator('#btn-discard').isVisible(), 'discard shown after a change');
ok(!!(await (await fetch(`${base}/api/asset/${B}`)).json()).draft, 'draft stored');
await page.locator('#btn-discard').click();
await page.waitForTimeout(600);
ok(await S(() => JSON.stringify(window.__darkroom.recipe.saturation) === '0' && window.__darkroom.recipe.contrast === 0), 'settings back to the unedited photo');
ok(await page.locator('#btn-discard').isHidden(), 'discard hidden again');
ok(!(await (await fetch(`${base}/api/asset/${B}`)).json()).draft, 'draft removed');
await page.locator('#btn-undo').click();
ok(await S(() => window.__darkroom.recipe.contrast !== 0), 'undo brings the changes back');
await page.locator('#btn-discard').click();
await S((a) => { location.hash = `#/edit/${a}`; }, A);
await ready(A);
await idle();
ok((await live(B)).length === 0, 'nothing saved after discarding (autosave on)');
// 6) photo info overlay: I / the (i) button on the photo
ok(await page.locator('#photo-info').isHidden(), 'photo info hidden by default');
await page.keyboard.press('i');
const info = await page.textContent('#photo-info');
ok(await page.locator('#photo-info').isVisible() && info.includes('Canon') && info.includes('×') && info.includes('MB'), 'photo info with camera, size, file: ' + info);
await page.locator('#btn-info').click();
ok(await page.locator('#photo-info').isHidden() && await S(() => window.__darkroom.recipe && true), 'button hides it again (no gesture on the photo)');
ok(errs.length === 0, 'no page errors ' + errs.join(' | '));
await browser.close();
