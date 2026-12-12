// "Bearbeiten mit: Immich-Vorschau": editable at once from Immich's preview,
// RAW development swaps in, zoom uses the original.
// Usage: node tests/quick.mjs <outdir>
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const base = process.env.APP || 'http://localhost:8080';
const mock = process.env.MOCK || 'http://localhost:2283';
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const errs = [];
const ok = (c, m) => { console.log((c ? 'PASS ' : 'FAIL ') + m); if (!c) process.exitCode = 1; };
const state = async () => (await fetch(mock + '/mock/state', { headers: { 'x-api-key': 'test-key' } })).json();
const assets = Object.values((await state()).assets);
const jpg = assets.find((a) => a.originalFileName === 'PHONE_0003.jpg');
const cr2 = assets.find((a) => a.originalFileName === 'IMG_0001.CR2');
const diff = (a, b) => a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) / a.length;

async function session(source) {
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.on('pageerror', (e) => errs.push(e.message));
  await page.addInitScript((src) => localStorage.setItem('darkroom-settings', JSON.stringify({ source: src, prefetch: 'off', v: 2 })), source);
  const reqs = [];
  page.on('request', (r) => reqs.push(r.url().replace(base, '')));
  const pixels = () => page.evaluate(() => {
    const c = document.querySelector('#canvas');
    const g = document.createElement('canvas'); g.width = 160; g.height = 120;
    const x = g.getContext('2d'); x.drawImage(c, 0, 0, 160, 120);
    return Array.from(x.getImageData(0, 0, 160, 120).data);
  });
  return { page, reqs, pixels };
}
const open = async (s, id) => {
  await s.page.goto(`${base}/#/edit/${id}`);
  await s.page.waitForFunction(() => window.__darkroom.px && window.__darkroom.recipe);
  await s.page.waitForTimeout(400);
};

// ---- JPEG: same picture as Darkroom's own preview, no proxy download
const q = await session('immich');
let t0 = Date.now();
await open(q, jpg.id);
const tq = Date.now() - t0;
ok(await q.page.evaluate(() => window.__darkroom.px.quick === true && window.__darkroom.px.mode === 'display'), `JPEG opened from Immich's preview (${tq} ms)`);
ok(!q.reqs.some((u) => u.startsWith('/api/proxy/')), 'no preview download from the server');
ok(q.reqs.some((u) => u.startsWith(`/api/prefetch/${jpg.id}?full=1`)), 'server loads the original for zooming');
const pq = await q.pixels();
const d = await session('darkroom');
await open(d, jpg.id);
ok(d.reqs.some((u) => u.startsWith('/api/proxy/')) && !(await d.page.evaluate(() => window.__darkroom.px.quick)), 'setting "Darkroom" still uses the server preview');
const pd = await d.pixels();
ok(diff(pq, pd) < 2, `JPEG: Immich preview looks like Darkroom's (${diff(pq, pd).toFixed(2)} / 255)`);
// edits work at once
await q.page.locator('#panels .slider', { hasText: 'Belichtung' }).first().locator('input.val').fill('1');
await q.page.keyboard.press('Enter');
await q.page.waitForTimeout(300);
ok(diff(pq, await q.pixels()) > 10, 'sliders work on it');
// zoom: tiles from the original
await q.page.click('#btn-100');
await q.page.waitForFunction(() => !document.querySelector('#tile').classList.contains('hidden'), null, { timeout: 30000 });
ok(q.reqs.some((u) => u.startsWith(`/api/tile/${jpg.id}`)), '1:1 view uses the original (server tile)');
await q.page.close(); await d.page.close();

// ---- RAW: camera JPEG at once (RAW sliders), real development replaces it
const r = await session('immich');
r.page.on('response', async (res) => { if (res.url().includes('/api/proxy/')) r.proxyAt = Date.now(); });
await r.page.goto(`${base}/#/edit/${cr2.id}`);
await r.page.waitForFunction(() => window.__darkroom.px?.quick && window.__darkroom.recipe);
await r.page.waitForTimeout(150);
ok(await r.page.evaluate(() => window.__darkroom.px.mode === 'raw' && !document.querySelector('#quick-badge').classList.contains('hidden')), 'RAW: editable preview at once, badge "RAW wird entwickelt"');
await r.page.screenshot({ path: `${out}/quick_raw.png` });
const rq = await r.pixels();
await r.page.waitForFunction(() => !window.__darkroom.px.quick, null, { timeout: 60000 });
await r.page.waitForTimeout(400);
ok(await r.page.evaluate(() => document.querySelector('#quick-badge').classList.contains('hidden')), 'RAW development swapped in, badge gone');
const rr = await r.pixels();
ok(diff(rq, rr) < 3, `RAW: preview matches the development (${diff(rq, rr).toFixed(2)} / 255)`);
// leaving before the development is done must not swap anything into the next photo
await r.page.close();

ok(!errs.length, 'no errors ' + JSON.stringify(errs));
await browser.close();
