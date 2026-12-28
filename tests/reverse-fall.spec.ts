import { expect, test } from '@playwright/test';
import { watchErrors } from './helpers';

test('a lei não desenha nada: com ela ou sem ela, a imagem e as draw calls são as mesmas', async ({ page }) => {
  const errors = watchErrors(page);
  const look = async (pieces: string) => {
    await page.goto(`/dev/piece.html?piece=${pieces}&t=2&seed=2&audio=loud&still=1`);
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    const calls = await page.evaluate(() => {
      const { stage, world } = window.__piece!;
      world.law.burst(world.matter.raycast(innerWidth / 2, innerHeight * 0.8, stage.camera.position.clone()), 1);
      stage.render();
      return stage.renderer.info.render.calls;
    });
    return { calls, shot: await page.screenshot() };
  };
  const without = await look('infinite,water,ruin,drift');
  const withLaw = await look('infinite,water,ruin,drift,reverse-fall');
  expect(withLaw.calls).toBe(without.calls);
  expect(withLaw.shot.equals(without.shot)).toBe(true);
  expect(errors).toEqual([]);
});

test('os objetos somam até 12 draw calls, com o mundo cheio', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/dev/piece.html?piece=infinite,water,ruin,reverse-fall,drift&t=2&seed=2&audio=loud');
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  const calls = await page.evaluate(() => {
    const { stage } = window.__piece!;
    const count = () => {
      stage.render();
      return stage.renderer.info.render.calls;
    };
    const all = count();
    stage.scene.getObjectByName('drift')!.visible = false;
    return all - count();
  });
  expect(calls).toBeGreaterThan(4);
  expect(calls).toBeLessThanOrEqual(12);
  expect(errors).toEqual([]);
});
