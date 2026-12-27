import { readFileSync } from 'node:fs';
import type { Vector2 } from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { describe, expect, it } from 'vitest';
import { WORD } from '../../core/contract';
import { createRandom } from '../../core/random';
import { BREAK, buildGeometry, glyphContours, MAX_SHARDS, MIN_SHARDS, shatter, sliceGlyph } from './shatter';

const font = new FontLoader().parse(JSON.parse(readFileSync('public/fonts/InterExtraBold.json', 'utf8')));
const chars = [...new Set(WORD)];

/** Área pela regra nonzero, por varredura fina: não usa nada do código testado. */
function scanArea(contours: Vector2[][], lines = 6000): number {
  const ys = contours.flat().map((p) => p.y);
  const [lo, hi] = [Math.min(...ys), Math.max(...ys)];
  const step = (hi - lo) / lines;
  let area = 0;
  for (let k = 0; k < lines; k++) {
    const y = lo + (k + 0.5) * step;
    const hits: { x: number; w: number }[] = [];
    for (const c of contours) {
      c.forEach((a, i) => {
        const b = c[(i + 1) % c.length]!;
        if (a.y > y === b.y > y) return;
        hits.push({ x: a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y), w: b.y > a.y ? 1 : -1 });
      });
    }
    hits.sort((a, b) => a.x - b.x);
    let w = 0;
    hits.forEach((hit, i) => {
      if (w !== 0) area += (hit.x - hits[i - 1]!.x) * step;
      w += hit.w;
    });
  }
  return area;
}

describe('shatter', () => {
  it.each(chars)('os cacos de %s somam a área da letra', (char) => {
    const real = scanArea(glyphContours(font, char, 40));
    for (let seed = 1; seed <= 12; seed++) {
      const { shards } = shatter(sliceGlyph(glyphContours(font, char)), createRandom(seed));
      const sum = shards.reduce((total, s) => total + s.area, 0);
      expect(Math.abs(sum - real) / real).toBeLessThan(0.01);
      expect(shards.length).toBeGreaterThanOrEqual(MIN_SHARDS);
      expect(shards.length).toBeLessThanOrEqual(MAX_SHARDS);
      expect(Math.min(...shards.map((s) => s.area)) / real).toBeGreaterThan(0.015);
    }
  });

  it('o buraco do D e o do R continuam vazios', () => {
    for (const [char, x, y] of [['D', 0, 3.5], ['R', -0.2, 4.65]] as const) {
      const { polygons } = shatter(sliceGlyph(glyphContours(font, char)), createRandom(3));
      const inside = polygons.some((p) =>
        p.xs.every((ax, k) => {
          const j = (k + 1) % p.xs.length;
          return (p.xs[j]! - ax) * (y - p.ys[k]!) - (p.ys[j]! - p.ys[k]!) * (x - ax) >= 0;
        }),
      );
      expect(inside, char).toBe(false);
    }
  });

  it('cada caco é uma casca fechada: todo lado de triângulo tem um par no sentido contrário', () => {
    for (const char of chars) {
      const { geometry, atlas } = buildGeometry([shatter(sliceGlyph(glyphContours(font, char)), createRandom(5))]);
      const position = geometry.getAttribute('position');
      const meta = geometry.getAttribute('meta');
      const index = geometry.getIndex()!;
      const corner = (v: number) => {
        const [x, y, z] = [position.getX(v), position.getY(v), position.getZ(v)].map((n) => Math.round(n * 2e3));
        return { flat: `${meta.getX(v)}|${x},${y}`, z: z! };
      };
      const sums = new Map<string, number>();
      const add = (key: string, n: number) => sums.set(key, (sums.get(key) ?? 0) + n);
      for (let i = 0; i < index.count; i += 3) {
        const tri = [0, 1, 2].map((k) => corner(index.getX(i + k)));
        tri.forEach((a, k) => {
          const b = tri[(k + 1) % 3]!;
          const [p, q] = [`${a.flat},${a.z}`, `${b.flat},${b.z}`];
          // Nas arestas verticais a quebra tem mais divisões que a lateral: vale o comprimento.
          if (a.flat === b.flat) add(a.flat, b.z - a.z);
          else if (p < q) add(`${p}>${q}`, 1);
          else add(`${q}>${p}`, -1);
        });
      }
      expect([...sums.values()].filter((n) => n !== 0), char).toEqual([]);
      expect(Array.from({ length: meta.count }, (_, v) => meta.getY(v))).toContain(BREAK);
      geometry.dispose();
      atlas.dispose();
    }
  });
});
