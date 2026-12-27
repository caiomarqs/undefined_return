import { readFileSync } from 'node:fs';
import type { Vector2 } from 'three';
import { FontLoader } from 'three/addons/loaders/FontLoader.js';
import { describe, expect, it } from 'vitest';
import { WORD } from '../../core/contract';
import { createRandom } from '../../core/random';
import {
  BACK, BREAK, buildGeometry, FACE, glyphContours, MAX_SHARDS, MIN_SHARDS, RIM, shatter, SIDE, sliceGlyph,
} from './shatter';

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

const toSegment = (x: number, y: number, a: Vector2, b: Vector2): number => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.min(1, Math.max(0, ((x - a.x) * dx + (y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(a.x + dx * t - x, a.y + dy * t - y);
};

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

  it('cada caco é uma casca fechada, com a área certa, e só tem linha onde há aresta', () => {
    for (const char of chars) {
      const contours = glyphContours(font, char);
      const glyph = sliceGlyph(contours);
      for (let seed = 1; seed <= 8; seed++) {
        const letter = shatter(glyph, createRandom(seed));
        const { body, edges } = buildGeometry([letter]);
        const position = body.getAttribute('position');
        const meta = body.getAttribute('meta');
        const index = body.getIndex()!;
        const at = (v: number) => [position.getX(v), position.getY(v), position.getZ(v)].map((n) => Math.round(n * 1e4)).join();
        const sums = new Map<string, number>();
        const areas = letter.shards.map(() => 0);
        const kinds = new Set<number>();
        for (let i = 0; i < index.count; i += 3) {
          const [a, b, c] = [index.getX(i), index.getX(i + 1), index.getX(i + 2)];
          const shard = meta.getX(a);
          kinds.add(meta.getY(a));
          if (meta.getY(a) === FACE) {
            const [abx, aby] = [position.getX(b) - position.getX(a), position.getY(b) - position.getY(a)];
            const [acx, acy] = [position.getX(c) - position.getX(a), position.getY(c) - position.getY(a)];
            areas[shard]! += (abx * acy - acx * aby) / 2;
          }
          for (const [from, to] of [[a, b], [b, c], [c, a]] as const) {
            const [p, q] = [at(from), at(to)];
            // Todo lado de triângulo tem um par no sentido contrário.
            const [key, way] = p < q ? [`${shard}|${p}>${q}`, 1] : [`${shard}|${q}>${p}`, -1];
            sums.set(key, (sums.get(key) ?? 0) + way);
          }
        }
        expect([...sums.values()].filter((n) => n !== 0), `${char} ${seed}`).toEqual([]);
        expect([...kinds].sort()).toEqual([FACE, SIDE, BREAK, BACK].sort());
        areas.forEach((area, k) => expect(Math.abs(area - letter.shards[k]!.area), `${char} ${seed}, caco ${k}`).toBeLessThan(0.02));

        // Uma linha de contorno perdida no meio da letra entregaria o corte com a palavra montada.
        const [from, to, edge] = [edges.getAttribute('aFrom'), edges.getAttribute('aTo'), edges.getAttribute('aEdge')];
        for (let i = 0; i < from.count; i++) {
          if (edge.getZ(i) !== RIM) continue;
          const [x, y] = [(from.getX(i) + to.getX(i)) / 2, (from.getY(i) + to.getY(i)) / 2];
          let away = Infinity;
          for (const ring of contours) ring.forEach((a, k) => (away = Math.min(away, toSegment(x, y, a, ring[(k + 1) % ring.length]!))));
          expect(away, `${char} ${seed}: linha solta em ${x}, ${y}`).toBeLessThan(0.02);
        }
        body.dispose();
        edges.dispose();
      }
    }
  });
});
