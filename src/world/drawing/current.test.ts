import { PerspectiveCamera, Scene, Vector2, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { Ctx, Drawing, Frame, GesturePoint } from '../../core/contract';
import { createRandom } from '../../core/random';
import { arrange } from '../letters/ruin';
import { type Framing, frameWord, poseCamera } from '../space/infinite';
import { createDrawing, createPath, MAX_STROKES, SHAPE_SIZE, traceGesture } from './current';

const EYE = new Vector3(0, 20, 60);
const node = (x: number, z: number, lift = 0) => ({ x, lift, z, sky: 0, tone: 0.5 });
const path = () => createPath(new Float32Array(SHAPE_SIZE));
const at = (p: ReturnType<typeof path>, i: number) => new Vector3(p.shape[i * 4], p.shape[i * 4 + 1], p.shape[i * 4 + 2]);
const finite = (p: ReturnType<typeof path>) => p.shape.every(Number.isFinite);

function camera(w: number, h: number) {
  const eye = new PerspectiveCamera(50, w / h, 0.1, 1200);
  const layout = Array.from({ length: 16 }, () => ({ x: 0, z: 0, scale: 1 }));
  const framing: Framing = { fov: 50, base: new Vector3(), target: new Vector3(), distance: 1, step: 1 };
  frameWord(eye, w, h, 1, 1, layout, framing);
  poseCamera(eye, framing, 0, 0, 0, 0, 0, 0);
  return { eye, layout };
}

const S: GesturePoint[] = Array.from({ length: 60 }, (_, i) => {
  const k = i / 59;
  return { x: 0.15 + 0.7 * k, y: 0.55 + 0.18 * Math.sin(k * Math.PI * 2), t: k };
});

describe('createPath', () => {
  it('põe as linhas a distâncias iguais e termina no último ponto', () => {
    const p = path();
    p.begin(node(-40, 0));
    for (let i = 1; i <= 7; i++) p.add(node(-40 + i * 10, Math.sin(i) * 8));
    p.finish();
    p.settle(EYE, 6);
    for (let i = 1; i < p.count - 1; i++) expect(at(p, i).distanceTo(at(p, i - 1))).toBeLessThanOrEqual(p.spacing + 1e-4);
    expect(at(p, p.count - 1).distanceTo(new Vector3(30, 0, Math.sin(7) * 8))).toBeLessThan(1e-3);
    expect(p.length).toBeGreaterThan(70);
  });

  it('enquanto se desenha, a ponta fica no dedo e o que já foi traçado não se mexe', () => {
    const p = path();
    p.begin(node(-60, 0));
    let before: Vector3[] = [];
    for (let i = 1; i <= 60; i++) {
      const to = node(-60 + i * 2, Math.sin(i / 5) * 12);
      p.add(to);
      p.settle(EYE, 6);
      if (i < 5) continue; // Curto demais: ainda é o fio provisório.
      expect(at(p, p.count - 1).distanceTo(new Vector3(to.x, 0, to.z))).toBeLessThan(1e-3);
      before.forEach((old, k) => expect(at(p, k).distanceTo(old)).toBeLessThan(1e-6));
      before = Array.from({ length: Math.max(0, p.stale - 1) }, (_, k) => at(p, k));
    }
  });

  it('aguenta ponto único, pontos repetidos e um rabisco de milhares de pontos', () => {
    const one = path();
    one.begin(node(3, 4));
    one.finish();
    one.settle(EYE, 6);
    expect(one.count).toBeGreaterThan(1);
    expect(one.length).toBeGreaterThan(1);
    expect(finite(one)).toBe(true);

    const same = path();
    same.begin(node(3, 4));
    for (let i = 0; i < 200; i++) same.add(node(3, 4));
    same.finish();
    same.settle(EYE, 6);
    expect(same.count).toBe(one.count);
    expect(finite(same)).toBe(true);

    const long = path();
    long.begin(node(-60, 0));
    const started = performance.now();
    for (let i = 1; i <= 9000; i++) long.add(node(60 * Math.sin(i / 40), 30 * Math.cos(i / 53)));
    long.finish();
    long.settle(EYE, 6);
    expect(performance.now() - started).toBeLessThan(1000);
    expect(finite(long)).toBe(true);
    expect(long.start).toBeGreaterThan(0);
    expect(at(long, long.count - 1).x).toBeCloseTo(60 * Math.sin(9000 / 40), 2);
    for (let i = 1; i < long.count; i++) expect(at(long, i).distanceTo(at(long, i - 1))).toBeLessThan(long.spacing + 1e-3);
  });

  it('um traço que nasce curto e depois cresce não guarda o fio provisório', () => {
    const p = path();
    p.begin(node(0, 0));
    p.settle(EYE, 6);
    for (let i = 1; i <= 80; i++) {
      p.add(node(i * 0.5, 0));
      p.settle(EYE, 6);
    }
    expect(at(p, 0).x).toBe(0);
    for (let i = 1; i < p.count; i++) expect(at(p, i).x).toBeGreaterThan(at(p, i - 1).x);
  });
});

describe('traceGesture', () => {
  it.each([[1440, 900], [390, 844]])('passa por onde as letras nascem em %ix%i', (w, h) => {
    const { eye, layout } = camera(w, h);
    const spots = Array.from({ length: 16 }, (_, i) => S[Math.round((i / 15) * 59)]!);
    const toScreen = (x: number, z: number) => {
      const p = new Vector3(x, 0, z).project(eye);
      return new Vector2((p.x * w) / 2, (p.y * h) / 2);
    };
    const light = traceGesture(S, layout, eye).map((n) => toScreen(n.x, n.z));
    const far = arrange(spots, layout, eye)
      .map((home) => Math.min(...light.map((p) => p.distanceTo(toScreen(home.x, home.z)))))
      .sort((a, b) => a - b);
    expect(far[8]).toBeLessThan(16);
    expect(far[15]).toBeLessThan(60);
  });

  it('guarda a altura em que cada ponto foi desenhado', () => {
    const { eye, layout } = camera(1440, 900);
    const nodes = traceGesture([{ x: 0.2, y: 0.9, t: 0 }, { x: 0.8, y: 0.1, t: 1 }], layout, eye);
    expect(nodes.map((n) => n.tone)).toEqual([expect.closeTo(0.1), expect.closeTo(0.9)]);
  });
});

describe('createDrawing', () => {
  const levels = { playing: true, bass: 0.5, mid: 0.5, high: 0.5, level: 0.5, beat: 0, bands: new Float32Array(16) };
  const make = (points: GesturePoint[]) => {
    const { eye, layout } = camera(1000, 640);
    let reads = 0;
    const ctx = {
      scene: new Scene(),
      camera: eye,
      renderer: { getDrawingBufferSize: (out: Vector2) => out.set(1000, 640) },
      rng: createRandom(1),
      gesture: { points, length: 0.5, energy: 0.5, spots: [] },
      hour: 21,
      reducedMotion: false,
      world: { space: { layout }, matter: { heightAt: () => (reads++, 0) } },
    } as unknown as Ctx;
    const drawing = createDrawing(ctx);
    const frame: Frame = { dt: 1 / 60, time: 0, audio: levels };
    const run = (seconds: number) => {
      for (let i = Math.round(seconds * 60); i > 0; i--) drawing.update(frame);
    };
    const taken = () => {
      const count = reads;
      reads = 0;
      return count;
    };
    return { drawing, run, taken, ctx };
  };
  const draw = (drawing: Drawing, from: Vector3, to: Vector3, steps = 20) => {
    drawing.begin(from.clone());
    for (let i = 1; i <= steps; i++) drawing.extend(from.clone().lerp(to, i / steps));
    drawing.end();
  };
  const flow = (drawing: Drawing, x: number, z: number) => drawing.flowAt(x, z, new Vector2(9, 9));

  it('empurra no sentido do traço, só perto dele, e para com o tempo', () => {
    const { drawing, run } = make([]);
    expect(flow(drawing, 0, 0).length()).toBe(0);
    draw(drawing, new Vector3(-30, 0, 0), new Vector3(30, 0, 0));
    run(0.1);
    expect(flow(drawing, 0, 1).x).toBeGreaterThan(0.6);
    expect(Math.abs(flow(drawing, 0, 1).y)).toBeLessThan(0.05);
    expect(flow(drawing, 0, 12).length()).toBe(0);
    expect(flow(drawing, 50, 0).length()).toBe(0);
    // Soma do empurrão: com o `currentPush` das letras (1,6), dá umas seis unidades, e não um sem-fim.
    let pushed = 0;
    for (let i = 0; i < 40 * 60; i++) {
      run(1 / 60);
      pushed += flow(drawing, 0, 0).x / 60;
    }
    expect(pushed).toBeLessThan(4);
    expect(flow(drawing, 0, 0).length()).toBe(0);
    drawing.dispose();
  });

  it('traço no céu não empurra nada', () => {
    const { drawing, run } = make([]);
    draw(drawing, new Vector3(-40, 60, -40), new Vector3(40, 60, -40));
    run(0.1);
    for (let x = -60; x <= 60; x += 5) for (let z = -90; z <= 30; z += 5) expect(flow(drawing, x, z).length()).toBe(0);
    drawing.dispose();
  });

  it('o nono traço tira o mais antigo, mas o gesto fica', () => {
    const { drawing, run, ctx } = make(S);
    const band = ctx.scene.getObjectByName('current')!.children[0] as unknown as {
      material: { uniforms: { uRows: { value: { x: number }[] }; uStrokes: { value: { z: number }[] } } };
    };
    const { uRows, uStrokes } = band.material.uniforms;
    const used = () => uRows.value.flatMap((r, i) => (r.x > 0 ? [i] : []));
    run(0.1);
    const [origin] = used();
    for (let i = 0; i < MAX_STROKES + 3; i++) {
      draw(drawing, new Vector3(-30, 0, 20 - i * 6), new Vector3(30, 0, 20 - i * 6));
      run(0.1);
      if (i === MAX_STROKES - 1) {
        // O mais antigo ainda aparece, sumindo aos poucos.
        expect(used().length).toBe(MAX_STROKES + 1);
        expect(uStrokes.value.filter((s) => s.z > 0 && s.z < 1).length).toBe(1);
        run(3);
      }
    }
    run(3);
    expect(used().length).toBe(MAX_STROKES);
    expect(used()).toContain(origin);
    expect(uStrokes.value[origin!]!.z).toBe(0);
    drawing.dispose();
  });

  it('com oito traços longos, lê o mar um número limitado de vezes por quadro', () => {
    const { drawing, run, taken } = make(S);
    for (let i = 0; i < 7; i++) draw(drawing, new Vector3(-70, 0, 20 - i * 14), new Vector3(70, 0, 20 - i * 14), 300);
    run(0.1);
    taken();
    run(1);
    expect(taken() / 60).toBeLessThanOrEqual(330);
    drawing.dispose();
  });

  it('ignora `extend` e `end` sem `begin`', () => {
    const { drawing, run } = make([{ x: 0.5, y: 0.5, t: 0 }]);
    drawing.extend(new Vector3(1, 0, 1));
    drawing.end();
    run(0.1);
    expect(flow(drawing, 0, 0).toArray().every(Number.isFinite)).toBe(true);
    drawing.dispose();
  });
});
