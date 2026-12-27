import type { CreateRandom, Rng } from './contract';

/** FNV-1a de 32 bits. */
function hash(text: string, seed: number): number {
  let h = (0x811c9dc5 ^ seed) >>> 0;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  h ^= h >>> 16;
  h = Math.imul(h, 0x45d9f3b) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** mulberry32: semente de 32 bits, mesma sequência em qualquer aparelho. */
export const createRandom: CreateRandom = (seed) => {
  const origin = seed >>> 0;
  let state = origin;

  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const rng: Rng = {
    next,
    range: (a, b) => a + (b - a) * next(),
    pick: <T>(list: readonly T[]): T => {
      if (list.length === 0) throw new Error('pick: lista vazia');
      return list[Math.floor(next() * list.length)] as T;
    },
    chance: (p) => next() < p,
    fork: (name) => createRandom(hash(name, origin)),
  };
  return rng;
};
