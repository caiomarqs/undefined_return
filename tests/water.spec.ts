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
      fragmentShader: 'centroid varying vec3 vWorld; void main() { gl_FragColor = vec4(vWorld, 1.0); }',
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

for (const { energy, size } of [
  { energy: 0, size: { width: 1000, height: 640 } },
  { energy: 0.5, size: { width: 1000, height: 640 } },
  { energy: 1, size: { width: 1000, height: 640 } },
  { energy: 1, size: { width: 390, height: 844 } },
]) {
  test(`heightAt bate com o mar desenhado, com anéis, energy ${energy}, ${size.width}x${size.height}`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize(size);
    await open(page, `seed=4&t=5&energy=${energy}&audio=loud`);
    await page.evaluate(() => {
      const { world, advance, stage } = window.__piece!;
      const point = stage.camera.position.clone();
      world.matter.tap(point.set(-20, 0, 5), 1);
      advance(0.5);
      world.matter.tap(point.set(20, 0, -40), 1);
      advance(0.6);
    });
    const result = await measure(page);
    console.log(energy, size.width, JSON.stringify(result));
    expect(result.count).toBeGreaterThan(5000);
    expect(result.high - result.low).toBeGreaterThan(1);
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

test('o mar chega ao horizonte e some na cor dele, sem emenda', async ({ page }) => {
  await open(page, 'seed=3&t=3&energy=1');
  const steps = await page.evaluate(() => {
    const { stage, world } = window.__piece!;
    world.matter.params!.moonlight = 0;
    window.__piece!.advance(1 / 60);
    const gl = stage.renderer.getContext();
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
    const pixels = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    const horizon = stage.camera.position.clone();
    stage.camera.getWorldDirection(horizon).setY(0).normalize().multiplyScalar(1e6).add(stage.camera.position);
    const row = Math.round(((horizon.project(stage.camera).y + 1) / 2) * h);
    let worst = 0;
    for (let y = row - 4; y <= row + 4; y++) {
      for (let x = 0; x < w; x++) {
        for (let c = 0; c < 3; c++) {
          worst = Math.max(worst, Math.abs(pixels[(y * w + x) * 4 + c]! - pixels[((y + 1) * w + x) * 4 + c]!));
        }
      }
    }
    return worst;
  });
  expect(steps).toBeLessThanOrEqual(3);
});
