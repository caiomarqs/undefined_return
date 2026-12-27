import { expect, test } from '@playwright/test';

test('trocar a resolução no meio do uso não deixa nenhum quadro vazio', async ({ page }) => {
  await page.goto('/dev/piece.html?t=0');
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  const seen = await page.evaluate(async () => {
    const path = '/src/core/stage.ts';
    const { createStage } = (await import(path)) as typeof import('../src/core/stage');
    const canvas = document.createElement('canvas');
    const stage = createStage(canvas, { adaptive: true });
    const small = document.createElement('canvas');
    small.width = small.height = 1;
    const pen = small.getContext('2d', { willReadFrequently: true })!;
    const frames: { ratio: number; alpha: number }[] = [];
    // Quadros de 40 ms: a qualidade cai a cada 45. O relógio é nosso, para não depender da máquina.
    let loop: ((now: number) => void) | null = null;
    stage.renderer.setAnimationLoop = (fn) => void (loop = fn as typeof loop);
    stage.start(() => {});
    for (let i = 1; i <= 140; i++) {
      loop!(i * 40);
      pen.clearRect(0, 0, 1, 1);
      pen.drawImage(canvas, 0, 0, 1, 1);
      frames.push({ ratio: stage.renderer.getPixelRatio(), alpha: pen.getImageData(0, 0, 1, 1).data[3]! });
    }
    return frames;
  });
  expect(new Set(seen.map((f) => f.ratio)).size).toBeGreaterThan(1);
  expect(seen.filter((f) => f.alpha !== 255)).toEqual([]);
});
