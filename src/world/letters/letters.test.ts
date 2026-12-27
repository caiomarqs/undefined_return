// As letras num mundo de mentira: o que elas fazem com a câmera solta e com o corte adiantado.
import { readFileSync } from 'node:fs';
import { type DataTexture, Mesh, PerspectiveCamera, Scene, type ShaderMaterial, type Vector2, Vector3, type WebGLRenderer } from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { describe, expect, it } from 'vitest';
import type { Ctx, Frame, Space, World } from '../../core/contract';
import { createRandom } from '../../core/random';
import { createLetters, prepareLetters } from './ruin';

const font = new FontLoader().parse(JSON.parse(readFileSync('public/fonts/InterExtraBold.json', 'utf8')));

function setup(seed: number) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1.6, 0.1, 1200);
  camera.position.set(0, 14, 40);
  camera.lookAt(0, 4, -10);
  const layout: Space['layout'] = Array.from({ length: 16 }, (_, i) => ({ x: (i - 7.5) * 3.6, z: -10, scale: 0.55 }));
  const renderer = {
    getSize: (out: Vector2) => out.set(1440, 900),
    getPixelRatio: () => 1,
    domElement: { getBoundingClientRect: () => ({ left: 0, top: 0, width: 1440, height: 900 }) },
  } as unknown as WebGLRenderer;
  const places: { x: number; y: number; z: number }[] = [];
  const world: Partial<World> = {
    space: { layout, horizonColor: { r: 0, g: 0, b: 0 } } as unknown as World['space'],
    matter: {
      heightAt: () => 0,
      raycast: (_x: number, _y: number, out: Vector3) => out,
      tap() {},
      setGlow: (i: number, x: number, y: number, z: number) => void (places[i] = { x, y, z }),
      update() {},
      dispose() {},
    },
  };
  const spots = Array.from({ length: 16 }, (_, i) => ({ x: 0.1 + i * 0.053, y: 0.5 + 0.2 * Math.sin(i / 2) }));
  const ctx: Ctx = {
    scene, camera, renderer, world, rng: createRandom(seed), hour: 21, reducedMotion: false,
    gesture: { points: [], length: 0.6, energy: 0.4, spots },
  };
  const letters = createLetters(ctx, font);
  const frame: Frame = {
    dt: 1 / 30, time: 0,
    audio: { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) },
  };
  const step = (seconds: number) => {
    for (let i = Math.round(seconds / frame.dt); i > 0; i--) {
      frame.time += frame.dt;
      letters.update(frame);
    }
  };
  const look = (x: number, y: number, z: number) => {
    camera.position.set(x, y, z);
    camera.lookAt(0, 0, -10);
    camera.updateMatrixWorld();
  };
  const shards = (): number[] => {
    let data: number[] = [];
    scene.traverse((node) => {
      const uniforms = node instanceof Mesh ? (node.material as ShaderMaterial).uniforms : undefined;
      if (uniforms?.uShards) data = [...((uniforms.uShards.value as DataTexture).image.data as Float32Array)];
    });
    return data;
  };
  const tapAll = () => {
    for (let x = -80; x <= 80; x += 16) for (let z = -88; z <= 28; z += 16) letters.tap(new Vector3(x, 0, z));
  };
  return { camera, letters, places, step, look, shards, tapAll };
}

describe('com a câmera solta', () => {
  it('as ruínas e a palavra ficam onde estão', () => {
    const s = setup(3);
    s.step(1);
    const ruin = s.places.map((p) => ({ ...p }));
    for (const eye of [[60, 20, -10], [0, 90, -9], [-20, 14, -70], [6, 5, 4]] as const) {
      s.look(eye[0], eye[1], eye[2]);
      s.step(3);
      s.places.forEach((p, i) => expect(Math.hypot(p.x - ruin[i]!.x, p.z - ruin[i]!.z)).toBeLessThan(0.5));
    }
    s.tapAll();
    s.step(9);
    const word = s.places.map((p) => ({ ...p }));
    word.forEach((p, i) => expect(Math.abs(p.x - (i - 7.5) * 3.6)).toBeLessThan(0.2));
    s.look(-50, 25, -40);
    s.step(1);
    s.places.forEach((p, i) => expect(Math.hypot(p.x - word[i]!.x, p.z - word[i]!.z)).toBeLessThan(0.2));
  });

  // Da ponta da palavra: no meio, vista por trás, uma vizinha pode estar mesmo na frente.
  const edge = 0;
  for (const [name, eye] of Object.entries({ 'de lado': [70, 24, -10], 'por trás': [0, 24, -90], 'de cima': [0, 90, -9] } as const)) {
    it(`a letra segue o dedo, vista ${name}`, () => {
      const s = setup(3);
      s.step(1);
      s.look(eye[0], eye[1], eye[2]);
      s.step(0.1);
      const { x, y, z } = s.places[edge]!;
      const from = new Vector3(x, y, z).project(s.camera);
      expect(s.letters.pick(((from.x + 1) / 2) * 1440, ((1 - from.y) / 2) * 900)).toBe(edge);
      const ground = (nx: number, ny: number) => {
        const ray = new Vector3(nx, ny, 0.5).unproject(s.camera).sub(s.camera.position).normalize();
        return ray.multiplyScalar(-s.camera.position.y / ray.y).add(s.camera.position);
      };
      s.letters.dragStart(edge);
      s.letters.dragTo(edge, ground(from.x, from.y));
      s.letters.dragTo(edge, ground(0.1, -0.3));
      s.step(2);
      const held = s.places[edge]!;
      const at = new Vector3(held.x, held.y, held.z).project(s.camera);
      expect(Math.hypot((at.x - 0.1) * 720, (at.y + 0.3) * 450)).toBeLessThan(60);
      s.letters.dragEnd(edge);
      s.step(4);
      const rest = { ...s.places[edge]! };
      s.look(0, 30, 60);
      s.step(3);
      expect(Math.hypot(s.places[edge]!.x - rest.x, s.places[edge]!.z - rest.z)).toBeLessThan(0.5);
    });
  }
});

describe('prepareLetters', () => {
  const plain = setup(5).shards();

  it('adianta o corte em pedaços e o mundo sai igual', () => {
    const work = prepareLetters(font, createRandom(5));
    let steps = 1;
    while (work()) steps++;
    expect(steps).toBeGreaterThan(10);
    expect(setup(5).shards()).toEqual(plain);
    // Já usado: o próximo mundo com a mesma semente corta de novo.
    expect(work()).toBe(false);
    expect(setup(5).shards()).toEqual(plain);
  });

  it('interrompido no meio, ou de outra semente, não muda nada', () => {
    const half = prepareLetters(font, createRandom(5));
    half();
    half();
    expect(setup(5).shards()).toEqual(plain);
    const other = prepareLetters(font, createRandom(6));
    other();
    expect(setup(5).shards()).toEqual(plain);
  });
});
