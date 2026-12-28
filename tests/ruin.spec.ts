import { expect, type Page, test } from '@playwright/test';
import { watchErrors } from './helpers';

interface Probe {
  /** Último `setGlow` de cada letra: x, y, z, intensidade. */
  glow: number[][];
  /** Centro de cada caco na tela, em pixels. */
  shards(): { x: number; y: number }[];
  toScreen(x: number, y: number, z: number): { x: number; y: number };
  tapAll(): void;
  completed: number;
}
declare global {
  interface Window {
    probe: Probe;
  }
}

async function open(page: Page, query = ''): Promise<void> {
  await page.goto(`/dev/piece.html?t=1${query.includes('piece=') ? '' : '&piece=ruin'}${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  await page.evaluate(() => {
    const { world, stage, advance } = window.__piece!;
    const at = stage.camera.position.clone();
    const glow: number[][] = [];
    world.matter.setGlow = (i, ...rest) => void (glow[i] = rest);
    const probe: Probe = {
      glow,
      completed: 0,
      toScreen(x, y, z) {
        at.set(x, y, z).project(stage.camera);
        return { x: ((at.x + 1) / 2) * innerWidth, y: ((1 - at.y) / 2) * innerHeight };
      },
      shards() {
        const list: { x: number; y: number }[] = [];
        stage.scene.traverse((node) => {
          const material = (node as { material?: { uniforms?: Record<string, { value: { image: { data: Float32Array } } }> } })
            .material;
          const data = material?.uniforms?.uShards?.value.image.data;
          if (!data || list.length) return;
          for (let k = 12; k < data.length; k += 16) list.push(probe.toScreen(data[k]!, data[k + 1]!, data[k + 2]!));
        });
        return list;
      },
      tapAll() {
        for (let x = -80; x <= 80; x += 16) {
          for (let z = -88; z <= 28; z += 16) world.letters.tap(at.clone().set(x, 0, z));
        }
      },
    };
    window.probe = probe;
    world.letters.onComplete(() => probe.completed++);
    advance(1 / 60);
  });
}

test('um toque remonta as letras em volta em até 2 s, e elas quebram de novo', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page);
  const seen = await page.evaluate(() => {
    const { world, advance, stage } = window.__piece!;
    const [x, , z] = window.probe.glow[7]!;
    const near = window.probe.glow.filter((g) => Math.hypot(g[0]! - x!, g[2]! - z!) <= 21).length;
    world.letters.tap(stage.camera.position.clone().set(x!, 0, z!));
    const counts: number[] = [];
    for (const wait of [1.2, 0.8, 34, 14]) {
      advance(wait);
      counts.push(world.letters.assembledCount);
    }
    return { near, counts, calls: stage.renderer.info.render.calls };
  });
  expect(seen.near).toBeGreaterThan(2);
  expect(seen.counts[0]).toBe(0);
  expect(seen.counts[1]).toBeGreaterThanOrEqual(seen.near);
  expect(seen.counts[1]).toBeLessThan(16);
  expect(seen.counts[2]).toBe(seen.counts[1]);
  expect(seen.counts[3]).toBe(0);
  expect(seen.calls).toBeLessThanOrEqual(130);
  expect(errors).toEqual([]);
});

test('a palavra completa avisa uma vez, vai para o layout, acompanha a tela e se desfaz', async ({ page }) => {
  await open(page);
  const inLine = () =>
    page.evaluate(() => {
      const { layout } = window.__piece!.world.space;
      return Math.max(...window.probe.glow.map((g, i) => Math.hypot(g[0]! - layout[i]!.x, g[2]! - layout[i]!.z)));
    });
  await page.evaluate(() => {
    window.probe.tapAll();
    window.__piece!.advance(2);
  });
  expect(await page.evaluate(() => window.probe.completed)).toBe(1);
  await page.evaluate(() => window.__piece!.advance(8));
  expect(await inLine()).toBeLessThan(0.1);
  expect(await page.evaluate(() => Math.min(...window.probe.glow.map((g) => g[1]!)))).toBeGreaterThan(1);

  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => window.__piece!.stage.camera.aspect < 1);
  await page.evaluate(() => window.__piece!.advance(6));
  expect(await inLine()).toBeLessThan(0.1);

  await page.evaluate(() => window.__piece!.advance(5));
  expect(await page.evaluate(() => window.__piece!.world.letters.assembledCount)).toBe(16);
  await page.evaluate(() => window.__piece!.advance(8));
  expect(await page.evaluate(() => window.__piece!.world.letters.assembledCount)).toBe(0);
  expect(await page.evaluate(() => window.probe.completed)).toBe(1);
});

test('a câmera dá a volta e a palavra fica onde está', async ({ page }) => {
  await open(page, '&piece=infinite,water,ruin');
  const far = await page.evaluate(() => {
    const { world, advance } = window.__piece!;
    window.probe.tapAll();
    advance(6);
    const before = window.probe.glow.map((g) => [...g]);
    const moves: number[] = [];
    // De lado, por trás, de cima, de perto e de volta.
    for (const [dx, dy, zoom] of [[0.4, 0, 0], [0.7, 0, 0], [0, 1, 0], [0, -0.7, 8]] as const) {
      world.space.orbit(dx, dy);
      world.space.zoom(zoom);
      advance(1);
      moves.push(Math.max(...window.probe.glow.map((g, i) => Math.hypot(g[0]! - before[i]![0]!, g[2]! - before[i]![2]!))));
    }
    return moves;
  });
  expect(Math.max(...far)).toBeLessThan(0.2);
});

test('montada, a palavra não mostra onde foi cortada', async ({ page }) => {
  await open(page, '&audio=silent');
  // Cortes diferentes, mesma palavra: qualquer fresta apareceria como diferença entre as sementes.
  const different = await page.evaluate(() => {
    const { stage, rebuild, advance } = window.__piece!;
    const gl = stage.renderer.getContext();
    const shoot = (seed: number) => {
      const world = rebuild(seed);
      for (const child of stage.scene.children) {
        let ours = false;
        child.traverse((node) => {
          const { material } = node as { material?: { uniforms?: object } };
          if (!material) return;
          ours ||= !!material.uniforms && 'uShards' in material.uniforms;
        });
        child.visible = ours;
      }
      stage.renderer.setClearColor(0xffffff, 1);
      const point = stage.camera.position.clone();
      for (let x = -80; x <= 80; x += 16) for (let z = -88; z <= 28; z += 16) world.letters.tap(point.set(x, 0, z));
      advance(14);
      const pixels = new Uint8Array(gl.drawingBufferWidth * gl.drawingBufferHeight * 4);
      gl.readPixels(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
      return pixels;
    };
    const shots = [1, 2, 3].map(shoot);
    const width = gl.drawingBufferWidth;
    // Só o miolo das faces: nas quinas, a ordem em que as linhas se cruzam muda com o corte. O fundo é branco.
    const inside = (s: Uint8Array, i: number) => {
      for (let y = -1; y <= 1; y++) for (let x = -1; x <= 1; x++) if (s[i + (y * width + x) * 4]! > 40) return false;
      return true;
    };
    let letters = 0;
    let changed = 0;
    for (let i = width * 4; i < shots[0]!.length - width * 4; i += 4) {
      const solid = shots.find((s) => inside(s, i));
      if (!solid) continue;
      letters++;
      if (shots.some((s) => Math.abs(s[i]! - solid[i]!) > 12 || Math.abs(s[i + 1]! - solid[i + 1]!) > 12)) changed++;
    }
    return { letters, changed };
  });
  console.log(JSON.stringify(different));
  expect(different.letters).toBeGreaterThan(8000);
  expect(different.changed).toBeLessThan(different.letters * 0.001);
});

for (const [name, size] of Object.entries({ celular: { width: 390, height: 844 }, desktop: { width: 1000, height: 640 } })) {
  test(`o dedo acerta a letra em ruína e montada, com folga de 26 px (${name})`, async ({ page }) => {
    await page.setViewportSize(size);
    await open(page, '&seed=4');
    const check = () =>
      page.evaluate(() => {
        const { letters } = window.__piece!.world;
        const shards = window.probe.shards();
        const picked = shards.map((s) => letters.pick(s.x, s.y));
        const around = shards.flatMap((s) =>
          [0, 1, 2, 3, 4, 5, 6, 7].map((k) => letters.pick(s.x + 26 * Math.cos((k * Math.PI) / 4), s.y + 26 * Math.sin((k * Math.PI) / 4))),
        );
        const onScreen = shards.filter((s) => s.x > 0 && s.x < innerWidth && s.y > 0 && s.y < innerHeight).length;
        return { picked, missed: around.filter((i) => i < 0).length, onScreen, far: letters.pick(innerWidth / 2, innerHeight * 0.95) };
      });
    const ruin = await check();
    // Os cacos vêm em ordem de letra: o centro de cada um precisa devolver a letra dele.
    expect(ruin.picked).toEqual([...ruin.picked].sort((a, b) => a - b));
    expect(new Set(ruin.picked).size).toBe(16);
    expect(ruin.missed).toBe(0);
    expect(ruin.onScreen).toBe(ruin.picked.length);
    expect(ruin.far).toBe(-1);

    await page.evaluate(() => {
      window.probe.tapAll();
      window.__piece!.advance(8);
    });
    const whole = await check();
    expect(new Set(whole.picked).size).toBe(16);
    expect(whole.missed).toBe(0);
  });
}

test('a letra segue o dedo com atraso, no mar e no céu', async ({ page }) => {
  await open(page);
  const distance = (x: number, y: number) =>
    page.evaluate(([x, y]) => {
      const [gx, gy, gz] = window.probe.glow[5]!;
      const at = window.probe.toScreen(gx!, gy!, gz!);
      return Math.hypot(at.x - x!, at.y - y!);
    }, [x, y]);
  const start = await page.evaluate(() => {
    const [x, y, z] = window.probe.glow[5]!;
    return window.probe.toScreen(x!, y!, z!);
  });
  const index = await page.evaluate(({ x, y }) => window.__piece!.world.letters.pick(x, y), start);
  expect(index).toBe(5);

  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 12, start.y);
  for (const [x, y] of [[620, 370], [380, 60]] as const) {
    await page.mouse.move(x, y);
    await page.evaluate(() => window.__piece!.advance(0.05));
    expect(await distance(x, y)).toBeGreaterThan(60);
    await page.evaluate(() => window.__piece!.advance(1.5));
    expect(await distance(x, y)).toBeLessThan(45);
  }
  await page.mouse.up();
  await page.evaluate(() => window.__piece!.advance(6));
  // Solta no céu, volta para o mar.
  expect(await page.evaluate(() => window.probe.glow[5]![1]!)).toBeLessThan(6);
});

test('tocar num caco que flutua vale como tocar na letra dele', async ({ page }) => {
  await open(page);
  const count = await page.evaluate(() => {
    const { world, stage, advance } = window.__piece!;
    const [x, y, z] = window.probe.glow[7]!;
    const at = window.probe.toScreen(x!, y! + 2, z!);
    const point = world.matter.raycast(at.x, at.y, stage.camera.position.clone());
    world.letters.tap(point);
    advance(2.1);
    return { count: world.letters.assembledCount, behind: z! - point.z };
  });
  expect(count.behind).toBeGreaterThan(5);
  expect(count.count).toBeGreaterThan(2);
});

test('a corrente empurra devagar e ninguém sai do mundo', async ({ page }) => {
  await open(page);
  const { moved, after } = await page.evaluate(() => {
    const { world, advance } = window.__piece!;
    world.drawing.flowAt = (_x, _z, out) => out.set(5, -5);
    const before = window.probe.glow.map((g) => [...g]);
    advance(3);
    const moved = window.probe.glow.map((g, i) => g[0]! - before[i]![0]!);
    advance(90);
    return { moved, after: window.probe.glow };
  });
  expect(Math.max(...moved)).toBeGreaterThan(1);
  expect(Math.max(...moved)).toBeLessThan(12);
  for (const [x, , z] of after) {
    expect(Math.abs(x!)).toBeLessThanOrEqual(82);
    expect(z!).toBeGreaterThanOrEqual(-90);
    expect(z!).toBeLessThanOrEqual(30);
  }
});

test('funciona em silêncio e com movimento reduzido', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, '&still=1&audio=silent');
  const count = await page.evaluate(() => {
    window.probe.tapAll();
    window.__piece!.advance(2.1);
    return window.__piece!.world.letters.assembledCount;
  });
  expect(count).toBe(16);
  expect(errors).toEqual([]);
});

test('o traço da pessoa aparece na disposição das letras', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => window.__site);
  // Em pé, a câmera do espaço vazio fica tão longe que o mar vira uma faixa: ali só a horizontal se lê bem.
  for (const { least, ...size } of [{ width: 1000, height: 640, least: 0.95 }, { width: 390, height: 844, least: 0.5 }]) {
    await page.setViewportSize(size);
    await page.waitForFunction((w) => window.innerWidth === w, size.width);
    const { across, along, gap, inside } = await page.evaluate(async () => {
      const { enter, stage, world } = window.__site!;
      stage.stop();
      const spots = Array.from({ length: 16 }, (_, i) => ({ x: 0.15 + (0.7 * i) / 15, y: 0.5 - 0.25 * Math.sin((i / 15) * Math.PI * 2) }));
      await enter({ points: spots.map((s, t) => ({ ...s, t })), length: 0.8, energy: 0.4, spots }, 1);
      const seen: { x: number; y: number }[] = [];
      const { matter, letters } = world()!;
      const point = stage.camera.position.clone();
      matter.setGlow = (i, x, _y, z) => {
        point.set(x, 0, z).project(stage.camera);
        seen[i] = { x: (point.x + 1) / 2, y: (1 - point.y) / 2 };
      };
      letters.update({ dt: 1 / 60, time: 0, audio: { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) } });
      const match = (key: 'x' | 'y') => {
        const mean = (list: { x: number; y: number }[]) => list.reduce((sum, p) => sum + p[key], 0) / list.length;
        const [a, b] = [mean(spots), mean(seen)];
        let [ab, aa, bb] = [0, 0, 0];
        seen.forEach((p, i) => {
          const [u, v] = [spots[i]![key] - a, p[key] - b];
          ab += u * v;
          aa += u * u;
          bb += v * v;
        });
        return ab / Math.sqrt(aa * bb);
      };
      const gaps = seen.flatMap((p, i) => seen.slice(i + 1).map((q) => Math.hypot((p.x - q.x) * innerWidth, (p.y - q.y) * innerHeight)));
      return { across: match('x'), along: match('y'), gap: Math.min(...gaps), inside: seen.every((p) => p.x > 0.03 && p.x < 0.97 && p.y > 0 && p.y < 0.97) };
    });
    expect(across).toBeGreaterThan(0.95);
    expect(along).toBeGreaterThan(least);
    expect(gap).toBeGreaterThan(12);
    expect(inside).toBe(true);
  }
});
