import { readFileSync } from 'node:fs';
import { BufferGeometry, InstancedBufferGeometry, type Mesh, PerspectiveCamera, Scene, type Vector2, Vector3, type WebGLRenderer } from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Ctx, Frame, Gesture, Letters, Matter, World } from '../../core/contract';
import { createRandom } from '../../core/random';
import { createLetters } from '../letters/ruin';
import { createSea } from '../matter/water';
import { createSpace } from '../space/infinite';
import { createObjects, SHAPE_NAMES } from './drift';

// O corte é o de verdade, feito uma vez por semente em vez de uma vez por tela. A malha para a placa de vídeo
// só serve para desenhar e tem os testes dela em `ruin.test.ts`.
vi.mock('../letters/shatter', async (original) => {
  const real = await original<typeof import('../letters/shatter')>();
  const known = new Map<number, ReturnType<typeof real.shatter>>();
  return {
    ...real,
    shatter: (...[glyph, rng]: Parameters<typeof real.shatter>) => {
      const key = rng.fork('key').next();
      const cut = known.get(key) ?? real.shatter(glyph, rng);
      known.set(key, cut);
      return cut;
    },
    buildGeometry: () => ({ body: new BufferGeometry(), edges: new InstancedBufferGeometry() }),
  };
});

const font = new FontLoader().parse(JSON.parse(readFileSync('public/fonts/InterExtraBold.json', 'utf8')));
const point = new Vector3();

/** Traços de vários tipos: reta, onda, círculo, rabisco que ocupa a tela, risco curto. */
function gestureOf(seed: number): Gesture {
  const rng = createRandom(seed * 7919);
  const kind = seed % 5;
  const [cx, cy, w, h] = [rng.range(0.3, 0.7), rng.range(0.3, 0.7), rng.range(0.15, 0.45), rng.range(0.1, 0.4)];
  const spots = Array.from({ length: 16 }, (_, i) => {
    const t = i / 15;
    if (kind === 0) return { x: cx + w * (t * 2 - 1), y: cy + h * (t - 0.5) };
    if (kind === 1) return { x: cx + w * (t * 2 - 1), y: cy + h * Math.sin(t * Math.PI * 2) };
    if (kind === 2) return { x: cx + w * Math.cos(t * Math.PI * 2), y: cy + h * Math.sin(t * Math.PI * 2) };
    if (kind === 3) return { x: rng.range(0.05, 0.95), y: rng.range(0.05, 0.95) };
    return { x: cx + 0.02 * t, y: cy + 0.03 * t };
  });
  return { points: [], length: 0.6, energy: rng.next(), spots };
}

function setup(w: number, h: number, seed: number, reducedMotion = false) {
  const size = { w, h };
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, w / h, 0.1, 1200);
  const renderer = {
    getSize: (out: Vector2) => out.set(size.w, size.h),
    getPixelRatio: () => 1,
    domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: size.w, height: size.h }) },
  } as unknown as WebGLRenderer;
  const gesture = gestureOf(seed);
  const world: Partial<World> = {};
  const ctx: Ctx = { scene, camera, renderer, rng: createRandom(seed), gesture, world, hour: 21, reducedMotion };
  const space = (world.space = createSpace(ctx));
  // As ondas de verdade, sem a parte de WebGL do mar.
  const sea = createSea(ctx.rng.fork('water').fork('waves'), gesture.energy);
  const taps: number[] = [];
  const matter: Matter = (world.matter = {
    heightAt: sea.heightAt,
    raycast: (_x, _y, out) => out,
    tap: (_at, strength) => void taps.push(strength),
    setGlow() {},
    update: ({ dt }) => sea.advance(dt, 1),
    dispose() {},
  });
  const letters: Letters = (world.letters = createLetters(ctx, font));
  const objects = createObjects(ctx);
  const meshes = scene.getObjectByName('drift')!.children as Mesh[];
  const frame: Frame = {
    dt: 1 / 60,
    time: 0,
    audio: { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) },
  };
  const step = (seconds: number, visit?: () => void) => {
    for (let i = Math.round(seconds / frame.dt); i > 0; i--) {
      frame.time += frame.dt;
      for (const piece of [space, matter, letters, objects]) piece.update(frame);
      visit?.();
    }
  };
  const resize = (width: number, height: number) => {
    [size.w, size.h] = [width, height];
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    space.resize(width, height);
  };
  return { scene, camera, space, letters, objects, meshes, taps, frame, step, resize, size };
}
type Setup = ReturnType<typeof setup>;

