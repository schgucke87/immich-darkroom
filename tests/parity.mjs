// Render the parity recipes with the WebGL renderer in headless Chromium.
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const [,, dir] = process.argv;
const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  const file = p.startsWith('/data/') ? path.join(dir, p.slice(6)) : path.join(root, p);
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end(); }
  const type = file.endsWith('.js') ? 'text/javascript' : file.endsWith('.html') ? 'text/html' : 'application/octet-stream';
  res.writeHead(200, { 'content-type': type }); fs.createReadStream(file).pipe(res);
});
await new Promise((r) => server.listen(0, r));
const port = server.address().port;
fs.writeFileSync(path.join(dir, 't.html'), `<canvas id=c></canvas><script type=module>
import { Renderer, parseProxy } from '/static/js/shader.js';
import { mergeRecipe } from '/static/js/recipe.js';
import { brushTextures } from '/static/js/local.js';
window.run = async () => {
  const buf = await (await fetch('/data/proxy.bin')).arrayBuffer();
  const px = parseProxy(buf);
  const { mode, recipes, lens } = await (await fetch('/data/recipes.json')).json();
  const cv = document.getElementById('c');
  const R = new Renderer(cv); R.setProxy(px); R.setLens(lens);
  const out = [];
  for (const rr of recipes) {
    const r = mergeRecipe(rr, mode);
    const [ow, oh] = R.outputSize(r.geometry);
    cv.width = Math.round(ow); cv.height = Math.round(oh);
    const bt = brushTextures(r, px.w, px.h); R.setBrush(bt.a, bt.b, bt.bw, bt.bh);
    R.render(r, mode);
    const gl = R.gl; const d = new Uint8Array(cv.width * cv.height * 4);
    gl.readPixels(0, 0, cv.width, cv.height, gl.RGBA, gl.UNSIGNED_BYTE, d);
    out.push({ w: cv.width, h: cv.height, data: Array.from(d) });
  }
  return out;
};
</script>`);
const browser = await chromium.launch({ args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage();
page.on('console', (m) => console.log('[page]', m.text()));
page.on('pageerror', (e) => console.log('[pageerror]', e.message));
await page.goto(`http://localhost:${port}/data/t.html`);
await page.waitForFunction(() => window.run);
const res = await page.evaluate(() => window.run());
res.forEach((r, i) => {
  fs.writeFileSync(path.join(dir, `gl${i}.bin`), Buffer.from(r.data));
  fs.writeFileSync(path.join(dir, `gl${i}.json`), JSON.stringify({ w: r.w, h: r.h }));
  console.log('rendered', i, r.w, r.h);
});
await browser.close(); server.close();
