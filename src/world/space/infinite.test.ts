import { type Color, PerspectiveCamera, Scene, Vector2, Vector3, type WebGLRenderer } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ctx, Frame, Space } from '../../core/contract';
import { createRandom } from '../../core/random';
import { createPalette, createSpace, eachExtreme, type Framing, frameWord, LETTER_HEIGHT, paletteAt, poseCamera } from './infinite';

const SCREENS = [[360, 740], [390, 844], [768, 1024], [1440, 900]] as const;
/** Fora dos critérios, mas também precisam funcionar: celular deitado, telas largas e curtas. */
const OTHERS = [[844, 390], [360, 640], [1000, 1000], [1920, 1080], [2560, 1080]] as const;

/** Medido por fora do código da peça: textos de 200 px nos cantos e o player embaixo, no centro. */
const zones = (w: number, h: number) => [
  { name: 'canto de cima, à esquerda', x0: 0, x1: 44, y0: 0, y1: 224 },
  { name: 'canto de cima, à direita', x0: w - 44, x1: w, y0: 0, y1: 224 },
  { name: 'canto de baixo, à esquerda', x0: 0, x1: 44, y0: h - 224, y1: h },
  { name: 'canto de baixo, à direita', x0: w - 44, x1: w, y0: h - 224, y1: h },
  { name: 'player', x0: w / 2 - 135, x1: w / 2 + 135, y0: h - 130, y1: h },
];

const point = new Vector3();
type Box = { x0: number; x1: number; y0: number; y1: number };

function screenBox(camera: PerspectiveCamera, w: number, h: number, slot: Space['layout'][number], width = 6.04): Box {
  const box: Box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (const x of [-width / 2, width / 2]) {
    for (const y of [0, LETTER_HEIGHT]) {
      for (const z of [-1, 1]) {
        point.set(slot.x + x * slot.scale, y * slot.scale, slot.z + z * slot.scale).project(camera);
        const px = ((point.x + 1) / 2) * w;
        const py = ((1 - point.y) / 2) * h;
        box.x0 = Math.min(box.x0, px);
        box.x1 = Math.max(box.x1, px);
        box.y0 = Math.min(box.y0, py);
        box.y1 = Math.max(box.y1, py);
      }
    }
  }
  return box;
}

function problems(box: Box, w: number, h: number): string[] {
  const found = box.x0 < 0 || box.x1 > w || box.y0 < 0 || box.y1 > h ? ['fora da tela'] : [];
  for (const z of zones(w, h)) {
    if (box.x1 > z.x0 && box.x0 < z.x1 && box.y1 > z.y0 && box.y0 < z.y1) found.push(z.name);
  }
  return found;
}

function setup(w: number, h: number, options: { seed?: number; hour?: number; reducedMotion?: boolean } = {}) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, w / h, 0.1, 1200);
  const renderer = { getSize: (out: Vector2) => out.set(w, h), getPixelRatio: () => 1 } as unknown as WebGLRenderer;
  const space = createSpace({
    scene, camera, renderer,
    rng: createRandom(options.seed ?? 1),
    gesture: { points: [], length: 1, energy: 0.5, spots: [] },
    world: {},
    hour: options.hour ?? 21,
    reducedMotion: options.reducedMotion ?? false,
  } satisfies Ctx);
  return { scene, camera, space };
}

const frame: Frame = {
  dt: 0.05,
  time: 0,
  audio: { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) },
};
const at = (time: number, dt = 0.05): Frame => ({ ...frame, time, dt });

function movePointer(clientX: number, clientY: number, pointerType = 'mouse', buttons = 0): void {
  window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX, clientY, pointerType, buttons }));
}

beforeEach(() => void vi.stubGlobal('window', new EventTarget()));
afterEach(() => void vi.unstubAllGlobals());