const toScreen = ({ camera, size: { w, h } }: Setup, at: Vector3) => {
  at.project(camera);
  return { x: ((at.x + 1) / 2) * w, y: ((1 - at.y) / 2) * h };
};

/** Pontos da silhueta, medidos na malha de verdade. */
function outline(s: Setup, mesh: Mesh): { x: number; y: number }[] {
  mesh.updateMatrixWorld(true);
  const position = mesh.geometry.getAttribute('position');
  const stride = Math.max(1, Math.floor(position.count / 160));
  const list = [];
  for (let i = 0; i < position.count; i += stride) {
    list.push(toScreen(s, point.fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld)));
  }
  return list;
}

/** Fora da tela, sobre os textos do shell ou sobre a palavra montada. */
function problems(s: Setup, dots: { x: number; y: number }[]): string[] {
  const { w, h } = s.size;
  const found = new Set<string>();
  const words = s.space.layout.map((slot) => {
    const k = slot.scale;
    // Erguida, a letra tem a base 2,8 acima do mar, e o `_` desce 1,4 abaixo dela. Largura da mais larga.
    const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
    for (const x of [-3.02, 3.02]) for (const y of [1.4, 10]) for (const z of [-0.6, 0.6]) {
      const at = toScreen(s, point.set(slot.x + x * k, y * k, slot.z + z * k));
      box.x0 = Math.min(box.x0, at.x);
      box.x1 = Math.max(box.x1, at.x);
      box.y0 = Math.min(box.y0, at.y);
      box.y1 = Math.max(box.y1, at.y);
    }
    return box;
  });
  for (const { x, y } of dots) {
    if (x < 0 || x > w || y < 0 || y > h) found.add('fora da tela');
    if ((x < 40 || x > w - 40) && (y < 224 || y > h - 224)) found.add('texto do canto');
    if (Math.abs(x - w / 2) < 140 && y > h - 136) found.add('player');
    if (words.some((b) => x > b.x0 && x < b.x1 && y > b.y0 && y < b.y1)) found.add('palavra');
  }
  return [...found];
}

/** Círculo de cada caco na tela, lido da textura que a placa de vídeo usa. */
function shards(s: Setup): { x: number; y: number; r: number }[] {
  const list: { x: number; y: number; r: number }[] = [];
  s.scene.traverse((node) => {
    const material = (node as { material?: { uniforms?: Record<string, { value: { image: { data: Float32Array } } }> } }).material;
    const data = material?.uniforms?.uShards?.value.image.data;
    if (!data || list.length) return;
    const focal = s.size.h / 2 / Math.tan((s.camera.fov * Math.PI) / 360);
    for (let k = 12; k < data.length; k += 16) {
      const depth = point.set(data[k]!, data[k + 1]!, data[k + 2]!).distanceTo(s.camera.position);
      list.push({ ...toScreen(s, point), r: (data[k + 3]! * 0.75 * focal) / depth });
    }
  });
  return list;
}

const movePointer = (clientX: number, clientY: number) =>
  window.dispatchEvent(Object.assign(new Event('pointermove'), { clientX, clientY, pointerType: 'mouse', buttons: 0 }));

beforeEach(() => void vi.stubGlobal('window', new EventTarget()));
afterEach(() => void vi.unstubAllGlobals());

