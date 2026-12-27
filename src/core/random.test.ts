import { describe, expect, it } from 'vitest';
import { createRandom } from './random';

const take = (seed: number, n = 50) => {
  const rng = createRandom(seed);
  return Array.from({ length: n }, () => rng.next());
};

describe('createRandom', () => {
  it('a mesma semente gera a mesma sequência', () => {
    expect(take(42)).toEqual(take(42));
    expect(take(42)).not.toEqual(take(43));
  });

  it('valores conhecidos não mudam entre versões', () => {
    expect(take(1, 3).map((n) => n.toFixed(6))).toMatchInlineSnapshot(`
      [
        "0.627074",
        "0.002736",
        "0.527447",
      ]
    `);
  });

  it('fica entre 0 e 1 e se espalha', () => {
    const values = take(7, 5000);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThan(1);
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    expect(mean).toBeGreaterThan(0.47);
    expect(mean).toBeLessThan(0.53);
  });

  it('fork não depende de quanto a sequência principal já andou', () => {
    const a = createRandom(9);
    const b = createRandom(9);
    b.next();
    b.next();
    expect(a.fork('water').next()).toBe(b.fork('water').next());
    expect(a.fork('water').next()).not.toBe(a.fork('ruin').next());
  });
});