describe('enquadramento', () => {
  for (const [w, h] of [...SCREENS, ...OTHERS]) {
    it(`as 16 letras aparecem inteiras e livres em ${w}x${h}, nos extremos da câmera`, () => {
      const camera = new PerspectiveCamera();
      const layout = Array.from({ length: 16 }, () => ({ x: 0, z: 0, scale: 1 }));
      const framing: Framing = { fov: 50, base: new Vector3(), target: new Vector3(), distance: 1, step: 1 };
      frameWord(camera, w, h, 1, 1, layout, framing);
      const found: string[] = [];
      let poses = 0;
      eachExtreme(1, 1, (...pose) => {
        poses++;
        poseCamera(camera, framing, ...pose);
        layout.forEach((slot, i) => {
          for (const p of problems(screenBox(camera, w, h, slot), w, h)) found.push(`letra ${i}: ${p}`);
        });
        return true;
      });
      expect(poses).toBe(16);
      expect(found).toEqual([]);
    });
  }

  for (const [w, h] of SCREENS) {
    it(`e também em ${w}x${h} com a peça andando 10 minutos e o ponteiro nos quatro cantos`, () => {
      const { space, camera } = setup(w, h, { seed: 5 });
      const found = new Set<string>();
      const seen = { min: Infinity, max: -Infinity };
      for (let i = 0; i < 6000; i++) {
        if (i % 300 === 0) movePointer((i / 300) % 2 ? 0 : w, Math.floor(i / 600) % 2 ? 0 : h);
        space.update(at(i / 10, 0.05));
        seen.min = Math.min(seen.min, camera.position.x);
        seen.max = Math.max(seen.max, camera.position.x);
        space.layout.forEach((slot, k) => {
          for (const p of problems(screenBox(camera, w, h, slot), w, h)) found.add(`letra ${k}: ${p}`);
        });
      }
      expect([...found]).toEqual([]);
      expect(seen.max - seen.min).toBeGreaterThan(1);
    });
  }

  it('uma linha na horizontal, duas na vertical, sem letra encostada na vizinha', () => {
    const rows = (w: number, h: number) => {
      const { space, camera } = setup(w, h, { reducedMotion: true });
      const boxes = space.layout.map((slot) => screenBox(camera, w, h, slot, 1.6));
      const breaks = boxes.flatMap((box, i) => (i > 0 && box.x0 < boxes[i - 1]!.x0 ? [i] : []));
      const heights = boxes.map((box) => box.y1 - box.y0);
      return { breaks, smallest: Math.min(...heights), gap: boxes[9]!.y0 - boxes[4]!.y1 };
    };
    expect(rows(1440, 900).breaks).toEqual([]);
    expect(rows(390, 844).breaks).toEqual([9]);
    expect(rows(1440, 900).smallest).toBeGreaterThan(85);
    // Tela em pé: letras com mais de 40 px e uma linha bem longe da outra.
    expect(rows(360, 740).smallest).toBeGreaterThan(40);
    expect(rows(390, 844).smallest).toBeGreaterThan(44);
    expect(rows(390, 844).gap).toBeGreaterThan(60);
    expect(rows(768, 1024).smallest).toBeGreaterThan(75);
  });

  it('resize muda os itens no lugar e acompanha a tela nova', () => {
    const { space, camera } = setup(1440, 900);
    const { layout, moonDirection } = space;
    const first = layout[0]!;
    const before = first.x;
    space.resize(390, 844);
    expect(space.layout).toBe(layout);
    expect(space.moonDirection).toBe(moonDirection);
    expect(layout[0]).toBe(first);
    expect(first.x).not.toBeCloseTo(before);
    expect(camera.aspect).toBeCloseTo(390 / 844);
    const fresh = setup(390, 844).space;
    expect(layout).toEqual(fresh.layout);
  });
});

describe('câmera', () => {
  const pose = (camera: PerspectiveCamera) => [...camera.position.toArray(), ...camera.quaternion.toArray()];

  it('fica parada com movimento reduzido, mesmo com o ponteiro', () => {
    const { space, camera } = setup(1440, 900, { reducedMotion: true });
    const before = pose(camera);
    movePointer(1440, 0);
    for (let i = 1; i < 400; i++) space.update(at(i / 20));
    expect(pose(camera)).toEqual(before);
  });

  it('segue o mouse solto, e ignora o dedo e o arrasto', () => {
    const run = (...move: Parameters<typeof movePointer>) => {
      const { space, camera } = setup(1440, 900);
      movePointer(...move);
      for (let i = 1; i < 100; i++) space.update(at(i / 20));
      space.dispose();
      return pose(camera);
    };
    const still = run(720, 450);
    expect(run(1440, 0)).not.toEqual(still);
    expect(run(1440, 0, 'touch')).toEqual(still);
    expect(run(1440, 0, 'mouse', 1)).toEqual(still);
  });

  it('anda devagar', () => {
    const { space, camera } = setup(1440, 900);
    const last = camera.position.clone();
    let fastest = 0;
    for (let i = 1; i < 6000; i++) {
      space.update(at(i / 20));
      fastest = Math.max(fastest, camera.position.distanceTo(last) * 20);
      last.copy(camera.position);
    }
    expect(fastest).toBeGreaterThan(0.1);
    expect(fastest).toBeLessThan(1.5);
  });
});

