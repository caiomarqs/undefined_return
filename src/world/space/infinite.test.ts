import { PerspectiveCamera, Scene, type Vector2, Vector3, type WebGLRenderer } from 'three';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOUNDS, type Ctx, type Frame, type Matter, type Space } from '../../core/contract';
import { createRandom } from '../../core/random';
import { createSea, type Sea } from '../matter/water';
import { createSpace, eachExtreme, type Framing, frameWord, LETTER_HEIGHT, poseCamera } from './infinite';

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

interface Options {
  seed?: number;
  hour?: number;
  reducedMotion?: boolean;
  sea?: Sea;
}

function setup(w: number, h: number, options: Options = {}) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, w / h, 0.1, 1200);
  const renderer = { getSize: (out: Vector2) => out.set(w, h), getPixelRatio: () => 1 } as unknown as WebGLRenderer;
  const { sea } = options;
  const matter: Matter | undefined = sea && {
    heightAt: sea.heightAt, raycast: (_x, _y, out) => out, tap() {}, setGlow() {}, update() {}, dispose() {},
  };
  const space = createSpace({
    scene, camera, renderer,
    rng: createRandom(options.seed ?? 1),
    gesture: { points: [], length: 1, energy: 0.5, spots: [] },
    world: matter ? { matter } : {},
    hour: options.hour ?? 21,
    reducedMotion: options.reducedMotion ?? false,
  } satisfies Ctx);
  let time = 0;
  const run = (seconds: number, visit?: () => void) => {
    for (let i = Math.round(seconds * 60); i > 0; i--) {
      time += 1 / 60;
      sea?.advance(1 / 60, 1);
      space.update({ ...frame, dt: 1 / 60, time });
      visit?.();
    }
  };
  return { scene, camera, space, run };
}

const frame: Frame = {
  dt: 0.05,
  time: 0,
  audio: { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) },
};
const at = (time: number, dt = 0.05): Frame => ({ ...frame, time, dt });

