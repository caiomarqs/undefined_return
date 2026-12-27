// Capturas de uma peça com o tempo congelado.
//   npm run shots -- water --t 4 --seed 7 --size 1440x900 --energy 0,0.5,1
// Valores separados por vírgula geram uma imagem para cada combinação.
import { mkdirSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createServer } from 'vite';
import { launchOptions } from './browser.mjs';

const [piece, ...rest] = process.argv.slice(2);
if (!piece || piece.startsWith('--')) {
  console.error('uso: npm run shots -- <peça|a+b|all> [--t 4] [--seed 1] [--size 1440x900] [--energy 0.5] [--hour 21] [--audio sim] [--out .shots]');
  process.exit(1);
}
const options = { t: '4', seed: '1', size: '1440x900' };
for (let i = 0; i < rest.length; i += 2) options[rest[i].replace(/^--/, '')] = rest[i + 1] ?? '';
const { out = '.shots', size, ...query } = options;

let combos = [{}];
for (const [key, value] of Object.entries({ ...query, size })) {
  combos = combos.flatMap((combo) => value.split(',').map((v) => ({ ...combo, [key]: v })));
}

mkdirSync(out, { recursive: true });
const server = await createServer({ server: { port: 0, hmr: false }, logLevel: 'error' });
await server.listen();
const { port } = server.httpServer.address();
const browser = await chromium.launch(launchOptions());
let failed = false;

for (const { size: box, ...params } of combos) {
  const [width, height] = box.split('x').map(Number);
  const page = await browser.newPage({ viewport: { width, height } });
  page.on('console', (m) => m.type() === 'error' && (console.error('console:', m.text()), (failed = true)));
  page.on('pageerror', (e) => (console.error('erro:', e.message), (failed = true)));
  const search = new URLSearchParams({ piece: piece.replaceAll('+', ','), ...params });
  await page.goto(`http://localhost:${port}/dev/piece.html?${search}`);
  await page.waitForSelector('html[data-ready]', { state: 'attached', timeout: 120_000 }).catch(() => (failed = true));
  const calls = await page.evaluate(() => window.__piece?.stage.renderer.info.render.calls);
  const tag = Object.entries(params).map(([k, v]) => `${k}${v}`).join('_');
  const path = `${out}/${piece.replaceAll('+', '-')}_${tag}_${box}.png`;
  await page.screenshot({ path });
  console.log(path, `draw calls: ${calls}`);
  await page.close();
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
