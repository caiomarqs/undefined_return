import { PerspectiveCamera, Scene, Vector3, type WebGLRenderer } from 'three';
import { expect, it } from 'vitest';
import type { Ctx, Frame } from '../../core/contract';
import { createRandom } from '../../core/random';
import { createLaw } from './reverse-fall';

it('a lei manda subir e não desenha nada, nem quando tocam', () => {
  const scene = new Scene();
  const law = createLaw({
    scene,
    camera: new PerspectiveCamera(40, 1.6, 0.1, 1200),
    renderer: {} as WebGLRenderer,
    rng: createRandom(1),
    gesture: { points: [], length: 1, energy: 0.5, spots: [] },
    world: {},
    hour: 21,
    reducedMotion: false,
  } satisfies Ctx);
  const frame: Frame = {
    dt: 1 / 60,
    time: 0,
    audio: { playing: true, bass: 1, mid: 1, high: 1, level: 1, beat: 1, bands: new Float32Array(16).fill(1) },
  };
  law.burst(new Vector3(0, 0, 0), 1);
  for (let i = 0; i < 60; i++) law.update(frame);
  expect(law.gravity).toBe(1);
  expect(scene.children).toHaveLength(0);
  law.dispose();
});