const finger = (type: 'pointerdown' | 'pointerup') => void window.dispatchEvent(Object.assign(new Event(type), { pointerId: 1 }));
const facing = new Vector3();
/** Para onde a câmera olha, em graus: 0 é de frente para a palavra, e a altura é negativa para baixo. */
const look = (camera: PerspectiveCamera) => {
  camera.getWorldDirection(facing);
  return { yaw: (Math.atan2(-facing.x, -facing.z) * 180) / Math.PI, pitch: (Math.asin(facing.y) * 180) / Math.PI };
};
const pose = (camera: PerspectiveCamera) => [...camera.position.toArray(), ...camera.quaternion.toArray()];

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
    it(`e também em ${w}x${h} com a câmera andando sozinha por 10 minutos`, () => {
      const { space, camera } = setup(w, h, { seed: 5 });
      const found = new Set<string>();
      const seen = { min: Infinity, max: -Infinity };
      for (let i = 0; i < 6000; i++) {
        space.update(at(i / 10, 0.05));
        seen.min = Math.min(seen.min, camera.position.x);
        seen.max = Math.max(seen.max, camera.position.x);
        space.layout.forEach((slot, k) => {
          for (const p of problems(screenBox(camera, w, h, slot), w, h)) found.add(`letra ${k}: ${p}`);
        });
      }
      expect([...found]).toEqual([]);
      expect(seen.max - seen.min).toBeGreaterThan(0.5);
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

describe('navegar', () => {
  it('a posição inicial é a do enquadramento, e parada só se mexe um pouco', () => {
    const still = setup(1440, 900, { reducedMotion: true });
    const framed = new PerspectiveCamera();
    const framing: Framing = { fov: 50, base: new Vector3(), target: new Vector3(), distance: 1, step: 1 };
    frameWord(framed, 1440, 900, 1, 1, still.space.layout.map((slot) => ({ ...slot })), framing);
    poseCamera(framed, framing, 0, 0, 0, 0, 0, 0);
    const before = pose(still.camera);
    before.forEach((v, i) => expect(v).toBeCloseTo(pose(framed)[i]!, 6));
    still.run(20);
    expect(pose(still.camera)).toEqual(before);

    const { camera, run } = setup(1440, 900);
    const last = camera.position.clone();
    let fastest = 0;
    run(120, () => {
      fastest = Math.max(fastest, camera.position.distanceTo(last) * 60);
      last.copy(camera.position);
    });
    expect(fastest).toBeGreaterThan(0.05);
    expect(fastest).toBeLessThan(0.6);
  });

  it('dá a volta toda, com o mundo sempre no meio da tela', () => {
    const { camera, space } = setup(1440, 900, { reducedMotion: true });
    const quarters = new Set<number>();
    let turned = 0;
    let last = look(camera).yaw;
    for (let i = 0; i < 60; i++) {
      space.orbit(0.05, 0);
      const { yaw } = look(camera);
      turned += ((yaw - last + 540) % 360) - 180;
      last = yaw;
      quarters.add(Math.floor((yaw + 180) / 90));
      point.set(0, 4, -10).project(camera);
      expect(Math.abs(point.x)).toBeLessThan(0.1);
      expect(Math.abs(point.y)).toBeLessThan(0.5);
      expect(point.z).toBeLessThan(1);
    }
    expect(Math.abs(turned)).toBeGreaterThan(400);
    expect(quarters.size).toBe(4);
  });

  it('vai de rente à água a quase a pino', () => {
    const { camera, space } = setup(1440, 900, { reducedMotion: true });
    space.orbit(0, -3);
    expect(camera.position.y).toBeLessThan(5);
    expect(camera.position.y).toBeGreaterThan(2);
    space.orbit(0, 3);
    expect(look(camera).pitch).toBeLessThan(-84);
    expect(look(camera).pitch).toBeGreaterThan(-88);
  });

  it('responde na hora ao dedo, e só tem embalo depois que ele solta', () => {
    const drag = (hold: number, reducedMotion = false) => {
      const { camera, space, run } = setup(1440, 900, { reducedMotion });
      space.params!.cameraDrift = 0;
      finger('pointerdown');
      for (let i = 0; i < 12; i++) {
        const before = look(camera).yaw;
        space.orbit(0.02, 0);
        expect(Math.abs(look(camera).yaw - before)).toBeGreaterThan(2);
        run(1 / 60);
      }
      const end = look(camera).yaw;
      run(hold);
      const held = look(camera).yaw;
      finger('pointerup');
      run(3);
      return { held: Math.abs(held - end), glide: Math.abs(look(camera).yaw - held) };
    };
    const flick = drag(0);
    expect(flick.glide).toBeGreaterThan(8);
    expect(flick.glide).toBeLessThan(90);
    const rest = drag(0.4);
    expect(rest.held).toBeLessThan(1e-6);
    expect(rest.glide).toBeLessThan(0.2);
    expect(drag(0, true).glide).toBeLessThan(1e-6);
  });

  for (const [w, h] of SCREENS) {
    it(`do mundo inteiro à vista até entre as letras, em ${w}x${h}`, () => {
      const { camera, space, run } = setup(w, h);
      space.params!.cameraDrift = 0;
      space.orbit(0, 0.25);
      const near = () => Math.min(...space.layout.map((slot) => Math.hypot(camera.position.x - slot.x, camera.position.z - slot.z)));
      let last = Infinity;
      space.zoom(-40);
      run(3);
      for (const x of [BOUNDS.minX, BOUNDS.maxX]) {
        for (const z of [BOUNDS.minZ, BOUNDS.maxZ]) {
          point.set(x, 0, z).project(camera);
          expect(Math.max(Math.abs(point.x), Math.abs(point.y))).toBeLessThan(1.05);
        }
      }
      space.zoom(80);
      let jump = 0;
      const before = camera.position.clone();
      run(3, () => {
        jump = Math.max(jump, camera.position.distanceTo(before));
        before.copy(camera.position);
        last = Math.min(last, near());
      });
      expect(last).toBeLessThan(h > w ? 19 : 11);
      expect(jump).toBeLessThan(25);
    });
  }

  it('de perto, girar também leva ao longo da palavra; de longe, não', () => {
    const slide = (zoom: number) => {
      const { camera, space } = setup(1440, 900, { reducedMotion: true });
      space.zoom(zoom);
      for (let i = 0; i < 20; i++) space.orbit(0.05, 0);
      for (let i = 0; i < 20; i++) space.orbit(-0.02, 0);
      camera.getWorldDirection(facing);
      // Onde o olhar cruza a altura das letras.
      const t = (4 - camera.position.y) / facing.y;
      return Math.hypot(camera.position.x + facing.x * t, camera.position.z + facing.z * t + 7);
    };
    expect(slide(20)).toBeGreaterThan(4);
    expect(slide(0)).toBeLessThan(60);
  });

  it('nunca entra na água, numa letra, nem vira de ponta-cabeça, nem sai do mundo', () => {
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      for (let seed = 1; seed <= 6; seed++) {
        const rng = createRandom(seed * 31);
        const sea = createSea(createRandom(seed), 1);
        sea.setScale(1.6);
        const { camera, space, run } = setup(w, h, { seed, sea });
        for (let k = 0; k < 60; k++) {
          const [dx, dy] = [rng.range(-0.06, 0.06), rng.range(-0.06, 0.05)];
          if (rng.chance(0.3)) space.zoom(rng.range(-8, 12));
          if (rng.chance(0.1)) space.recenter();
          run(0.3, () => {
            if (k % 3) space.orbit(dx, dy);
            const { x, y, z } = camera.position;
            expect(pose(camera).every(Number.isFinite)).toBe(true);
            expect(y - sea.heightAt(x, z)).toBeGreaterThan(1.5);
            expect(Math.hypot(x, y, z)).toBeLessThan(380);
            expect(facing.set(0, 1, 0).applyQuaternion(camera.quaternion).y).toBeGreaterThan(0.02);
            for (const slot of space.layout) {
              const inside = Math.abs(x - slot.x) < 3.1 * slot.scale && Math.abs(z - slot.z) < 1.2 * slot.scale;
              if (inside) expect(y).toBeGreaterThan(LETTER_HEIGHT * slot.scale);
            }
          });
        }
        space.dispose();
      }
    }
  });

  it('recenter volta com suavidade, pelo lado mais curto, exatamente ao começo', () => {
    const { camera, space, run } = setup(1440, 900);
    space.params!.cameraDrift = 0;
    run(1 / 60);
    const home = pose(camera);
    for (let i = 0; i < 65; i++) space.orbit(0.04, 0.01);
    space.zoom(4);
    run(2);
    const last = camera.position.clone();
    const start = look(camera).yaw;
    let turned = 0;
    let yaw = start;
    let fastest = 0;
    space.recenter();
    run(1 / 60);
    expect(camera.position.distanceTo(last)).toBeLessThan(0.5);
    run(3, () => {
      fastest = Math.max(fastest, camera.position.distanceTo(last));
      last.copy(camera.position);
      const now = look(camera).yaw;
      turned += Math.abs(((now - yaw + 540) % 360) - 180);
      yaw = now;
    });
    pose(camera).forEach((v, i) => expect(v).toBeCloseTo(home[i]!, 4));
    expect(turned).toBeLessThan(200);
    expect(fastest).toBeLessThan(8);

    const still = setup(1440, 900, { reducedMotion: true });
    const before = pose(still.camera);
    still.space.orbit(0.4, 0.2);
    expect(pose(still.camera)).not.toEqual(before);
    still.space.recenter();
    pose(still.camera).forEach((v, i) => expect(v).toBeCloseTo(before[i]!, 6));
  });

  it('o movimento próprio não puxa a pessoa de volta', () => {
    const { camera, space, run } = setup(1440, 900);
    space.orbit(0.4, 0.3);
    run(4);
    const there = look(camera);
    run(120, () => {
      expect(Math.abs(look(camera).yaw - there.yaw)).toBeLessThan(3);
      expect(Math.abs(look(camera).pitch - there.pitch)).toBeLessThan(2);
    });
  });

  it('girar o celular no meio da navegação mantém o ponto de vista', () => {
    const { camera, space } = setup(1440, 900, { reducedMotion: true });
    space.orbit(0.5, 0.2);
    space.zoom(3);
    const before = pose(camera);
    space.resize(390, 844);
    pose(camera).forEach((v, i) => expect(Math.abs(v - before[i]!)).toBeLessThan(i < 3 ? 3 : 0.03));
    expect(camera.aspect).toBeCloseTo(390 / 844);
    space.recenter();
    const fresh = setup(390, 844, { reducedMotion: true }).camera;
    pose(camera).forEach((v, i) => expect(v).toBeCloseTo(pose(fresh)[i]!, 6));
  });
});

describe('fundo e ciclo de vida', () => {
  it('a cor é a do shell a qualquer hora, e a neblina acompanha a câmera que se afasta', () => {
    for (const hour of [0, 6, 12, 18, 23.9]) {
      const { space, scene, run } = setup(1440, 900, { hour });
      expect(space.horizonColor.getHex()).toBe(0x023e7d);
      expect(scene.fog?.color.getHex()).toBe(0x023e7d);
      const { near } = scene.fog as { near: number } & NonNullable<typeof scene.fog>;
      space.zoom(-40);
      run(2);
      expect((scene.fog as unknown as { near: number }).near).toBeGreaterThan(near + 20);
      space.dispose();
    }
  });

  it('mesma semente, mesmo espaço', () => {
    const { space: a } = setup(390, 844, { seed: 9 });
    const { space: b } = setup(390, 844, { seed: 9 });
    const { space: c } = setup(390, 844, { seed: 10 });
    expect(a.moonDirection).toEqual(b.moonDirection);
    expect(a.layout).toEqual(b.layout);
    expect(a.moonDirection).not.toEqual(c.moonDirection);
  });

  it('o dispose devolve tudo e para de ouvir a janela', () => {
    const removed = vi.spyOn(window, 'removeEventListener');
    const added = vi.spyOn(window, 'addEventListener');
    const { space, scene, camera } = setup(1440, 900);
    space.dispose();
    expect(removed.mock.calls.length).toBe(added.mock.calls.length);
    expect(scene.fog).toBeNull();
    expect(scene.children).toHaveLength(0);
    expect(camera.fov).toBe(50);
  });
});
