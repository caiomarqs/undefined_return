import { expect, test } from '@playwright/test';
import { drawGesture, watchErrors } from './helpers';

// Por software, o tempo de cada quadro depende dos pixels: tela pequena, porque aqui não se julga a imagem.
test.use({ viewport: { width: 560, height: 360 } });
test.setTimeout(240_000);

test('do gesto ao mundo, e de novo, sem erro no console', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => window.__site);
  for (let i = 0; i < 3; i++) {
    await drawGesture(page);
    await page.waitForFunction(() => window.__site?.world());
    await page.locator('#again').click();
    await page.waitForFunction(() => !window.__site?.world());
  }
  expect(errors).toEqual([]);
});

test('20 mundos seguidos não acumulam memória de vídeo', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => window.__site);
  await drawGesture(page);
  await page.waitForFunction(() => window.__site?.world());

  const memory = await page.evaluate(async () => {
    const { stage, enter } = window.__site!;
    const spots = Array.from({ length: 16 }, (_, i) => ({ x: i / 15, y: 0.5 }));
    const gesture = { points: [{ x: 0, y: 0.5, t: 0 }, { x: 1, y: 0.5, t: 1 }], length: 0.8, energy: 0.5, spots };
    const seen: { geometries: number; textures: number }[] = [];
    for (let i = 0; i < 20; i++) {
      await enter(gesture, i + 1);
      stage.render();
      const { geometries, textures } = stage.renderer.info.memory;
      seen.push({ geometries, textures });
    }
    return { seen, calls: stage.renderer.info.render.calls, children: stage.scene.children.length };
  });

  const early = memory.seen.slice(1, 6);
  const late = memory.seen.slice(-5);
  const top = (list: typeof early, key: 'geometries' | 'textures') => Math.max(...list.map((m) => m[key]));
  expect(top(late, 'geometries')).toBeLessThanOrEqual(top(early, 'geometries') + 4);
  expect(top(late, 'textures')).toBeLessThanOrEqual(top(early, 'textures') + 1);
  expect(memory.calls).toBeLessThanOrEqual(200);
  expect(errors).toEqual([]);
});

test('o site publicado abre sem erro e sem as ferramentas de desenvolvimento', async ({ page }) => {
  const errors = watchErrors(page);
  const scripts: string[] = [];
  page.on('response', async (response) => {
    if (response.url().endsWith('.js')) scripts.push(await response.text());
  });
  await page.goto(test.info().config.metadata.built as string);
  await drawGesture(page);
  await expect(page.locator('#again')).toBeVisible();
  expect(await page.evaluate(() => '__site' in window)).toBe(false);
  expect(scripts.length).toBeGreaterThan(0);
  expect(scripts.join('')).not.toMatch(/tweakpane|tp-dfwv/i);
  expect(errors).toEqual([]);
});
