import { expect, test } from '@playwright/test';
import { watchErrors } from './helpers';

const pieces = ['infinite', 'water', 'ruin', 'reverse-fall', 'drift', 'current'];

for (const piece of pieces) {
  test(`${piece} abre sozinha, congela e se reconstrói`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto(`/dev/piece.html?piece=${piece}&seed=7&t=3`);
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    const leak = await page.evaluate(() => {
      const { stage, rebuild, advance } = window.__piece!;
      const measure = (seed: number) => {
        rebuild(seed);
        advance(0.2);
        return stage.renderer.info.memory.geometries;
      };
      const first = Math.max(measure(1), measure(2), measure(3));
      for (let i = 4; i < 9; i++) measure(i);
      return Math.max(measure(1), measure(2), measure(3)) - first;
    });
    expect(leak).toBeLessThanOrEqual(0);
    expect(errors).toEqual([]);
  });
}

test('mesma semente e mesmo gesto dão a mesma imagem', async ({ page }) => {
  const shot = async (seed: number) => {
    await page.goto(`/dev/piece.html?piece=all&seed=${seed}&t=2`);
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    return page.screenshot();
  };
  const [a, b, other] = [await shot(7), await shot(7), await shot(8)];
  expect(a.equals(b)).toBe(true);
  expect(a.equals(other)).toBe(false);
});

test('captura de referência, só com as peças vazias', async ({ page }) => {
  await page.goto('/dev/piece.html?seed=7&t=3');
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  await expect(page).toHaveScreenshot('empty-world.png');
});
