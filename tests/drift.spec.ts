import { expect, test } from '@playwright/test';
import { watchErrors } from './helpers';

test('o ponteiro leva um objeto ao céu, ele fica lá, e volta para o mar', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/dev/piece.html?piece=infinite,drift&t=1&seed=2&audio=silent');
  await page.waitForFunction(() => document.documentElement.dataset.ready);

  /** Objeto do índice na tela, e a altura dele no mundo. */
  const look = (i: number) =>
    page.evaluate((i) => {
      const { stage } = window.__piece!;
      const mesh = stage.scene.getObjectByName('drift')!.children.filter((node) => node.name !== 'reflection')[i]!;
      const at = mesh.position.clone().project(stage.camera);
      return { x: ((at.x + 1) / 2) * innerWidth, y: ((1 - at.y) / 2) * innerHeight, height: mesh.position.y };
    }, i);
  const advance = (seconds: number) => page.evaluate((s) => window.__piece!.advance(s), seconds);

  const all = [await look(0), await look(1), await look(2)];
  const i = all.findIndex((o) => o.height < 6);
  expect(i).toBeGreaterThanOrEqual(0);
  const start = all[i]!;
  expect(await page.evaluate(({ x, y }) => window.__piece!.world.objects.pick(x, y), start)).toBe(i);

  const drag = async (from: { x: number; y: number }, x: number, y: number) => {
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    await page.mouse.move(from.x + 12, from.y);
    await page.mouse.move(x, y, { steps: 4 });
    await advance(2);
    await page.mouse.up();
  };
  await drag(start, 500, 170);
  const released = await look(i);
  expect(Math.hypot(released.x - 500, released.y - 170)).toBeLessThan(40);
  await advance(8);
  const risen = await look(i);
  expect(risen.height).toBeGreaterThan(released.height);
  expect(risen.y).toBeGreaterThan(20);
  expect(risen.y).toBeLessThan(released.y);

  await drag(risen, 420, 470);
  await advance(6);
  expect((await look(i)).height).toBeLessThan(6);
  expect(errors).toEqual([]);
});

test('funciona em silêncio e com movimento reduzido', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/dev/piece.html?piece=infinite,ruin,drift,reverse-fall&t=2&seed=5&audio=silent&still=1');
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  const spun = await page.evaluate(() => {
    const { stage, world, advance } = window.__piece!;
    const mesh = stage.scene.getObjectByName('drift')!.children[0]!;
    const before = mesh.quaternion.clone();
    advance(1);
    const idle = before.angleTo(mesh.quaternion);
    world.objects.tap(0);
    advance(0.5);
    return { idle, tapped: before.angleTo(mesh.quaternion) };
  });
  // Parado sozinho, mas responde ao toque.
  expect(spun.idle).toBeLessThan(0.01);
  expect(spun.tapped).toBeGreaterThan(0.2);
  expect(errors).toEqual([]);
});
