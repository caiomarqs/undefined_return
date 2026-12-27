import { expect, type Page, test } from '@playwright/test';
import { drawGesture, watchErrors } from './helpers';

const open = async (page: Page, query: string) => {
  await page.goto(`/dev/piece.html?piece=infinite&${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready);
};

test('na linha do horizonte o céu tem exatamente a cor da neblina, nos cinco horários', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 't=0&seed=3');
  const result = await page.evaluate(() => {
    const { stage, world, advance } = window.__piece!;
    world.matter.dispose(); // o mar plano cobriria a linha
    const canvas = document.createElement('canvas');
    canvas.width = innerWidth;
    canvas.height = innerHeight;
    const flat = canvas.getContext('2d', { willReadFrequently: true })!;
    return [3, 8, 14, 18.5, 22].map((hour) => {
      world.space.params!.hour = hour;
      advance(1 / 60);
      flat.drawImage(stage.renderer.domElement, 0, 0, innerWidth, innerHeight);
      const far = stage.camera.position.clone();
      far.z -= 1000;
      const line = Math.floor(((1 - far.project(stage.camera).y) / 2) * innerHeight);
      const read = (y: number, x = innerWidth / 2) => [...flat.getImageData(x, y, 1, 1).data.slice(0, 3)];
      return { hour, wanted: world.space.horizonColor.getHex(), below: read(line + 3), above: read(line - 3), top: read(4, 8) };
    });
  });
  for (const { hour, wanted, below, above, top } of result) {
    const rgb = [wanted >> 16, (wanted >> 8) & 255, wanted & 255];
    expect(below, `às ${hour}h`).toEqual(rgb);
    above.forEach((v, i) => expect(Math.abs(v - rgb[i]!), `às ${hour}h`).toBeLessThanOrEqual(6));
    expect(top[2]!, `às ${hour}h`).toBeLessThan(rgb[2]!);
  }
  expect(new Set(result.map((r) => r.wanted)).size).toBe(5);
  expect(errors).toEqual([]);
});

test('com movimento reduzido nada se mexe; sem ele, a cena anda', async ({ page }) => {
  // As letras vazias balançam com o tempo; aqui só interessa o espaço.
  const alone = () => window.__piece!.world.letters.dispose();
  await open(page, 't=0&still=1');
  await page.evaluate(alone);
  await page.evaluate(() => window.__piece!.advance(0.1));
  const before = await page.screenshot();
  await page.mouse.move(900, 40);
  await page.evaluate(() => window.__piece!.advance(8));
  expect((await page.screenshot()).equals(before)).toBe(true);

  await open(page, 't=0');
  await page.evaluate(alone);
  await page.evaluate(() => window.__piece!.advance(0.1));
  const start = await page.screenshot();
  await page.evaluate(() => window.__piece!.advance(8));
  expect((await page.screenshot()).equals(start)).toBe(false);
});

for (const [width, height] of [[360, 740], [390, 844], [768, 1024], [1440, 900]] as const) {
  test(`no site de verdade, nenhuma letra fica sob os textos em ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/');
    await page.waitForFunction(() => window.__site);
    await drawGesture(page);
    await page.waitForFunction(() => window.__site?.world());
    const hidden = await page.evaluate(() => {
      const { stage, world } = window.__site!;
      stage.stop();
      const texts = [...document.querySelectorAll('body > span, .controls')].map((e) => e.getBoundingClientRect());
      const point = stage.camera.position.clone();
      return world()!.space.layout.flatMap((slot, i) => {
        const xs: number[] = [];
        const ys: number[] = [];
        for (const x of [-3, 3]) {
          for (const y of [0, 7]) {
            point.set(slot.x + x * slot.scale, y * slot.scale, slot.z).project(stage.camera);
            xs.push(((point.x + 1) / 2) * innerWidth);
            ys.push(((1 - point.y) / 2) * innerHeight);
          }
        }
        const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
        const covered = texts.some((t) => right > t.left && left < t.right && bottom > t.top && top < t.bottom);
        return covered || left < 0 || right > innerWidth || top < 0 || bottom > innerHeight ? [i] : [];
      });
    });
    expect(hidden).toEqual([]);
  });
}
