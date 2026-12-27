import { type BufferAttribute, type Mesh, PerspectiveCamera, Scene, type Vector2, Vector3, type WebGLRenderer } from 'three';
import { describe, expect, it } from 'vitest';
import type { Ctx, Frame, Levels } from '../../core/contract';
import { createRandom } from '../../core/random';
import { createLaw, DROP_LIFE, DROPS, SPLASHES } from './reverse-fall';

const SEA = (x: number, z: number) => Math.sin(x * 0.1) + Math.cos(z * 0.1);

function setup(options: { seed?: number; reducedMotion?: boolean } = {}) {
  const scene = new Scene();
  const camera = new PerspectiveCamera(40, 1.6, 0.1, 1200);
  camera.position.set(0, 20, 96);
  camera.lookAt(0, 0, -6);
  camera.updateMatrixWorld();
  const renderer = { getSize: (out: Vector2) => out.set(1440, 900) } as unknown as WebGLRenderer;
  const law = createLaw({
    scene, camera, renderer,
    rng: createRandom(options.seed ?? 1),
    gesture: { points: [], length: 1, energy: 0.5, spots: [] },
    world: { matter: { heightAt: SEA, raycast: (_x, _y, out) => out, tap() {}, setGlow() {}, update() {}, dispose() {} } },
    hour: 21,
    reducedMotion: options.reducedMotion ?? false,
  } satisfies Ctx);
  const mesh = scene.getObjectByName('reverse-fall')!.children[0] as Mesh;
  const from = (mesh.geometry.getAttribute('aFrom') as BufferAttribute).array as Float32Array;
  const uniforms = (mesh.material as unknown as { uniforms: Record<string, { value: number }> }).uniforms;
  const audio: Levels = { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) };
  const frame: Frame = { dt: 1 / 60, time: 0, audio };
  const step = (seconds: number, visit?: () => void) => {
    for (let i = Math.round(seconds * 60); i > 0; i--) {
      frame.time += frame.dt;
      law.update(frame);
      visit?.();
    }
  };
  const clock = () => uniforms.uTime!.value;
  /** Hora de nascimento de cada gota no ar, por vaga. */
  const flying = () => {
    const list = new Map<number, number>();
    for (let i = 0; i < DROPS; i++) if (clock() - from[i * 4 + 3]! < DROP_LIFE - 0.02) list.set(i, from[i * 4 + 3]!);
    return list;
  };
  return { law, scene, from, uniforms, audio, step, clock, flying, mesh };
}

describe('chuva', () => {
  it('nasce na superfície do mar, enche em poucos segundos e se mantém', () => {
    const { law, from, step, flying } = setup();
    expect(law.gravity).toBe(1);
    step(4);
    const full = flying().size;
    expect(full).toBeGreaterThan(500);
    for (const i of flying().keys()) expect(from[i * 4 + 1]).toBeCloseTo(SEA(from[i * 4]!, from[i * 4 + 2]!), 3);
    step(20);
    expect(Math.abs(flying().size - full)).toBeLessThan(full * 0.05);
  });

  it('a batida solta mais gotas, sem apagar nem mover as que já estão no ar', () => {
    const { audio, from, step, flying } = setup();
    step(4);
    const calm = flying().size;
    let before = flying();
    let place = from.slice();
    let most = 0;
    const lost: number[] = [];
    let time = 0;
    step(8, () => {
      time += 1 / 60;
      audio.beat = Math.exp(-((time * 2) % 1) * 7);
      audio.high = (time * 3) % 1;
      const now = flying();
      let fresh = 0;
      for (const [i, birth] of now) if (before.get(i) !== birth) fresh++;
      most = Math.max(most, fresh);
      for (const [i, birth] of before) {
        if (!now.has(i)) continue;
        if (now.get(i) !== birth || from[i * 4] !== place[i * 4] || from[i * 4 + 1] !== place[i * 4 + 1]) lost.push(i);
      }
      before = now;
      place = from.slice();
    });
    expect(lost).toEqual([]);
    expect(flying().size).toBeGreaterThan(calm * 1.2);
    // Nenhum quadro despeja um monte de uma vez.
    expect(most).toBeLessThan(12);
  });

  it('no máximo da música ainda sobra vaga: nenhuma gota é apagada antes da hora', () => {
    const { law, audio, step, flying } = setup();
    audio.beat = audio.high = 1;
    step(8);
    const expected = law.params!.drops as number;
    expect(flying().size).toBeGreaterThan(expected * 2);
    expect(flying().size).toBeLessThan(DROPS);
  });

  it('o agudo clareia sem degrau e volta ao normal', () => {
    const { audio, uniforms, step } = setup();
    step(1);
    const base = uniforms.uLight!.value;
    let last = base;
    let jump = 0;
    const watch = () => {
      jump = Math.max(jump, Math.abs(uniforms.uLight!.value - last));
      last = uniforms.uLight!.value;
    };
    audio.high = 1;
    step(1.5, watch);
    expect(last).toBeGreaterThan(base * 1.5);
    audio.high = 0;
    step(2, watch);
    expect(last).toBeCloseTo(base, 2);
    expect(jump).toBeLessThan(base * 0.1);
  });

  it('com movimento reduzido, chove menos, mais devagar e sem seguir a batida', () => {
    const { audio, step, flying, clock } = setup({ reducedMotion: true });
    audio.beat = 1;
    step(16);
    expect(clock()).toBeCloseTo(8, 1);
    expect(flying().size).toBeGreaterThan(200);
    expect(flying().size).toBeLessThan(620);
  });

  it('mesma semente, mesma chuva', () => {
    const rain = (seed: number) => {
      const s = setup({ seed });
      s.step(2);
      return s.from.slice(0, 400);
    };
    expect(rain(3)).toEqual(rain(3));
    expect(rain(3)).not.toEqual(rain(4));
  });
});

describe('respingo', () => {
  it('cabe em buffers fixos, por mais toques que venham, e não mexe na chuva', () => {
    const { law, from, mesh, step, flying } = setup();
    step(3);
    const before = flying();
    const sizes = Object.values(mesh.geometry.attributes).map((a) => (a as BufferAttribute).array);
    for (let i = 0; i < SPLASHES * 5; i++) law.burst(new Vector3(i, 0, 0), 1);
    expect(Object.values(mesh.geometry.attributes).map((a) => (a as BufferAttribute).array)).toEqual(sizes);
    expect(flying()).toEqual(before);
    // Os últimos toques são os que ficam.
    const xs = Array.from({ length: SPLASHES }, (_, i) => Math.round(from[(DROPS + i * ((from.length / 4 - DROPS) / SPLASHES)) * 4]!));
    expect(Math.min(...xs)).toBeGreaterThan(SPLASHES * 4 - 2);
  });
});

it('o dispose tira tudo da cena', () => {
  const { law, scene } = setup();
  law.dispose();
  expect(scene.children).toHaveLength(0);
});
