import { expect, type Page, test } from '@playwright/test';
import { watchErrors } from './helpers';

const open = async (page: Page, query: string) => {
  await page.goto(`/dev/piece.html?${query}`);
  await page.waitForFunction(() => document.documentElement.dataset.ready);
};

test('três traços em alturas diferentes escutam partes diferentes do som', async ({ page }) => {
  const errors = watchErrors(page);
  /** Luz de cada traço, somada em uma faixa da tela em volta dele. */
  const light = async (audio: string) => {
    await open(page, `piece=infinite,current&seed=3&t=0.1&audio=${audio}`);
    return page.evaluate(() => {
      const { stage, world, advance } = window.__piece!;
      const point = stage.camera.position.clone();
      const heights = [0.86, 0.5, 0.12];
      for (const y of heights) {
        for (let i = 0; i <= 40; i++) {
          world.matter.raycast((0.1 + (0.8 * i) / 40) * innerWidth, y * innerHeight, point);
          if (i === 0) world.drawing.begin(point);
          else world.drawing.extend(point);
        }
        world.drawing.end();
      }
      // Só a correnteza, sobre o fundo liso.
      for (const child of stage.scene.children) if (child.name !== 'current') child.visible = false;
      advance(3);
      const gl = stage.renderer.getContext();
      const { drawingBufferWidth: w, drawingBufferHeight: h } = gl;
      const pixels = new Uint8Array(w * h * 4);
      const sums = [0, 0, 0];
      for (let shot = 0; shot < 6; shot++) {
        advance(0.35);
        gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        heights.forEach((y, k) => {
          for (let py = Math.round((1 - y - 0.09) * h); py < (1 - y + 0.09) * h; py++) {
            for (let px = 0; px < w; px++) sums[k]! += Math.max(0, pixels[(py * w + px) * 4]! - 2) / 1e4;
          }
        });
      }
      return sums;
    });
  };
  const silent = await light('silent');
  const gains: Record<string, number[]> = {};
  for (const audio of ['bass', 'mid', 'high']) gains[audio] = (await light(audio)).map((v, k) => v / silent[k]!);
  console.log('ganho sobre o silêncio (traço baixo, médio, alto)', JSON.stringify(gains, (_, v) => (typeof v === 'number' ? +v.toFixed(2) : v)));

  expect(Math.min(...silent)).toBeGreaterThan(5);
  ['bass', 'mid', 'high'].forEach((audio, own) => {
    gains[audio]!.forEach((gain, k) => {
      if (k === own) expect(gain, `${audio} no traço ${k}`).toBeGreaterThan(1.25);
      else expect(gain, `${audio} no traço ${k}`).toBeLessThan(1.12);
    });
  });
  expect(errors).toEqual([]);
});