describe('onde nascem', () => {
  for (const [w, h] of [[1440, 900], [390, 844]] as const) {
    it(`em 200 sementes, longe das ruínas, da palavra, dos textos e das bordas em ${w}x${h}`, { timeout: 120_000 }, () => {
      const found: string[] = [];
      let onSea = 0;
      let smallest = Infinity;
      for (let seed = 1; seed <= 200; seed++) {
        const s = setup(w, h, seed);
        s.step(1 / 60);
        const cracks = shards(s);
        expect(cracks.length).toBeGreaterThan(48);
        const outlines = s.meshes.map((mesh) => outline(s, mesh));
        outlines.forEach((dots, i) => {
          for (const p of problems(s, dots)) found.push(`${seed}: ${s.meshes[i]!.name}, ${p}`);
          if (dots.some((d) => cracks.some((c) => Math.hypot(d.x - c.x, d.y - c.y) < c.r + 4))) found.push(`${seed}: ${s.meshes[i]!.name}, ruína`);
          const middle = { x: dots.reduce((sum, d) => sum + d.x, 0) / dots.length, y: dots.reduce((sum, d) => sum + d.y, 0) / dots.length };
          smallest = Math.min(smallest, Math.max(...dots.map((d) => Math.hypot(d.x - middle.x, d.y - middle.y))));
          for (const other of outlines.slice(i + 1)) {
            if (dots.some((d) => other.some((o) => Math.hypot(d.x - o.x, d.y - o.y) < 8))) found.push(`${seed}: um sobre o outro`);
          }
        });
        onSea += s.meshes.filter((mesh) => mesh.position.y < 12).length;
        s.objects.dispose();
        s.letters.dispose();
        s.space.dispose();
      }
      expect(found).toEqual([]);
      // Dois de cada três no mar, salvo quando o traço não deixa lugar. E nenhum pequeno demais para ver.
      expect(onSea).toBeGreaterThan(300);
      expect(smallest).toBeGreaterThan(10);
    });
  }

  it('seguem livres da palavra e dos textos com ondas, câmera e ponteiro nos cantos', { timeout: 120_000 }, () => {
    const found = new Set<string>();
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      for (let seed = 1; seed <= 6; seed++) {
        const s = setup(w, h, seed);
        s.frame.dt = 1 / 30;
        for (let corner = 0; corner < 4; corner++) {
          movePointer(corner & 1 ? w : 0, corner & 2 ? h : 0);
          let n = 0;
          s.step(6, () => {
            if (n++ % 10) return;
            for (const mesh of s.meshes) for (const p of problems(s, outline(s, mesh))) found.add(`${w}, ${seed}: ${mesh.name}, ${p}`);
          });
        }
        s.space.dispose();
      }
    }
    expect([...found]).toEqual([]);
  });

  it('três formas diferentes, e a mesma semente dá sempre os mesmos', { timeout: 60_000 }, () => {
    const seen = new Set<string>();
    const look = (seed: number) => {
      const s = setup(1440, 900, seed);
      return s.meshes.map((mesh) => ({ name: mesh.name, at: (s.step(1 / 60), mesh.position.toArray()) }));
    };
    for (let seed = 1; seed <= 40; seed++) {
      const names = look(seed).map((o) => o.name);
      expect(new Set(names).size).toBe(3);
      names.forEach((name) => seen.add(name));
    }
    expect([...seen].sort()).toEqual([...SHAPE_NAMES].sort());
    expect(look(9)).toEqual(look(9));
    expect(look(9)).not.toEqual(look(10));
  });
});

const onSea = (s: Setup) => s.meshes.findIndex((mesh) => mesh.position.y < 10);
const middle = (s: Setup, i: number) => toScreen(s, point.copy(s.meshes[i]!.position));

