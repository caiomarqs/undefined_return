import { expect, it } from 'vitest';
import { createQuality } from './quality';

const run = (q: ReturnType<typeof createQuality>, seconds: number, frames: number) => {
  for (let i = 0; i < frames; i++) q.sample(seconds);
  return q.ratio;
};

it('nunca passa de 2', () => expect(createQuality(3).ratio).toBe(2));

it('cai quando os quadros caem, até o piso', () => {
  const q = createQuality(2);
  expect(run(q, 1 / 25, 45)).toBeLessThan(2);
  expect(run(q, 1 / 25, 2000)).toBe(0.75);
});

it('volta a subir devagar e ignora a aba parada', () => {
  const q = createQuality(2);
  const low = run(q, 1 / 25, 90);
  expect(run(q, 4, 100)).toBe(low);
  expect(run(q, 1 / 60, 45)).toBe(low);
  expect(run(q, 1 / 60, 45 * 8)).toBeGreaterThan(low);
});
