import { Color, PerspectiveCamera, Scene, Vector2, Vector3, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import { BOUNDS, type Ctx, type Frame, type Levels, SKY_REACH } from '../../core/contract';
import { createRandom } from '../../core/random';
import { createMatter, createSea } from './water';

const WIDTH = 1440;
const HEIGHT = 900;

function setup({ seed = 1, energy = 0.5, reducedMotion = false, width = WIDTH, height = HEIGHT, z = 82 } = {}) {
  const camera = new PerspectiveCamera(50, width / height, 0.1, 1200);
  camera.position.set(0, 24, z);
  camera.lookAt(0, 0, -8);
  camera.updateMatrixWorld();
  const renderer = {
    domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width, height }) },
    getDrawingBufferSize: (out: Vector2) => out.set(width, height),
  } as unknown as WebGLRenderer;
  const scene = new Scene();
  const ctx: Ctx = {
    scene,
    camera,
    renderer,
    rng: createRandom(seed),
    gesture: { points: [], length: 0.5, energy, spots: [] },
    world: {
      space: {
        horizonColor: new Color(0x023e7d),
        moonDirection: new Vector3(0.3, 0.35, -0.9).normalize(),
        layout: [],
        resize() {}, orbit() {}, zoom() {}, recenter() {},
        update() {},
        dispose() {},
      },
    },
    hour: 21,
    reducedMotion,
  };
  const levels: Levels = { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) };
  const frame: Frame = { dt: 1 / 60, time: 0, audio: levels };
  const matter = createMatter(ctx);
  const run = (seconds: number) => {
    for (let i = Math.round(seconds * 60); i > 0; i--) {
      frame.time += frame.dt;
      matter.update(frame);
    }
  };
  return { matter, scene, camera, levels, run };
}

/** Maior altura e menor altura no trecho onde ficam as letras. */
function range(matter: { heightAt(x: number, z: number): number }): number {
  let low = Infinity;
  let high = -Infinity;
  for (let x = -80; x <= 80; x += 4) {
    for (let z = -80; z <= 28; z += 4) {
      const y = matter.heightAt(x, z);
      low = Math.min(low, y);
      high = Math.max(high, y);
    }
  }
  return high - low;
}

describe('forma do mar', () => {
  it('heightAt desfaz o deslocamento horizontal das ondas', () => {
    const point = new Vector3();
    for (const energy of [0, 0.5, 1]) {
      const sea = createSea(createRandom(3), energy);
      sea.setScale(1.6);
      sea.originZ = 82;
      sea.advance(7, 1);
      sea.tap(5, -5, 2);
      sea.advance(0.8, 1);
      let worst = 0;
      let push = 0;
      for (let x = BOUNDS.minX; x <= BOUNDS.maxX; x += 3.7) {
        for (let z = BOUNDS.minZ; z <= BOUNDS.maxZ; z += 3.3) {
          sea.displace(x, z, point);
          push = Math.max(push, Math.hypot(point.x - x, point.z - z));
          worst = Math.max(worst, Math.abs(sea.heightAt(point.x, point.z) - point.y));
        }
      }
      expect(worst).toBeLessThan(0.05);
      if (energy === 1) expect(push).toBeGreaterThan(2);
    }
  });

  it('mesma semente dá o mesmo mar, e outra semente dá outro', () => {
    const at = (seed: number) => {
      const { matter, run } = setup({ seed });
      run(2);
      return [matter.heightAt(0, 0), matter.heightAt(30, -20), matter.heightAt(-50, 10)];
    };
    expect(at(5)).toEqual(at(5));
    expect(at(5)).not.toEqual(at(6));
  });

  it('gesto calmo dá mar calmo', () => {
    const [calm, medium, wild] = [0, 0.5, 1].map((energy) => range(setup({ energy }).matter));
    expect(calm).toBeLessThan(2);
    expect(medium).toBeGreaterThan(calm! * 2);
    expect(wild).toBeGreaterThan(medium! * 1.5);
  });

  it('em tela em pé, as ondas caem pela metade', () => {
    const wide = range(setup().matter);
    const tall = range(setup({ width: 390, height: 844 }).matter);
    expect(tall / wide).toBeGreaterThan(0.4);
    expect(tall / wide).toBeLessThan(0.6);
  });
});