describe('na mão', () => {
  it('o dedo acerta com 26 px de folga, e não mais que isso', () => {
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      const s = setup(w, h, 2);
      s.step(1);
      s.meshes.forEach((mesh, i) => {
        const at = middle(s, i);
        const edge = Math.max(...outline(s, mesh).map((d) => Math.hypot(d.x - at.x, d.y - at.y)));
        expect(s.objects.pick(at.x, at.y)).toBe(i);
        for (let k = 0; k < 8; k++) {
          const [cos, sin] = [Math.cos((k * Math.PI) / 4), Math.sin((k * Math.PI) / 4)];
          const inner = Math.min(edge, s.objects.pick(at.x + edge * cos, at.y + edge * sin) === i ? edge : 0);
          expect(inner).toBe(edge);
          expect(s.objects.pick(at.x + (edge + 40) * cos, at.y + (edge + 40) * sin)).toBe(-1);
        }
      });
    }
  });

  it('segue o dedo com atraso; solto no céu, sobe e fica à vista; solto no mar, boia', () => {
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      const s = setup(w, h, 2);
      s.step(1);
      const i = onSea(s);
      const mesh = s.meshes[i]!;
      const finger = new Vector3();
      const reach = (px: number, py: number) => {
        // O mesmo ponto que o `raycast` do mar devolveria para o céu.
        finger.set((px / w) * 2 - 1, 1 - (py / h) * 2, 0.5).unproject(s.camera).sub(s.camera.position).normalize();
        return finger.multiplyScalar(110).add(s.camera.position);
      };
      const away = (px: number, py: number) => Math.hypot(middle(s, i).x - px, middle(s, i).y - py);
      const from = middle(s, i);
      const [skyX, skyY] = [w * 0.6, h * 0.24];
      s.objects.dragStart(i);
      s.objects.dragTo(i, reach(from.x, from.y));
      s.objects.dragTo(i, reach(skyX, skyY));
      s.step(0.05);
      expect(away(skyX, skyY)).toBeGreaterThan(60);
      s.step(1.5);
      expect(away(skyX, skyY)).toBeLessThan(40);
      s.objects.dragEnd(i);

      const heights = [mesh.position.y];
      for (let k = 0; k < 8; k++) {
        s.step(0.2);
        heights.push(mesh.position.y);
      }
      // Nunca desce, e começa devagar.
      heights.slice(1).forEach((y, k) => expect(y).toBeGreaterThan(heights[k]! - 0.4));
      expect(heights[2]! - heights[1]!).toBeGreaterThan(heights[1]! - heights[0]!);
      s.step(20);
      expect(mesh.position.y).toBeGreaterThan(heights[0]! + 1);
      expect(problems(s, outline(s, mesh)).filter((p) => p !== 'palavra')).toEqual([]);
      // De ponta-cabeça: agora é o céu que o segura.
      expect(point.set(0, 1, 0).applyQuaternion(mesh.quaternion).y).toBeLessThan(-0.6);

      const at = middle(s, i);
      s.objects.dragStart(i);
      s.objects.dragTo(i, reach(at.x, at.y));
      s.objects.dragTo(i, reach(w * 0.5, h * 0.7));
      s.step(2);
      s.objects.dragEnd(i);
      s.step(6);
      expect(mesh.position.y).toBeLessThan(8);
      expect(point.set(0, 1, 0).applyQuaternion(mesh.quaternion).y).toBeGreaterThan(0.6);
    }
  });

  it('gira quando tocado e se acalma depois', () => {
    const s = setup(1440, 900, 2);
    s.step(1);
    const i = onSea(s);
    const turned = (seconds: number) => {
      const before = s.meshes[i]!.quaternion.clone();
      s.step(seconds);
      return before.angleTo(s.meshes[i]!.quaternion);
    };
    const calm = turned(0.2);
    s.objects.tap(i);
    expect(turned(0.2)).toBeGreaterThan(calm + 0.4);
    s.step(8);
    expect(turned(0.2)).toBeLessThan(0.1);
  });

  it('avisa a água quando volta do ar', () => {
    const s = setup(1440, 900, 2);
    s.step(1);
    const i = onSea(s);
    s.objects.dragStart(i);
    const high = s.camera.position.clone().add(new Vector3(0, 0, -100));
    s.objects.dragTo(i, s.meshes[i]!.position.clone());
    s.objects.dragTo(i, high);
    s.step(1.5);
    s.taps.length = 0;
    s.objects.dragTo(i, new Vector3(0, 0, 20));
    s.step(2);
    expect(s.taps).toEqual([0.7]);
  });
});