for (const size of [{ width: 1000, height: 640 }, { width: 390, height: 844 }]) {
  test(`oito traços longos não afundam com energy 1 e gastam até 10 draw calls, ${size.width}x${size.height}`, async ({ page }) => {
    const errors = watchErrors(page);
    await page.setViewportSize(size);
    await open(page, 'piece=infinite,water,current&seed=4&t=0.1&energy=1&audio=loud');
    const result = await page.evaluate(async () => {
      const load = (path: string) => import(/* @vite-ignore */ path) as Promise<typeof import('three')>;
      const THREE = await load('/@id/three');
      const { stage, world, advance } = window.__piece!;
      const { renderer, scene, camera } = stage;
      const water = scene.getObjectByName('water') as InstanceType<typeof THREE.Mesh>;
      const root = scene.getObjectByName('current')!;
      const band = root.children[0] as InstanceType<typeof THREE.Mesh>;
      const point = camera.position.clone();
      for (let k = 0; k < 7; k++) {
        for (let i = 0; i <= 80; i++) {
          const x = 0.05 + (0.9 * i) / 80;
          world.matter.raycast(x * innerWidth, (0.5 + 0.055 * k + 0.05 * Math.sin(x * 9 + k)) * innerHeight, point);
          if (i === 0) world.drawing.begin(point);
          else world.drawing.extend(point);
        }
        world.drawing.end();
      }
      const others = scene.children.filter((child) => child !== root && child !== water);
      const visible = others.map((child) => child.visible);
      others.forEach((child) => (child.visible = false));
      water.visible = false;
      advance(3);
      const { calls } = renderer.info.render;

      // O feixe e o mar com os próprios vertex shaders, gravando em cada pixel onde o feixe está no mundo.
      const own = band.material as InstanceType<typeof THREE.ShaderMaterial>;
      const sea = water.material as InstanceType<typeof THREE.ShaderMaterial>;
      const probe = new THREE.ShaderMaterial({
        uniforms: own.uniforms,
        side: THREE.DoubleSide,
        vertexShader: own.vertexShader
          .replace('varying float vAlong;', 'varying float vAlong; varying vec3 vPlace; varying float vSky;')
          .replace('vAlong = r.along;', 'vAlong = r.along; vPlace = r.place; vSky = r.sky;'),
        fragmentShader: `varying vec3 vPlace; varying float vSky; varying float vAlpha; varying vec4 vBed;
          void main() { if (vBed.w > 0.5 || vAlpha < 0.1 || vSky > 0.0) discard; gl_FragColor = vec4(vPlace, 1.0); }`,
      });
      const hole = new THREE.ShaderMaterial({
        uniforms: sea.uniforms,
        vertexShader: sea.vertexShader,
        fragmentShader: 'void main() { gl_FragColor = vec4(0.0); }',
      });
      const w = Math.floor(innerWidth / 2);
      const h = Math.floor(innerHeight / 2);
      const target = new THREE.WebGLRenderTarget(w, h, { type: THREE.FloatType });
      const shoot = (withSea: boolean) => {
        band.material = probe;
        water.material = hole;
        water.visible = withSea;
        renderer.setRenderTarget(target);
        renderer.setClearColor(0, 0);
        renderer.clear();
        renderer.render(scene, camera);
        const pixels = new Float32Array(w * h * 4);
        renderer.readRenderTargetPixels(target, 0, 0, w, h, pixels);
        renderer.setRenderTarget(null);
        band.material = own;
        water.material = sea;
        water.visible = false;
        return pixels;
      };
      let all = 0;
      let hidden = 0;
      let sunk = 0;
      for (let shot = 0; shot < 4; shot++) {
        advance(0.6);
        const alone = shoot(false);
        const wet = shoot(true);
        const eye = camera.position;
        for (let i = 0; i < w * h; i++) {
          if (alone[i * 4 + 3] === 0) continue;
          all++;
          if (wet[i * 4 + 3] !== 0) continue;
          hidden++;
          // Escondido por uma onda que passa na frente está certo. Sem onda nenhuma na frente, afundou.
          const [x, y, z] = [alone[i * 4]!, alone[i * 4 + 1]!, alone[i * 4 + 2]!];
          const away = Math.hypot(eye.x - x, eye.y - y, eye.z - z);
          let blocked = false;
          for (let t = 1.5; t < 40 && !blocked; t += 0.5) {
            const k = t / away;
            blocked = world.matter.heightAt(x + (eye.x - x) * k, z + (eye.z - z) * k) > y + (eye.y - y) * k + 0.05;
          }
          if (!blocked) sunk++;
        }
      }
      probe.dispose();
      hole.dispose();
      target.dispose();
      others.forEach((child, i) => (child.visible = visible[i]!));
      return { calls, all, hidden: hidden / all, sunk: sunk / all };
    });
    console.log(size.width, JSON.stringify(result));
    expect(result.all).toBeGreaterThan(5000);
    expect(result.calls).toBeGreaterThan(0);
    expect(result.calls).toBeLessThanOrEqual(10);
    expect(result.sunk).toBeLessThan(0.015);
    expect(errors).toEqual([]);
  });
}

