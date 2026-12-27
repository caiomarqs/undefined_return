import { expect, type Page, test } from '@playwright/test';
import { watchErrors } from './helpers';

const open = async (page: Page, query: string) => {
  await page.goto(`/dev/piece.html?piece=water&${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready);
};

/**
 * Desenha a malha do mar com o próprio vertex shader, gravando em cada pixel a posição no mundo, e compara com
 * `heightAt` e `raycast`. Assim entra na conta o que a placa de vídeo desenhou, com triângulos e tudo.
 */
const measure = (page: Page) =>
  page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path) as Promise<typeof import('three')>;
    const THREE = await load('/@id/three');
    const { stage, world } = window.__piece!;
    const water = stage.scene.getObjectByName('water') as InstanceType<typeof THREE.Mesh>;
    const original = water.material as InstanceType<typeof THREE.ShaderMaterial>;
    const probe = new THREE.ShaderMaterial({
      uniforms: original.uniforms,
      vertexShader: original.vertexShader,
      fragmentShader: 'varying vec3 vWorld; void main() { gl_FragColor = vec4(vWorld, 1.0); }',
    });
    const w = Math.floor(innerWidth / 2);
    const h = Math.floor(innerHeight / 2);
    const target = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType });
    const hidden = stage.scene.children.filter((child) => child !== water && child.visible);
    hidden.forEach((child) => (child.visible = false));
    water.material = probe;
    stage.renderer.setRenderTarget(target);
    stage.renderer.setClearColor(0, 0);
    stage.renderer.clear();
    stage.renderer.render(stage.scene, stage.camera);
    const pixels = new Float32Array(w * h * 4);
    stage.renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
    stage.renderer.setRenderTarget(null);
    water.material = original;
    hidden.forEach((child) => (child.visible = true));
    probe.dispose();
    target.dispose();

    let count = 0;
    let worst = 0;
    let sum = 0;
    let low = Infinity;
    let high = -Infinity;
    let missed = 0;
    let rays = 0;
    const hit = stage.camera.position.clone();
    for (let py = 0; py < h; py++) {
      for (let px = 0; px < w; px++) {
        const i = (py * w + px) * 4;
        if (pixels[i + 3] === 0) continue;
        const [x, y, z] = [pixels[i]!, pixels[i + 1]!, pixels[i + 2]!];
        if (x < -82 || x > 82 || z < -90 || z > 30) continue;
        const error = Math.abs(world.matter.heightAt(x, z) - y);
        worst = Math.max(worst, error);
        sum += error;
        low = Math.min(low, y);
        high = Math.max(high, y);
        if (count++ % 53) continue;
        rays++;
        world.matter.raycast(((px + 0.5) / w) * innerWidth, (1 - (py + 0.5) / h) * innerHeight, hit);
        // Na beirada de uma crista, meio pixel separa a frente do fundo.
        if (Math.hypot(hit.x - x, hit.z - z) > 3) missed++;
      }
    }
    return { count, worst, mean: sum / count, low, high, missed: missed / rays };
  });

const wide = { width: 1000, height: 640 };
for (const { energy, size, view, turn } of [
  { energy: 0, size: wide, view: 'de frente', turn: [0, 0, 0] },
  { energy: 1, size: wide, view: 'de frente', turn: [0, 0, 0] },
  { energy: 1, size: wide, view: 'de trás', turn: [1.1, 0.1, 0] },
  { energy: 1, size: wide, view: 'a pino', turn: [0.2, 1.5, -3] },
  { energy: 0.5, size: wide, view: 'de perto', turn: [0.5, 0.05, 9] },
  { energy: 1, size: { width: 390, height: 844 }, view: 'de lado', turn: [0.55, 0, 0] },
] as const) {
  test(`heightAt bate com o mar desenhado, com anéis, energy ${energy}, ${view}, ${size.width}x${size.height}`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize(size);
    await page.goto(`/dev/piece.html?piece=infinite,water&seed=4&t=5&energy=${energy}&audio=loud`);
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    await page.evaluate(([dx, dy, zoom]) => {
      const { world, advance, stage } = window.__piece!;
      world.space.orbit(dx, dy);
      world.space.zoom(zoom);
      advance(1);
      const point = stage.camera.position.clone();
      world.matter.tap(point.set(-20, 0, 5), 1);
      advance(0.5);
      world.matter.tap(point.set(20, 0, -40), 1);
      advance(0.6);
    }, turn);
    const result = await measure(page);
    console.log(energy, view, JSON.stringify(result));
    expect(result.count).toBeGreaterThan(5000);
    expect(result.high - result.low).toBeGreaterThan(0.8);
    expect(result.worst).toBeLessThan(0.3);
    expect(result.missed).toBeLessThan(0.03);
    expect(errors).toEqual([]);
  });
}

test('um anel de toque levanta a caixa que boia', async ({ page }) => {
  await open(page, 'seed=2&t=2&energy=0.2&audio=silent');
  const { lift, calls } = await page.evaluate(() => {
    const { rebuild, advance, stage } = window.__piece!;
    const { calls } = stage.renderer.info.render;
    const box = () => {
      const { matter, space } = window.__piece!.world;
      const slot = space.layout[8]!;
      // As caixas vazias boiam em 2 + heightAt; a posição vem do objeto desenhado, não da conta.
      let y = NaN;
      stage.scene.traverse((node) => {
        const { x, z } = node.position;
        if ('isMesh' in node && x === slot.x && z === slot.z) y = node.position.y;
      });
      return { y, slot, matter };
    };
    const heights = (tap: boolean) => {
      rebuild(2);
      // Aqui só interessa a altura, e desenhar o mar 50 vezes por software leva minutos.
      stage.scene.getObjectByName('water')!.visible = false;
      advance(1);
      const { slot, matter } = box();
      if (tap) matter.tap(stage.camera.position.clone().set(slot.x + 8, 0, slot.z), 1);
      return Array.from({ length: 24 }, () => {
        advance(0.05);
        return box().y;
      });
    };
    const calm = heights(false);
    const touched = heights(true);
    return { lift: Math.max(...touched.map((y, i) => y - calm[i]!)), calls };
  });
  console.log('caixa subiu', lift.toFixed(2));
  expect(lift).toBeGreaterThan(0.8);
  expect(calls).toBeLessThan(30);
});

test('leve: uma chamada, até 40 mil triângulos e nenhuma textura', async ({ page }) => {
  await page.goto('/dev/piece.html?piece=infinite,water&seed=1&t=1');
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  const cost = await page.evaluate(() => {
    const { stage, world } = window.__piece!;
    world.letters.dispose();
    world.objects.dispose();
    stage.render();
    const { render, memory } = stage.renderer.info;
    return { calls: render.calls, triangles: render.triangles, textures: memory.textures };
  });
  expect(cost.calls).toBe(1);
  expect(cost.triangles).toBeLessThanOrEqual(40_000);
  expect(cost.textures).toBe(0);
});

for (const pattern of [0, 1, 2]) {
  test(`desenho ${pattern}: o mundo termina no fundo chapado, e nada pisca de um quadro ao outro`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/dev/piece.html?piece=infinite,water&seed=3&t=3&energy=1&audio=silent');
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    const result = await page.evaluate((pattern) => {
      const { stage, world, advance } = window.__piece!;
      world.letters.dispose();
      world.objects.dispose();
      world.matter.params!.pattern = pattern;
      const gl = stage.renderer.getContext();
      const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
      const shot = () => {
        advance(1 / 60);
        const pixels = new Uint8Array(w * h * 4);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      };
      const odd = (pixels: Uint8Array, i: number) => pixels[i] !== 0x02 || pixels[i + 1] !== 0x3e || pixels[i + 2] !== 0x7d;
      const views = [[0, 0, 0], [0.35, 0.15, 0], [0.2, 0.6, -2]].map(([dx, dy, zoom]) => {
        world.space.orbit(dx!, dy!);
        world.space.zoom(zoom!);
        advance(2);
        // Em câmera lenta, uma linha anda bem menos de um pixel. O que ainda acender e apagar entre dois quadros é cintilação.
        world.matter.params!.waveSpeed = 0.1;
        const [a, b, c] = [shot(), shot(), shot()];
        world.matter.params!.waveSpeed = 1;
        let blinks = 0;
        let lit = 0;
        let above = 0;
        const horizon = stage.camera.position.clone();
        stage.camera.getWorldDirection(horizon).setY(0).normalize().multiplyScalar(1e6).add(stage.camera.position);
        const row = Math.round(((horizon.project(stage.camera).y + 1) / 2) * h);
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            if (odd(b, i)) {
              lit++;
              if (y > row + 12) above++;
            }
            const [up, down] = [b[i + 1]! - a[i + 1]!, b[i + 1]! - c[i + 1]!];
            if (up * down > 0 && Math.min(Math.abs(up), Math.abs(down)) > 45) blinks++;
          }
        }
        return { lit: lit / (w * h), above, blinks: blinks / lit };
      });
      return views;
    }, pattern);
    console.log(pattern, JSON.stringify(result));
    for (const { lit, above, blinks } of result) {
      expect(lit).toBeGreaterThan(0.02);
      expect(above).toBe(0);
      expect(blinks).toBeLessThan(0.004);
    }
    expect(errors).toEqual([]);
  });
}

test('as linhas em volta de uma letra acesa ficam mais claras, e o anel é um traço claro no lugar certo', async ({ page }) => {
  await page.goto('/dev/piece.html?piece=infinite,water&seed=3&t=3&energy=0.3&audio=silent&still=1');
  await page.waitForFunction(() => document.documentElement.dataset.ready);
  const { dark, lit, far, ring } = await page.evaluate(() => {
    const { stage, world, advance } = window.__piece!;
    world.letters.dispose();
    world.objects.dispose();
    world.space.orbit(0, 0.8);
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [innerWidth, innerHeight];
    const pen = canvas.getContext('2d', { willReadFrequently: true })!;
    const point = stage.camera.position.clone();
    /** Verde mais alto e médio num quadrado em volta de um ponto do mar. */
    const read = (x: number, z: number, half: number) => {
      point.set(x, world.matter.heightAt(x, z), z).project(stage.camera);
      const [px, py] = [((point.x + 1) / 2) * innerWidth, ((1 - point.y) / 2) * innerHeight];
      const { data } = pen.getImageData(px - half, py - half, half * 2, half * 2);
      let [sum, top] = [0, 0];
      for (let i = 1; i < data.length; i += 4) {
        sum += data[i]!;
        top = Math.max(top, data[i]!);
      }
      return { mean: sum / (data.length / 4), top };
    };
    const draw = (seconds: number) => {
      advance(seconds);
      pen.drawImage(stage.renderer.domElement, 0, 0, innerWidth, innerHeight);
    };
    draw(0.02);
    const dark = read(10, -20, 24);
    world.matter.setGlow(5, 10, 2, -20, 1);
    draw(0.02);
    const lit = read(10, -20, 24);
    const far = read(-40, -20, 24);
    world.matter.setGlow(5, 0, 0, 0, 0);
    world.matter.tap(point.set(-10, 0, -20), 1);
    draw(1);
    // 13 unidades por segundo, em quatro direções.
    const ring = [[13, 0], [-13, 0], [0, 13], [0, -13]].map(([x, z]) => read(-10 + x!, -20 + z!, 4).top);
    return { dark, lit, far, ring };
  });
  expect(lit.mean).toBeGreaterThan(dark.mean + 4);
  expect(far.top).toBeLessThan(lit.top - 15);
  for (const top of ring) expect(top).toBeGreaterThan(200);
});