describe('com a câmera solta', () => {
  /** A pessoa passa a mandar na câmera: o espaço para de posicioná-la. */
  const walk = (s: Setup, x: number, y: number, z: number, to = new Vector3(0, 0, -10)) => {
    s.space.update = () => {};
    s.camera.position.set(x, y, z);
    s.camera.lookAt(to);
    s.camera.updateMatrixWorld();
  };
  const places = (s: Setup) => s.meshes.map((mesh) => [mesh.position.x, mesh.position.z]);

  it('ninguém sai do lugar quando ela gira, sobe ou chega perto', () => {
    const s = setup(1440, 900, 2);
    s.step(2);
    const before = places(s);
    const heights = s.meshes.map((mesh) => mesh.position.y);
    // Meia volta, de cima, bem perto e de volta, com a câmera de verdade.
    for (const [dx, dy, zoom] of [[0.8, 0, 0], [0, 1, 0], [0.6, -0.6, 9], [-0.5, 0.2, -14]] as const) {
      s.space.orbit(dx, dy);
      s.space.zoom(zoom);
      s.step(5);
      s.meshes.forEach((mesh, i) => expect(Math.abs(mesh.position.y - heights[i]!)).toBeLessThan(6));
    }
    places(s).forEach(([x, z], i) => expect(Math.hypot(x! - before[i]![0]!, z! - before[i]![1]!)).toBeLessThan(0.5));
  });

  it('girar o celular com a câmera solta também não os tira do lugar, e eles se arrumam quando ela volta', () => {
    const s = setup(1440, 900, 2);
    s.step(2);
    s.space.orbit(0.4, 0.2);
    s.step(3);
    const before = places(s);
    s.resize(390, 844);
    s.step(10);
    places(s).forEach(([x, z], i) => expect(Math.hypot(x! - before[i]![0]!, z! - before[i]![1]!)).toBeLessThan(0.5));
    s.space.recenter();
    s.step(14);
    for (const mesh of s.meshes) expect(problems(s, outline(s, mesh))).toEqual([]);
  });

  for (const [name, eye] of Object.entries({ 'de lado': [60, 22, -10], 'por trás': [-10, 20, -75], 'de cima': [0, 80, -9] } as const)) {
    it(`segue o dedo e fica onde foi solto, visto ${name}`, () => {
      const s = setup(1440, 900, 2);
      s.step(1);
      const i = onSea(s);
      const mesh = s.meshes[i]!;
      walk(s, eye[0], eye[1], eye[2]);
      s.step(0.1);
      const from = middle(s, i);
      expect(s.objects.pick(from.x, from.y)).toBe(i);
      const ground = (px: number, py: number) => {
        const ray = new Vector3((px / 1440) * 2 - 1, 1 - (py / 900) * 2, 0.5).unproject(s.camera).sub(s.camera.position).normalize();
        return ray.multiplyScalar(-s.camera.position.y / ray.y).add(s.camera.position);
      };
      s.objects.dragStart(i);
      s.objects.dragTo(i, ground(from.x, from.y));
      s.objects.dragTo(i, ground(820, 620));
      s.step(2);
      const at = middle(s, i);
      expect(Math.hypot(at.x - 820, at.y - 620)).toBeLessThan(60);
      s.objects.dragEnd(i);
      s.step(3);
      const [x, z] = [mesh.position.x, mesh.position.z];
      expect(mesh.position.y).toBeLessThan(8);
      walk(s, 40, 30, 60);
      s.step(6);
      expect(Math.hypot(mesh.position.x - x, mesh.position.z - z)).toBeLessThan(1);
    });
  }
});

it('ao girar o celular, voltam a lugares livres', () => {
  const s = setup(1440, 900, 3);
  s.step(1);
  s.resize(390, 844);
  s.step(12);
  const cracks = shards(s);
  for (const mesh of s.meshes) {
    const dots = outline(s, mesh);
    expect(problems(s, dots)).toEqual([]);
    expect(dots.some((d) => cracks.some((c) => Math.hypot(d.x - c.x, d.y - c.y) < c.r))).toBe(false);
  }
});

it('o dispose tira tudo da cena', () => {
  const s = setup(390, 844, 1);
  s.objects.dispose();
  expect(s.scene.getObjectByName('drift')).toBeUndefined();
});
