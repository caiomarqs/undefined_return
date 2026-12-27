import { expect, type Page, test } from '@playwright/test';
import { watchErrors } from './helpers';

async function open(page: Page, query: string): Promise<void> {
  await page.goto(`/dev/piece.html?piece=reverse-fall&t=0&${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  // Só a lei, sobre preto: todo pixel aceso é gota ou anel.
  await page.evaluate(() => {
    const { stage } = window.__piece!;
    for (const child of stage.scene.children) child.visible = child.name === 'reverse-fall';
    stage.renderer.setClearColor(0, 1);
  });
}

test('numa captura parada, a cabeça clara está em cima e o rastro embaixo', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 'audio=silent&seed=3');
  const seen = await page.evaluate(() => {
    const { stage, world, advance } = window.__piece!;
    stage.scene.getObjectByName('reverse-fall')!.children[0]!.visible = false; // sem os anéis
    // Chuva rala, em vários instantes: duas gotas cruzadas na mesma coluna seriam lidas como um traço só.
    world.law.params!.drops = 120;
    const gl = stage.renderer.getContext();
    const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const pixels = new Uint8Array(w * h * 4);
    let up = 0;
    let down = 0;
    for (let shot = 0; shot < 6; shot++) {
      advance(4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      const light = (i: number) => (pixels[i * 4 + 2]! > 12 ? pixels[i * 4 + 1]! : 0);
      const seen = new Uint8Array(w * h);
      for (let start = 0; start < w * h; start++) {
        if (seen[start] || !light(start)) continue;
        // Uma gota é um grupo de pixels vizinhos. Coluna por coluna, uma gota inclinada sairia cortada.
        const drop = [start];
        seen[start] = 1;
        for (let n = 0; n < drop.length; n++) {
          const x = drop[n]! % w;
          const y = Math.floor(drop[n]! / w);
          for (let k = 0; k < 9; k++) {
            const [nx, ny] = [x + (k % 3) - 1, y + Math.floor(k / 3) - 1];
            const next = ny * w + nx;
            if (nx < 0 || nx >= w || ny < 0 || ny >= h || seen[next] || !light(next)) continue;
            seen[next] = 1;
            drop.push(next);
          }
        }
        const rows = drop.map((i) => Math.floor(i / w));
        const [lo, hi] = [Math.min(...rows), Math.max(...rows)];
        // Curta demais para julgar, ou cortada pela borda.
        if (hi - lo < 14 || lo === 0 || hi === h - 1) continue;
        const sum = drop.reduce((all, i) => all + light(i), 0);
        const middle = drop.reduce((all, i, n) => all + light(i) * rows[n]!, 0) / sum;
        // No WebGL, y cresce para cima.
        if (middle > (lo + hi) / 2) up++;
        else down++;
      }
    }
    return { up, down, calls: stage.renderer.info.render.calls };
  });
  expect(seen.up).toBeGreaterThan(40);
  expect(seen.down).toBeLessThan(seen.up * 0.05);
  expect(seen.calls).toBeLessThanOrEqual(2);
  expect(errors).toEqual([]);
});

test('o respingo sobe cada vez mais rápido e some, sem voltar', async ({ page }) => {
  await open(page, 'audio=silent');
  const { middles, rest } = await page.evaluate(() => {
    const { stage, world, advance } = window.__piece!;
    world.law.params!.drops = 0;
    stage.scene.getObjectByName('reverse-fall')!.children[0]!.visible = false;
    const gl = stage.renderer.getContext();
    const [w, h] = [gl.drawingBufferWidth, gl.drawingBufferHeight];
    const pixels = new Uint8Array(w * h * 4);
    const height = () => {
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      let sum = 0;
      let moment = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        const light = pixels[i + 1]! > 8 ? pixels[i + 1]! : 0;
        sum += light;
        moment += light * Math.floor(i / 4 / w);
      }
      return sum ? moment / sum : -1;
    };
    advance(0.1);
    world.law.burst(world.matter.raycast(innerWidth / 2, innerHeight * 0.75, stage.camera.position.clone()), 1);
    const middles: number[] = [];
    for (let i = 0; i < 5; i++) {
      advance(0.2);
      middles.push(height());
    }
    advance(1.5);
    return { middles, rest: height() };
  });
  const climbs = middles.slice(1).map((y, i) => y - middles[i]!);
  for (const climb of climbs) expect(climb).toBeGreaterThan(0);
  expect(climbs[3]!).toBeGreaterThan(climbs[0]! * 1.5);
  expect(rest).toBe(-1);
});

test('lei e objetos somam até 12 draw calls, com o mundo cheio', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/dev/piece.html?piece=infinite,water,ruin,reverse-fall,drift&t=2&seed=2&audio=loud');
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  const calls = await page.evaluate(() => {
    const { stage, world } = window.__piece!;
    for (let i = 0; i < 20; i++) {
      world.law.burst(world.matter.raycast(innerWidth * (0.1 + 0.04 * i), innerHeight * 0.8, stage.camera.position.clone()), 1);
    }
    const count = () => {
      stage.render();
      return stage.renderer.info.render.calls;
    };
    const all = count();
    for (const name of ['reverse-fall', 'drift']) stage.scene.getObjectByName(name)!.visible = false;
    return all - count();
  });
  expect(calls).toBeGreaterThan(4);
  expect(calls).toBeLessThanOrEqual(12);
  expect(errors).toEqual([]);
});
