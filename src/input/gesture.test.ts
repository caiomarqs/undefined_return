import { describe, expect, it } from 'vitest';
import type { Gesture, GesturePoint } from '../core/contract';
import { createRandom } from '../core/random';
import { defaultStroke, readGesture } from './gesture';

const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };

type Path = (k: number) => { x: number; y: number };

/** Desenha `path` em `seconds`, na frequência do aparelho, com tremor em pixels. */
function draw(path: Path, seconds: number, hz: number, viewport = DESKTOP, tremor = 0): GesturePoint[] {
  const rng = createRandom(5);
  const count = Math.round(seconds * hz);
  return Array.from({ length: count + 1 }, (_, i) => {
    const { x, y } = path(i / count);
    return {
      x: x + rng.range(-tremor, tremor) / viewport.width,
      y: y + rng.range(-tremor, tremor) / viewport.height,
      t: i / hz,
    };
  });
}

const line: Path = (k) => ({ x: 0.15 + 0.7 * k, y: 0.5 });
const curve: Path = (k) => ({ x: 0.15 + 0.7 * k, y: 0.5 + 0.2 * Math.sin(k * 7) });
const scribble: Path = (k) => ({ x: 0.2 + 0.6 * k, y: 0.5 + 0.2 * Math.sin(k * Math.PI * 16) });
const small: Path = (k) => ({ x: 0.45 + 0.1 * k, y: 0.5 + 0.05 * Math.sin(k * Math.PI * 20) });

function expectValid(gesture: Gesture): void {
  const inside = (n: number) => Number.isFinite(n) && n >= 0 && n <= 1;
  expect(gesture.spots).toHaveLength(16);
  expect(gesture.points.length).toBeGreaterThan(1);
  expect([...gesture.spots, ...gesture.points].every((p) => inside(p.x) && inside(p.y))).toBe(true);
  expect(gesture.points.every((p, i, all) => p.t >= (all[i - 1]?.t ?? 0))).toBe(true);
  expect(inside(gesture.energy) && inside(gesture.length)).toBe(true);
}

/** Maior distância, em pixels, entre os pontos de dois gestos. */
const apart = (a: Gesture, b: Gesture, { width, height }: typeof DESKTOP) =>
  Math.max(...a.spots.map((s, i) => Math.hypot((s.x - b.spots[i]!.x) * width, (s.y - b.spots[i]!.y) * height)));

describe('energy', () => {
  for (const [name, viewport] of [['monitor', DESKTOP], ['celular', PHONE]] as const) {
    for (const hz of [60, 125, 1000]) {
      it(`linha lenta fica abaixo de 0,25 e rabisco rápido acima de 0,7 (${name}, ${hz} Hz)`, () => {
        expect(readGesture(draw(line, 3, hz, viewport), viewport).energy).toBeLessThan(0.25);
        expect(readGesture(draw(scribble, 1.4, hz, viewport), viewport).energy).toBeGreaterThan(0.7);
      });
    }
    it(`dedo tremido não vira rabisco (${name})`, () => {
      expect(readGesture(draw(line, 3, 120, viewport, 3), viewport).energy).toBeLessThan(0.25);
      expect(readGesture(draw(line, 3, 1000, viewport, 2), viewport).energy).toBeLessThan(0.25);
    });
  }

  it('o mesmo gesto dá quase o mesmo valor em qualquer mouse', () => {
    for (const path of [line, curve, scribble]) {
      const values = [60, 125, 500, 1000].map((hz) => readGesture(draw(path, 1.6, hz), DESKTOP).energy);
      expect(Math.max(...values) - Math.min(...values)).toBeLessThan(0.08);
    }
  });

  it('cresce com a pressa e com as curvas', () => {
    const at = (path: Path, seconds: number) => readGesture(draw(path, seconds, 120), DESKTOP).energy;
    expect(at(line, 0.6)).toBeGreaterThan(at(line, 2));
    expect(at(curve, 1.2)).toBeGreaterThan(at(line, 1.2));
    expect(at(small, 1.2)).toBeGreaterThan(at(line, 1.2));
  });

  it('segurar parado antes de desenhar não muda o gesto', () => {
    const moving = draw(scribble, 1.4, 120);
    const held = [{ ...moving[0]!, t: 0 }, ...moving.map((p) => ({ ...p, t: p.t + 4 }))];
    expect(readGesture(held, DESKTOP).energy).toBeCloseTo(readGesture(moving, DESKTOP).energy, 1);
  });
});

