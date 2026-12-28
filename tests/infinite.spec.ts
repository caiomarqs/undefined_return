import { expect, type Page, test } from '@playwright/test';
import { drawGesture, watchErrors } from './helpers';

const open = async (page: Page, query: string) => {
  await page.goto(`/dev/piece.html?piece=infinite&${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready);
};

test('sem céu desenhado: o fundo é o azul do shell, de qualquer ângulo e a qualquer hora', async ({ page }) => {
  const errors = watchErrors(page);
  for (const hour of [3, 14]) {
    await open(page, `t=0&seed=3&hour=${hour}`);
    const { colors, shell, calls } = await page.evaluate(() => {
      const { stage, world, advance } = window.__piece!;
      for (const piece of [world.matter, world.letters, world.objects]) piece.dispose();
      const gl = stage.renderer.getContext();
      const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
      const pixels = new Uint8Array(w * h * 4);
      const colors = new Set<string>();
      for (const [dx, dy] of [[0, 0], [0.5, 0.1], [0.6, 0.6]] as const) {
        world.space.orbit(dx, dy);
        advance(1 / 60);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        for (let i = 0; i < pixels.length; i += 4) colors.add(`rgb(${pixels[i]}, ${pixels[i + 1]}, ${pixels[i + 2]})`);
      }
      return { colors: [...colors], shell: 'rgb(2, 62, 125)', calls: stage.renderer.info.render.calls };
    });
    expect(colors).toEqual([shell]);
    expect(calls).toBe(0);
  }
  await page.goto('/');
  // O shell pinta a página no <html>; o body fica transparente por cima.
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe('rgb(2, 62, 125)');
  expect(errors).toEqual([]);
});

test('com movimento reduzido só a pessoa move a câmera; sem ele, a cena anda', async ({ page }) => {
  // As letras vazias balançam com o tempo; aqui só interessa o espaço.
  const alone = () => window.__piece!.world.letters.dispose();
  await open(page, 't=0&still=1');
  await page.evaluate(alone);
  await page.evaluate(() => window.__piece!.advance(0.1));
  const before = await page.screenshot();
  await page.mouse.move(900, 40);
  await page.evaluate(() => window.__piece!.advance(8));
  expect((await page.screenshot()).equals(before)).toBe(true);
  await page.evaluate(() => {
    window.__piece!.world.space.orbit(0.3, 0.2);
    window.__piece!.advance(0.1);
  });
  expect((await page.screenshot()).equals(before)).toBe(false);
  await page.evaluate(() => {
    window.__piece!.world.space.recenter();
    window.__piece!.advance(0.1);
  });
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
