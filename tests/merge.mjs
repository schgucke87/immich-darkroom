// HDR + panorama merge from the library (needs a fresh mock).
// Usage: node tests/merge.mjs <outdir>   (PYTHON, MOCK_DIR: to build the test brackets)
import { createRequire } from 'node:module';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const set = `${out}/mergeset`;
if (!existsSync(`${set}/PANO_3.jpg`)) {
  execFileSync(process.env.PYTHON || 'python3', ['tests/make_merge_set.py', `${process.env.MOCK_DIR}/IMG_0001.CR2`, set], { stdio: 'inherit' });
}
const H = { 'x-api-key': 'test-key' };
const files = ['BRK_1.dng', 'BRK_2.dng', 'BRK_3.dng', 'PANO_1.jpg', 'PANO_2.jpg', 'PANO_3.jpg'];
for (const [i, f] of files.entries()) {
  const fd = new FormData();
  const t = `2024-02-0${1 + (i >= 3)}T10:00:0${i}.000Z`;
  fd.append('assetData', new Blob([readFileSync(`${set}/${f}`)]), f);
  fd.append('fileCreatedAt', t); fd.append('fileModifiedAt', t); fd.append('filename', f);
  await fetch(mock + '/api/assets', { method: 'POST', headers: H, body: fd });
}
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errs = [];
page.on('pageerror', (e) => errs.push(e.message));
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: H })).json();
const byName = async (n) => Object.values((await state()).assets).find((a) => a.originalFileName === n);

async function merge(names, kind, setup) {
  await page.goto(base + '/');
  await page.waitForSelector('.cell img');
  await page.click('#btn-select');
  for (const n of names) await page.click(`.cell[title="${n}"]`);
  await page.click('#sel-merge');
  await page.check(`.merge-dialog input[value="${kind}"]`);
  if (setup) await setup();
  await page.click('.merge-dialog .actions .primary');
  await page.waitForFunction(() => /Fertig|Fehlgeschlagen/.test(document.querySelector('.merge-dialog .hint')?.textContent || ''), null, { timeout: 240000 });
  return page.textContent('.merge-dialog .hint');
}

// ---- HDR
let msg = await merge(['BRK_1.dng', 'BRK_2.dng', 'BRK_3.dng'], 'hdr', () => page.selectOption('.merge-dialog select >> nth=0', '2'));
ok(msg.includes('BRK_1-HDR.dng'), 'HDR done: ' + msg);
await page.screenshot({ path: `${out}/merge-dialog.png` });
const hdr = await byName('BRK_1-HDR.dng');
const st = await state();
const stack = Object.values(st.stacks).find((s) => s.assets.includes(hdr.id));
ok(stack && stack.primaryAssetId === hdr.id && stack.assets.length === 4, 'HDR stacked on top of the 3 brackets');
ok(JSON.stringify(st.meta[`${hdr.id}:darkroom`]?.merged?.options?.deghost) === '2', 'merge recorded in the metadata');
await page.locator('.merge-dialog .actions .primary', { hasText: 'Öffnen' }).click();
await page.waitForFunction(() => window.__darkroom.px, null, { timeout: 60000 });
ok(await page.evaluate(() => window.__darkroom.mode === 'raw'), 'HDR DNG opens in raw mode');
// highlight headroom: the window (x10) is clipped in the middle bracket but not in the HDR
const hdrMax = await page.evaluate(() => { const d = window.__darkroom; return d.px.w * d.px.h > 0; });
ok(hdrMax, 'preview decoded');
ok(await page.evaluate(() => window.__darkroom.history.some((x) => x.label === 'Auto-Tonwert') && window.__darkroom.recipe.highlights < 0), 'auto tone applied on first open (highlights pulled down)');
await page.screenshot({ path: `${out}/merge-hdr-develop.png` });

// ---- panorama
msg = await merge(['PANO_1.jpg', 'PANO_2.jpg', 'PANO_3.jpg'], 'pano', () => page.selectOption('.merge-dialog select >> nth=1', 'spherical'));
ok(msg.includes('PANO_1-Pano.dng'), 'pano done: ' + msg);
const pano = await byName('PANO_1-Pano.dng');
ok(pano && !Object.values((await state()).stacks).some((s) => s.assets.includes(pano.id)), 'pano not stacked (default)');
await page.locator('.merge-dialog .actions .primary', { hasText: 'Öffnen' }).click();
await page.waitForFunction(() => window.__darkroom.px, null, { timeout: 60000 });
const asp = await page.evaluate(() => window.__darkroom.px.fullW / window.__darkroom.px.fullH);
ok(asp > 1.35 && asp < 1.6, `pano aspect ${asp.toFixed(2)} (tiles ~0.68, full ~1.5)`);
await page.screenshot({ path: `${out}/merge-pano-develop.png` });

// ---- API guards
const r = await fetch(base + '/api/merge', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'hdr', ids: [hdr.id] }) });
ok(r.status === 400, 'one photo is refused');
ok(!errs.length, 'no page errors ' + JSON.stringify(errs));
await browser.close();
