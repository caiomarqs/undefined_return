import { expect, test, type Page } from '@playwright/test';
import type { Gesture } from '../src/core/contract';
import { watchErrors } from './helpers';

/** O que a página de teste anota de cada `onComplete`. */
interface Done {
  gesture: Gesture;
  /** Tipo do evento em que ele saiu, ou '' se saiu depois. */
  during: string;
}

interface Bench {
  screen: { reset(): void; dispose(): void };
  done: Done[];
}

type BenchWindow = Window & { bench: Bench };

/** Só a tela do gesto, numa página alta que rolaria se deixassem, com um mundo de mentira atrás. */
async function openBench(page: Page): Promise<void> {
  await page.route('**/bench.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1">
        <body style="margin:0;height:4000px"><canvas id="world" style="position:fixed;inset:0;width:100%;height:100%"></canvas>
        <div id="gesture"></div></body>`,
    }),
  );
  await page.goto('/bench.html');
  await page.evaluate(async () => {
    const source = '/src/input/gesture.ts';
    const { createGestureScreen } = (await import(source)) as typeof import('../src/input/gesture');
    const done: Done[] = [];
    let during = '';
    const kinds = ['pointerup', 'keydown'];
    for (const kind of kinds) window.addEventListener(kind, () => (during = kind), true);
    const screen = createGestureScreen({
      element: document.querySelector<HTMLElement>('#gesture')!,
      onComplete: (gesture) => done.push({ gesture, during }),
    });
    // Depois dos ouvintes da tela: o que sair daqui em diante já não é dentro do evento.
    for (const kind of kinds) window.addEventListener(kind, () => (during = ''));
    (window as unknown as BenchWindow).bench = { screen, done };
  });
}

const results = (page: Page) => page.evaluate(() => (window as unknown as BenchWindow).bench.done);
const reset = (page: Page) => page.evaluate(() => (window as unknown as BenchWindow).bench.screen.reset());
const screenOf = (page: Page) => page.locator('#gesture');

function expectValid({ spots, points, length, energy }: Gesture): void {
  const numbers = [length, energy, ...spots.flatMap((s) => [s.x, s.y]), ...points.flatMap((p) => [p.x, p.y])];
  expect(spots).toHaveLength(16);
  expect(points.length).toBeGreaterThan(1);
  expect(numbers.every((n) => Number.isFinite(n) && n >= 0 && n <= 1)).toBe(true);
}

test('desenhar com o mouse entrega o gesto dentro do próprio evento, e a tela some sozinha', async ({ page }) => {
  const errors = watchErrors(page);
  await openBench(page);
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.move(500, 400, { steps: 4 });
  await page.mouse.move(800, 200, { steps: 4 });
  await expect(screenOf(page)).toHaveAttribute('data-state', 'drawing');
  await page.mouse.up();

  const [first, ...rest] = await results(page);
  expect(rest).toHaveLength(0);
  expect(first!.during).toBe('pointerup');
  expectValid(first!.gesture);
  expect(first!.gesture.spots[0]!.x).toBeCloseTo(0.2, 2);
  expect(first!.gesture.spots[15]!.x).toBeCloseTo(0.8, 2);
  await expect(screenOf(page)).toBeHidden();
  expect(errors).toEqual([]);
});

test('toque, Enter e Espaço criam um mundo com o traço padrão', async ({ page }) => {
  await openBench(page);
  await expect(screenOf(page)).toBeFocused();
  await expect(page.getByRole('button', { name: /undefined_return\(\).*create a universe.*Enter/ })).toBeVisible();

  await page.mouse.click(300, 200);
  await reset(page);
  await page.keyboard.press('Enter');
  await reset(page);
  await page.keyboard.press('Space');

  const done = await results(page);
  expect(done.map((d) => d.during)).toEqual(['pointerup', 'keydown', 'keydown']);
  for (const { gesture } of done) {
    expectValid(gesture);
    expect(gesture).toEqual(done[0]!.gesture);
  }
});

test('o foco aparece para quem usa o teclado, e só para ele', async ({ page }) => {
  await openBench(page);
  const outline = () => page.locator('.gesture-call').evaluate((e) => getComputedStyle(e).outlineStyle);
  expect(await outline()).toBe('none');
  await page.keyboard.press('Shift');
  expect(await outline()).toBe('solid');
});

test('durante a transição os toques já chegam no mundo, e reset no meio traz a tela limpa', async ({ page }) => {
  await page.clock.install();
  await openBench(page);
  const under = () => page.evaluate(() => document.elementFromPoint(400, 300)?.id);
  await page.clock.pauseAt(Date.now() + 5000);
  expect(await under()).toBe('gesture');
  await page.keyboard.press('Enter');
  await page.clock.runFor(300);
  await expect(screenOf(page)).toHaveAttribute('data-state', 'leaving');
  expect(await under()).toBe('world');

  await reset(page);
  await page.clock.runFor(3000);
  await expect(screenOf(page)).toBeVisible();
  await expect(screenOf(page)).toBeFocused();
  expect(await under()).toBe('gesture');

  await page.keyboard.press('Enter');
  expect(await results(page)).toHaveLength(2);
  await page.clock.runFor(3000);
  await expect(screenOf(page)).toBeHidden();
});

test('cancelamento, janela sem foco e tecla presa não criam mundo; soltar fora da janela cria', async ({ page }) => {
  await openBench(page);
  const begin = async () => {
    await page.mouse.move(300, 300);
    await page.mouse.down();
    await page.mouse.move(600, 300, { steps: 3 });
    await expect(screenOf(page)).toHaveAttribute('data-state', 'drawing');
  };
  for (const type of ['pointercancel', 'blur']) {
    await begin();
    await page.evaluate((kind) => {
      const target = kind === 'blur' ? window : document.querySelector('#gesture')!;
      target.dispatchEvent(kind === 'blur' ? new Event(kind) : new PointerEvent(kind, { pointerId: 1 }));
    }, type);
    await expect(screenOf(page)).toHaveAttribute('data-state', 'rest');
    await page.mouse.up();
  }
  await page.evaluate(() => {
    const held = new KeyboardEvent('keydown', { key: 'Enter', repeat: true, bubbles: true });
    document.querySelector('#gesture')!.dispatchEvent(held);
  });
  expect(await results(page)).toHaveLength(0);

  await begin();
  await page.mouse.move(-80, 300, { steps: 3 });
  await page.mouse.up();
  const [outside] = await results(page);
  expectValid(outside!.gesture);
  expect(outside!.gesture.spots[15]!.x).toBe(0);
});

test('dispose tira tudo e para de responder', async ({ page }) => {
  await openBench(page);
  await page.evaluate(() => (window as unknown as BenchWindow).bench.screen.dispose());
  expect(await page.evaluate(() => document.querySelectorAll('style, #gesture > *').length)).toBe(0);
  await page.evaluate(() => {
    const element = document.querySelector<HTMLElement>('#gesture')!;
    element.hidden = false;
    element.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  expect(await results(page)).toHaveLength(0);
});

test('título e dica não encostam nos cantos nem no player', async ({ page }) => {
  await openBench(page);
  for (const [width, height] of [[1440, 900], [1000, 640], [844, 390], [667, 375], [390, 844], [320, 568]] as const) {
    await page.setViewportSize({ width, height });
    const box = (await page.locator('.gesture-call').boundingBox())!;
    const right = box.x + box.width;
    const bottom = box.y + box.height;
    expect(box.x, `${width}x${height}`).toBeGreaterThan(24 + 16);
    expect(right, `${width}x${height}`).toBeLessThan(width - 24 - 16);
    expect(box.y, `${width}x${height}`).toBeGreaterThanOrEqual(0);
    expect(bottom, `${width}x${height}`).toBeLessThan(height - 24 - 136);
    // O título não quebra de linha: se não couber, vaza da caixa.
    const spill = await page.locator('.gesture-title').evaluate((e) => e.scrollWidth - e.clientWidth);
    expect(spill, `${width}x${height}`).toBeLessThanOrEqual(0);
  }
});

test.describe('dedo emulado, não é aparelho real', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test('desenhar não rola nem dá zoom, e o segundo dedo não atrapalha', async ({ page }) => {
    await openBench(page);
    const client = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', ...fingers: [id: number, x: number, y: number][]) =>
      client.send('Input.dispatchTouchEvent', { type, touchPoints: fingers.map(([id, x, y]) => ({ id, x, y })) });
    const view = () => page.evaluate(() => ({ y: scrollY, zoom: visualViewport!.scale }));
    const swipe = async () => {
      await touch('touchStart', [0, 200, 700]);
      for (let i = 1; i <= 8; i++) await touch('touchMove', [0, 200, 700 - i * 50]);
      await touch('touchEnd');
    };

    await swipe();
    expect(await view()).toEqual({ y: 0, zoom: 1 });
    expect(await results(page)).toHaveLength(1);

    // Pinça: o segundo dedo é ignorado, e o traço do primeiro continua inteiro.
    await reset(page);
    await touch('touchStart', [0, 180, 400]);
    await touch('touchStart', [0, 180, 400], [1, 220, 440]);
    for (let i = 1; i <= 8; i++) await touch('touchMove', [0, 180, 400 - i * 30], [1, 220, 440 + i * 30]);
    await touch('touchEnd', [1, 220, 680]);
    expect(await results(page)).toHaveLength(1);
    await touch('touchEnd');
    expect(await view()).toEqual({ y: 0, zoom: 1 });
    const done = await results(page);
    expect(done).toHaveLength(2);
    for (const { gesture } of done) {
      expectValid(gesture);
      expect(gesture.spots.every((s) => s.y < 0.84 && Math.abs(s.x - gesture.spots[0]!.x) < 0.01)).toBe(true);
    }

    // Prova de que o teste enxerga a rolagem: sem a tela, o mesmo dedo rola a página.
    await page.evaluate(() => (window as unknown as BenchWindow).bench.screen.dispose());
    await swipe();
    await expect.poll(async () => (await view()).y).toBeGreaterThan(0);
  });
});

test('com movimento reduzido a tela funciona e some rápido', async ({ page }) => {
  const errors = watchErrors(page);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.clock.install();
  await openBench(page);
  await page.clock.pauseAt(Date.now() + 5000);
  await page.keyboard.press('Enter');
  await page.clock.runFor(500);
  await expect(screenOf(page)).toBeHidden();
  expectValid((await results(page))[0]!.gesture);
  expect(errors).toEqual([]);
});