describe('música', () => {
  it('o grave aumenta as ondas, sem tranco', () => {
    const quiet = setup();
    const loud = setup();
    quiet.run(3);
    loud.run(3);
    loud.levels.playing = true;
    loud.levels.bass = 1;
    // A pancada chega inteira de um quadro para o outro. A altura não pode acompanhar o degrau.
    let last = loud.matter.heightAt(0, 0);
    let jump = 0;
    let usual = 0;
    let before = quiet.matter.heightAt(0, 0);
    for (let i = 0; i < 240; i++) {
      quiet.run(1 / 60);
      loud.run(1 / 60);
      jump = Math.max(jump, Math.abs(loud.matter.heightAt(0, 0) - last));
      usual = Math.max(usual, Math.abs(quiet.matter.heightAt(0, 0) - before));
      last = loud.matter.heightAt(0, 0);
      before = quiet.matter.heightAt(0, 0);
    }
    expect(jump).toBeLessThan(usual * 2);
    expect(range(loud.matter)).toBeGreaterThan(range(quiet.matter) * 1.4);
  });

  it('com movimento reduzido, o grave não mexe no mar', () => {
    const quiet = setup({ reducedMotion: true });
    const loud = setup({ reducedMotion: true });
    loud.levels.bass = 1;
    quiet.run(2);
    loud.run(2);
    expect(loud.matter.heightAt(10, 0)).toBe(quiet.matter.heightAt(10, 0));
  });
});

describe('toque', () => {
  it('o anel se espalha, chega longe depois e some', () => {
    const still = setup({ energy: 0 });
    const touched = setup({ energy: 0 });
    touched.matter.tap(new Vector3(0, 0, 0), 1);
    const seen = [0, 0, 0];
    const peak = [0, 0, 0];
    for (let i = 0; i < 60 * 4; i++) {
      still.run(1 / 60);
      touched.run(1 / 60);
      [6, 18, 30].forEach((x, k) => {
        const lift = touched.matter.heightAt(x, 0) - still.matter.heightAt(x, 0);
        if (lift > peak[k]!) [peak[k], seen[k]] = [lift, i / 60];
      });
    }
    expect(peak[0]).toBeGreaterThan(0.8);
    expect(peak[2]).toBeGreaterThan(0.25);
    expect(seen[0]).toBeLessThan(seen[1]!);
    expect(seen[1]).toBeLessThan(seen[2]!);
    still.run(3);
    touched.run(3);
    expect(touched.matter.heightAt(30, 0)).toBe(still.matter.heightAt(30, 0));
  });

  it('guarda 8 anéis e troca o mais velho pelo nono', () => {
    const sea = createSea(createRandom(1), 0);
    for (let i = 0; i < 9; i++) {
      sea.tap(i, 0, 1);
      sea.advance(0.1, 1);
    }
    const xs = Array.from({ length: 8 }, (_, i) => sea.rings[i * 4]).sort((a, b) => a! - b!);
    expect(xs).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('toque no céu não mexe na água', () => {
    const still = setup();
    const touched = setup();
    touched.matter.tap(new Vector3(0, 60, 0), 1);
    still.run(0.5);
    touched.run(0.5);
    expect(touched.matter.heightAt(6, 0)).toBe(still.matter.heightAt(6, 0));
  });
});

describe('raycast', () => {
  const out = new Vector3();

  it('devolve o ponto do mar que está debaixo do dedo', () => {
    for (const shape of [{}, { width: 390, height: 844, z: 160 }]) {
      const { matter, camera, run } = setup({ energy: 1, ...shape });
      run(2);
      for (const x of [-20, 0, 20]) {
        for (const z of [20, -8, -60, -90]) {
          const target = new Vector3(x, matter.heightAt(x, z), z).project(camera);
          const width = shape.width ?? WIDTH;
          const height = shape.height ?? HEIGHT;
          const px = ((target.x + 1) / 2) * width;
          const py = ((1 - target.y) / 2) * height;
          matter.raycast(px, py, out);
          expect(out.y).toBeCloseTo(matter.heightAt(out.x, out.z), 5);
          out.project(camera);
          expect(Math.abs(((out.x + 1) / 2) * width - px)).toBeLessThan(1);
          expect(Math.abs(((1 - out.y) / 2) * height - py)).toBeLessThan(1);
        }
      }
    }
  });

  it('acima do horizonte ou longe demais, para a 110 unidades', () => {
    const { matter, camera } = setup();
    for (const y of [0, 100, 195]) {
      matter.raycast(700, y, out);
      expect(out.distanceTo(camera.position)).toBeCloseTo(SKY_REACH, 3);
      expect(out.y).toBeGreaterThan(10);
    }
    for (let y = 0; y <= HEIGHT; y += 5) {
      matter.raycast(200, y, out);
      expect(out.toArray().every(Number.isFinite)).toBe(true);
      expect(out.distanceTo(camera.position)).toBeLessThan(200);
    }
  });
});

it('dispose tira o mar da cena', () => {
  const { matter, scene } = setup();
  expect(scene.children).toHaveLength(1);
  matter.dispose();
  expect(scene.children).toHaveLength(0);
});