describe('lua', () => {
  it('muda com a semente e nunca passa atrás dos textos nem do horizonte', () => {
    const found = new Set<string>();
    const places = new Set<string>();
    for (const [w, h] of SCREENS) {
      for (let seed = 1; seed <= 60; seed++) {
        const { space, camera } = setup(w, h, { seed });
        const framing: Framing = { fov: 50, base: new Vector3(), target: new Vector3(), distance: 1, step: 1 };
        frameWord(camera, w, h, 1, 1, space.layout, framing);
        if (w === 1440) places.add(space.moonDirection.x.toFixed(2));
        eachExtreme(1, 1, (...pose) => {
          poseCamera(camera, framing, ...pose);
          const at = point.copy(space.moonDirection).multiplyScalar(1000).add(camera.position).project(camera);
          const x = ((at.x + 1) / 2) * w;
          const y = ((1 - at.y) / 2) * h;
          const r = (h / 2 / Math.tan((camera.fov * Math.PI) / 360)) * Math.tan((1.75 * Math.PI) / 180) * 1.1;
          for (const p of problems({ x0: x - r, x1: x + r, y0: y - r, y1: y + r }, w, h)) found.add(`${w}x${h}: ${p}`);
          if (space.moonDirection.y < Math.sin((1.75 * Math.PI) / 180)) found.add(`${w}x${h}: no horizonte`);
          return true;
        });
        space.dispose();
      }
    }
    expect([...found]).toEqual([]);
    expect(places.size).toBeGreaterThan(20);
  });
});

describe('hora', () => {
  const hsl = { h: 0, s: 0, l: 0 };
  const hue = (color: Color) => color.getHSL(hsl, 'srgb').h * 360;

  it('só muda a claridade: a matiz é sempre a do site', () => {
    const palette = createPalette();
    for (let hour = 0; hour < 24; hour += 0.1) {
      paletteAt(hour, palette);
      for (const color of [palette.horizon, palette.mid, palette.zenith]) {
        expect(Math.abs(hue(color) - 211)).toBeLessThan(5);
      }
    }
  });

  it('passa de uma parte do dia à outra sem salto, inclusive à meia-noite', () => {
    const [a, b] = [createPalette(), createPalette()];
    for (let hour = 0; hour < 24; hour += 0.05) {
      paletteAt(hour, a);
      paletteAt(hour + 0.05, b);
      for (const key of ['horizon', 'mid', 'zenith'] as const) {
        expect(Math.abs(a[key].b - b[key].b)).toBeLessThan(0.012);
      }
      expect(Math.abs(a.stars - b.stars)).toBeLessThan(0.03);
    }
  });

  it('dá cinco céus diferentes, e à noite o horizonte é o azul do site', () => {
    const palette = createPalette();
    const skies = [3, 8, 14, 18.5, 22].map((hour) => {
      paletteAt(hour, palette);
      return `${palette.horizon.getHexString()} ${palette.zenith.getHexString()}`;
    });
    expect(new Set(skies).size).toBe(5);
    expect(skies[4]).toMatch(/^023e7d/);
  });
});

describe('ciclo de vida', () => {
  it('mesma semente, mesmo espaço', () => {
    const { space: a } = setup(390, 844, { seed: 9 });
    const { space: b } = setup(390, 844, { seed: 9 });
    const { space: c } = setup(390, 844, { seed: 10 });
    expect(a.moonDirection).toEqual(b.moonDirection);
    expect(a.layout).toEqual(b.layout);
    expect(a.moonDirection).not.toEqual(c.moonDirection);
  });

  it('a neblina tem a cor do horizonte, e o dispose devolve tudo', () => {
    const { space, scene, camera } = setup(1440, 900);
    expect(scene.fog?.color.equals(space.horizonColor)).toBe(true);
    space.dispose();
    expect(scene.fog).toBeNull();
    expect(scene.children).toHaveLength(0);
    expect(camera.fov).toBe(50);
  });
});