test('o traço aparece sob o dedo antes de soltar, no mar e no céu', async ({ page }) => {
  const errors = watchErrors(page);
  await open(page, 'piece=infinite,water,current&seed=2&t=0.5&energy=0.3&still=1');
  /**
   * No quadrado de 24 em volta do ponto: pixels que a correnteza acende com força, pixels das linhas do mar sem ela
   * e quantos desses continuam iguais com ela.
   */
  const seenAt = (x: number, y: number) =>
    page.evaluate(([x, y]) => {
      const { stage, advance } = window.__piece!;
      const root = stage.scene.getObjectByName('current')!;
      const gl = stage.renderer.getContext();
      const read = () => {
        const pixels = new Uint8Array(24 * 24 * 4);
        gl.readPixels(x! - 12, gl.drawingBufferHeight - y! - 12, 24, 24, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
        return pixels;
      };
      advance(1 / 60);
      const lit = read();
      root.visible = false;
      stage.render();
      const plain = read();
      root.visible = true;
      const green = (pixels: Uint8Array) => Array.from({ length: 24 * 24 }, (_, i) => pixels[i * 4 + 1]!);
      const [after, before] = [green(lit), green(plain)];
      const ground = Math.min(...before);
      const sea = before.flatMap((v, i) => (v > ground + 25 ? [i] : []));
      return {
        lit: after.filter((v, i) => v - before[i]! > 40).length,
        sea: sea.length,
        left: sea.filter((i) => Math.abs(after[i]! - before[i]!) < 10).length,
      };
    }, [x, y] as const);
  await page.mouse.move(120, 600);
  await page.mouse.down();
  // Desenhar pede segurar: arrastar direto no vazio navega.
  await page.waitForTimeout(450);
  for (let i = 1; i <= 12; i++) await page.mouse.move(120 + i * 20, 600 - i * 6);
  // Uma linha que atravessa o quadrado acende pelo menos um pixel por coluna.
  expect((await seenAt(360, 528)).lit).toBeGreaterThan(24);
  // O mar também é de linhas: para o traço se destacar, as de baixo dele precisam sumir.
  const onSea = await seenAt(260, 558);
  for (let i = 1; i <= 20; i++) await page.mouse.move(360 + i * 14, 528 - i * 21);
  const inSky = await seenAt(640, 108);
  console.log(JSON.stringify({ onSea, inSky }));
  expect(onSea.lit).toBeGreaterThan(24);
  expect(onSea.sea).toBeGreaterThan(48);
  expect(onSea.left).toBeLessThan(onSea.sea * 0.1);
  expect(inSky.lit).toBeGreaterThan(24);
  await page.mouse.up();
  expect(errors).toEqual([]);
});

test('ao girar o celular, o gesto continua dentro da tela', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page, 'piece=infinite,current&seed=2&t=3');
  const spread = () =>
    page.evaluate(() => {
      const { stage, advance } = window.__piece!;
      advance(0.1);
      const band = stage.scene.getObjectByName('current')!.children[0] as unknown as {
        material: { uniforms: { uShape: { value: { image: { data: Float32Array } } }; uRows: { value: { x: number }[] } } };
      };
      const { uShape, uRows } = band.material.uniforms;
      const point = stage.camera.position.clone();
      const xs = Array.from({ length: uRows.value[0]!.x }, (_, i) => {
        const { data } = uShape.value.image;
        return point.set(data[i * 4]!, 0, data[i * 4 + 2]!).project(stage.camera).x;
      });
      return [Math.min(...xs), Math.max(...xs)];
    });
  const tall = await spread();
  await page.setViewportSize({ width: 844, height: 390 });
  const wide = await spread();
  for (const [left, right] of [tall, wide]) {
    expect(left).toBeGreaterThan(-1);
    expect(left).toBeLessThan(-0.5);
    expect(right).toBeGreaterThan(0.5);
    expect(right).toBeLessThan(1);
  }
});