describe('spots', () => {
  it('o mesmo desenho em telas de tamanhos diferentes dá os mesmos lugares', () => {
    const big = { width: 2880, height: 1800 };
    const small = { width: 720, height: 450 };
    const base = readGesture(draw(curve, 1.5, 120), DESKTOP);
    for (const viewport of [big, small]) {
      const other = readGesture(draw(curve, 1.5, 120, viewport), viewport);
      expect(apart(base, other, DESKTOP)).toBeLessThan(1);
      expect(other.energy).toBeCloseTo(base.energy, 2);
      expect(other.length).toBeCloseTo(base.length, 2);
    }
  });

  it('a frequência do mouse não muda os lugares', () => {
    const [slow, fast] = [60, 1000].map((hz) => readGesture(draw(curve, 1.5, hz), DESKTOP));
    expect(apart(slow!, fast!, DESKTOP)).toBeLessThan(DESKTOP.width * 0.01);
  });

  for (const viewport of [DESKTOP, PHONE]) {
    it(`a distância entre eles é igual em pixels reais (${viewport.width}x${viewport.height})`, () => {
      // Um L: metade deitada, metade em pé. Medido de 0 a 1, os passos sairiam desiguais.
      const corner: Path = (k) => (k < 0.5 ? { x: 0.2 + 1.2 * k, y: 0.2 } : { x: 0.8, y: 0.2 + 1.2 * (k - 0.5) });
      const { spots } = readGesture(draw(corner, 2, 250, viewport), viewport);
      const steps = spots
        .slice(1)
        .map((s, i) => Math.hypot((s.x - spots[i]!.x) * viewport.width, (s.y - spots[i]!.y) * viewport.height))
        .sort((a, b) => a - b)
        .slice(1); // o passo que dobra a quina é mais curto em linha reta
      expect(steps.at(-1)! - steps[0]!).toBeLessThan(steps[0]! * 0.02);
    });
  }

  it('começam e acabam onde a pessoa começou e acabou', () => {
    const { spots } = readGesture(draw(curve, 1.5, 120), DESKTOP);
    expect(spots[0]!.x).toBeCloseTo(curve(0).x, 5);
    expect(spots[15]!.x).toBeCloseTo(curve(1).x, 5);
    expect(spots[15]!.y).toBeCloseTo(curve(1).y, 5);
  });

  it('um traço vertical longo é respeitado', () => {
    const { spots } = readGesture(draw((k) => ({ x: 0.5, y: 0.1 + 0.8 * k }), 1, 120), DESKTOP);
    expect(spots.every((s) => Math.abs(s.x - 0.5) < 1e-6)).toBe(true);
  });
});

describe('entradas difíceis', () => {
  for (const viewport of [DESKTOP, PHONE]) {
    it(`toque e teclado dão o traço padrão, de ponta a ponta (${viewport.width}x${viewport.height})`, () => {
      const nothing = readGesture([], viewport);
      const tap = readGesture([{ x: 0.9, y: 0.1, t: 0 }], viewport);
      const shaky = readGesture(draw(() => ({ x: 0.9, y: 0.1 }), 0.2, 120, viewport, 6), viewport);
      expectValid(nothing);
      expect(tap).toEqual(nothing);
      expect(shaky).toEqual(nothing);
      const xs = nothing.spots.map((s) => s.x);
      expect(Math.min(...xs)).toBeLessThan(0.12);
      expect(Math.max(...xs)).toBeGreaterThan(0.88);
      expect(defaultStroke(viewport).every((p) => p.x > 0 && p.x < 1 && p.y > 0 && p.y < 1)).toBe(true);
    });
  }

  it('aguenta posição fora da tela, tempo parado ou para trás, e números quebrados', () => {
    expectValid(readGesture([{ x: -3, y: 0.2, t: 0 }, { x: 4, y: 9, t: 1 }], DESKTOP));
    expectValid(readGesture([{ x: 0.1, y: 0.2, t: 5 }, { x: 0.9, y: 0.7, t: 5 }, { x: 0.2, y: 0.9, t: 3 }], DESKTOP));
    expectValid(readGesture([{ x: NaN, y: 0.2, t: 0 }, { x: 0.3, y: 0.2, t: 0 }, { x: 0.8, y: 0.2, t: Infinity }], DESKTOP));
    expectValid(readGesture([{ x: NaN, y: NaN, t: NaN }], DESKTOP));
    expectValid(readGesture(draw(line, 1, 60), { width: 0, height: 0 }));
  });

  it('um rabisco sem fim devolve poucos pontos, e a entrada não é alterada', () => {
    const long = draw((k) => ({ x: 0.5 + 0.4 * Math.sin(k * 900), y: 0.5 + 0.4 * Math.cos(k * 1300) }), 60, 1000);
    const copy = structuredClone(long);
    const gesture = readGesture(long, DESKTOP);
    expectValid(gesture);
    expect(gesture.points.length).toBeLessThanOrEqual(256);
    expect(gesture.length).toBe(1);
    expect(long).toEqual(copy);
  });
});
