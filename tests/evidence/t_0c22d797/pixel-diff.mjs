// QA-002d evidence helper: pixel-diff two sets of PNGs in a headless Chromium canvas.
// Usage: node pixel-diff.mjs <dirA> <dirB> [file ...]   (run from the repo root)
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(join(process.cwd(), 'package.json'));
const { chromium } = require('@playwright/test');

const [dirA, dirB, ...only] = process.argv.slice(2);
const files = only.length ? only : readdirSync(dirA).filter((f) => f.endsWith('.png'));
const browser = await chromium.launch();
const page = await browser.newPage();
for (const f of files) {
  const a = readFileSync(join(dirA, f)).toString('base64');
  const b = readFileSync(join(dirB, f)).toString('base64');
  const r = await page.evaluate(async ([a, b]) => {
    const load = (s) => new Promise((res) => { const i = new Image(); i.onload = () => res(i); i.src = 'data:image/png;base64,' + s; });
    const [ia, ib] = await Promise.all([load(a), load(b)]);
    if (ia.width !== ib.width || ia.height !== ib.height) return { size: `${ia.width}x${ia.height} vs ${ib.width}x${ib.height}` };
    const px = (img) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const x = c.getContext('2d'); x.drawImage(img, 0, 0); return x.getImageData(0, 0, img.width, img.height).data; };
    const da = px(ia), db = px(ib);
    let diff = 0, maxDelta = 0;
    for (let i = 0; i < da.length; i += 4) {
      const d = Math.max(Math.abs(da[i] - db[i]), Math.abs(da[i + 1] - db[i + 1]), Math.abs(da[i + 2] - db[i + 2]), Math.abs(da[i + 3] - db[i + 3]));
      if (d > 0) { diff++; maxDelta = Math.max(maxDelta, d); }
    }
    return { diff, maxDelta, total: da.length / 4 };
  }, [a, b]);
  console.log(`${f}: ${JSON.stringify(r)}`);
}
await browser.close();
