// Quebra uma letra em cacos que se encaixam e monta a geometria deles.
//
// O contorno do R na fonte cruza a si mesmo, e a triangulação comum erra nele. Por isso a face é
// fatiada em trapézios pela regra "nonzero", que é a mesma do desenho da fonte, e só depois cortada.
import {
  BufferAttribute,
  BufferGeometry,
  DataTexture,
  LinearFilter,
  RGFormat,
  UnsignedByteType,
  Vector2,
} from 'three';
import type { Font } from 'three/addons/loaders/FontLoader.js';
import type { Rng } from '../../core/contract';

/** Altura da maiúscula na escala 1, conforme a convenção do `layout`. */
export const CAP_HEIGHT = 7;
export const DEPTH = 1.7;
export const MIN_SHARDS = 5;
export const MAX_SHARDS = 9;

const CAP_UNITS = 1010;
const CURVE_STEPS = 4;
const EPS = 1e-6;

// Lado de cada polígono: outra célula (>= 0) ou um destes.
const LEFT = -1;
const RIGHT = -2;
const BOTTOM = -3;
const TOP = -4;

interface Edge {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  up: boolean;
  // Normais suavizadas nas pontas a e b.
  nax: number;
  nay: number;
  nbx: number;
  nby: number;
}

interface Trapezoid {
  y0: number;
  y1: number;
  l0: number;
  r0: number;
  l1: number;
  r1: number;
  left: Edge;
  right: Edge;
  /** Trechos da base e do topo que ficam no contorno da letra. */
  openBottom: [number, number][];
  openTop: [number, number][];
}

interface Polygon {
  /** x, y de cada vértice, em sentido anti-horário. */
  xs: number[];
  ys: number[];
  /** `sides[k]` é o lado que vai do vértice k ao k + 1. */
  sides: number[];
  cell: number;
  trap: Trapezoid;
  /** Pedaço conexo a que pertence e, no fim, o caco. */
  part: number;
}

/** Trecho reto de quebra entre os cacos `a` e `b`. A normal aponta de `a` para `b`. */
export interface Cut {
  a: number;
  b: number;
  ax: number;
  ay: number;
  bx: number;
  by: number;
  nx: number;
  ny: number;
}

export interface Shard {
  /** Centro de massa, em unidades da letra na escala 1. */
  x: number;
  y: number;
  area: number;
  radius: number;
}

export interface Shattered {
  shards: Shard[];
  polygons: Polygon[];
  cuts: Cut[];
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

const areaOf = (xs: readonly number[], ys: readonly number[]): number => {
  let sum = 0;
  for (let i = 0; i < xs.length; i++) {
    const j = (i + 1) % xs.length;
    sum += xs[i]! * ys[j]! - xs[j]! * ys[i]!;
  }
  return sum / 2;
};

/** Contornos da letra na escala 1, centrados em x e com a linha de base em y = 0. */
export function glyphContours(font: Font, char: string, steps = CURVE_STEPS): Vector2[][] {
  const size = (CAP_HEIGHT * font.data.resolution) / CAP_UNITS;
  const contours = font.generateShapes(char, size).flatMap((shape) => {
    const { shape: outer, holes } = shape.extractPoints(steps);
    return [outer, ...holes];
  });
  let min = Infinity;
  let max = -Infinity;
  for (const p of contours.flat()) {
    min = Math.min(min, p.x);
    max = Math.max(max, p.x);
  }
  return contours.map((points) => points.map((p) => new Vector2(p.x - (min + max) / 2, p.y)));
}

function readEdges(contours: readonly Vector2[][]): Edge[] {
  const edges: Edge[] = [];
  for (const raw of contours) {
    const points = raw.filter((p, i) => p.distanceTo(raw[(i + 1) % raw.length]!) > EPS);
    const n = points.length;
    const ring = points.map((a, i) => {
      const b = points[(i + 1) % n]!;
      const l = a.distanceTo(b);
      return { a, b, nx: (b.y - a.y) / l, ny: (a.x - b.x) / l };
    });
    ring.forEach(({ a, b, nx, ny }, i) => {
      const before = ring[(i + n - 1) % n]!;
      const after = ring[(i + 1) % n]!;
      // Só curvas ganham normal suave. As quinas continuam vivas.
      const blend = (o: { nx: number; ny: number }): [number, number] => {
        if (o.nx * nx + o.ny * ny < 0.8) return [nx, ny];
        const l = Math.hypot(nx + o.nx, ny + o.ny);
        return [(nx + o.nx) / l, (ny + o.ny) / l];
      };
      const [nax, nay] = blend(before);
      const [nbx, nby] = blend(after);
      edges.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, up: b.y > a.y, nax, nay, nbx, nby });
    });
  }
  return edges;
}

const xAt = (e: Edge, y: number): number => e.ax + ((e.bx - e.ax) * (y - e.ay)) / (e.by - e.ay);

/** Tira de `span` tudo que `covers` cobre. */
function subtract(span: [number, number], covers: readonly [number, number][]): [number, number][] {
  const out: [number, number][] = [];
  let from = span[0];
  for (const [a, b] of [...covers].sort((p, q) => p[0] - q[0])) {
    if (a - from > EPS) out.push([from, Math.min(a, span[1])]);
    from = Math.max(from, b);
    if (from >= span[1]) break;
  }
  if (span[1] - from > EPS) out.push([from, span[1]]);
  return out.filter(([a, b]) => b - a > EPS);
}

function slice(edges: readonly Edge[]): Trapezoid[] {
  const heights = edges.flatMap((e) => [e.ay, e.by]);
  for (let i = 0; i < edges.length; i++) {
    for (let j = i + 1; j < edges.length; j++) {
      const p = edges[i]!;
      const q = edges[j]!;
      const dx = p.bx - p.ax;
      const dy = p.by - p.ay;
      const ex = q.bx - q.ax;
      const ey = q.by - q.ay;
      const d = dx * ey - dy * ex;
      if (Math.abs(d) < EPS) continue;
      const t = ((q.ax - p.ax) * ey - (q.ay - p.ay) * ex) / d;
      const s = ((q.ax - p.ax) * dy - (q.ay - p.ay) * dx) / d;
      if (t > 0 && t < 1 && s > 0 && s < 1) heights.push(p.ay + dy * t);
    }
  }
  heights.sort((a, b) => a - b);
  const levels = heights.filter((y, i) => i === 0 || y - heights[i - 1]! > 1e-5);

  const bands: Trapezoid[][] = [];
  for (let k = 0; k + 1 < levels.length; k++) {
    const y0 = levels[k]!;
    const y1 = levels[k + 1]!;
    const mid = (y0 + y1) / 2;
    const crossing = edges
      .filter((e) => Math.min(e.ay, e.by) < mid && Math.max(e.ay, e.by) > mid)
      .map((e) => ({ e, x: xAt(e, mid) }))
      .sort((a, b) => a.x - b.x);
    const band: Trapezoid[] = [];
    let winding = 0;
    let left: Edge | null = null;
    for (const { e } of crossing) {
      const before = winding;
      winding += e.up ? 1 : -1;
      if (before === 0) left = e;
      else if (winding === 0 && left) {
        band.push({
          y0,
          y1,
          l0: xAt(left, y0),
          r0: xAt(e, y0),
          l1: xAt(left, y1),
          r1: xAt(e, y1),
          left,
          right: e,
          openBottom: [],
          openTop: [],
        });
      }
    }
    bands.push(band);
  }
  bands.forEach((band, k) => {
    const below = (bands[k - 1] ?? []).map((t): [number, number] => [t.l1, t.r1]);
    const above = (bands[k + 1] ?? []).map((t): [number, number] => [t.l0, t.r0]);
    for (const t of band) {
      t.openBottom = subtract([t.l0, t.r0], below);
      t.openTop = subtract([t.l1, t.r1], above);
    }
  });
  return bands.flat();
}

function clip(poly: Polygon, nx: number, ny: number, d: number, side: number): Polygon | null {
  const xs: number[] = [];
  const ys: number[] = [];
  const sides: number[] = [];
  const n = poly.xs.length;
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    const ax = poly.xs[i]!;
    const ay = poly.ys[i]!;
    const bx = poly.xs[j]!;
    const by = poly.ys[j]!;
    const da = ax * nx + ay * ny - d;
    const db = bx * nx + by * ny - d;
    if (da <= 0) {
      xs.push(ax);
      ys.push(ay);
      sides.push(da === 0 && db > 0 ? side : poly.sides[i]!);
    }
    if ((da < 0 && db > 0) || (da > 0 && db < 0)) {
      const t = da / (da - db);
      xs.push(ax + (bx - ax) * t);
      ys.push(ay + (by - ay) * t);
      sides.push(da < 0 ? side : poly.sides[i]!);
    }
  }
  if (xs.length < 3 || areaOf(xs, ys) < 1e-9) return null;
  return { ...poly, xs, ys, sides };
}

/** Pontos espalhados pela letra: cada um é o centro de uma lasca. */
function scatterSeeds(traps: readonly Trapezoid[], count: number, rng: Rng): Vector2[] {
  const areas = traps.map((t) => ((t.r0 - t.l0 + t.r1 - t.l1) / 2) * (t.y1 - t.y0));
  const total = areas.reduce((a, b) => a + b, 0);
  const sample = (): Vector2 => {
    let pick = rng.next() * total;
    let k = 0;
    while (k < traps.length - 1 && pick > areas[k]!) pick -= areas[k++]!;
    const t = traps[k]!;
    const v = rng.next();
    const l = t.l0 + (t.l1 - t.l0) * v;
    const r = t.r0 + (t.r1 - t.r0) * v;
    return new Vector2(l + (r - l) * rng.next(), t.y0 + (t.y1 - t.y0) * v);
  };
  const seeds = [sample()];
  while (seeds.length < count) {
    let best = sample();
    let far = -1;
    for (let i = 0; i < 7; i++) {
      const p = sample();
      const near = Math.min(...seeds.map((s) => s.distanceToSquared(p)));
      if (near > far) [best, far] = [p, near];
    }
    seeds.push(best);
  }
  return seeds;
}

/** Junta as lascas vizinhas em `count` cacos de borda irregular. Devolve o caco de cada pedaço. */
function group(
  centers: readonly { x: number; y: number; area: number }[],
  links: readonly { a: number; b: number }[],
  count: number,
  rng: Rng,
): number[] {
  const roots: number[] = [Math.floor(rng.next() * centers.length)];
  while (roots.length < Math.min(count, centers.length)) {
    let best = -1;
    let far = -1;
    centers.forEach((c, i) => {
      // Lascas minúsculas nunca viram o centro de um caco.
      if (c.area < 0.12 || roots.includes(i)) return;
      const near = Math.min(...roots.map((r) => Math.hypot(centers[r]!.x - c.x, centers[r]!.y - c.y)));
      if (near > far) [best, far] = [i, near];
    });
    if (best < 0) break;
    roots.push(best);
  }
  const cost = centers.map(() => Infinity);
  const owner = centers.map(() => -1);
  const weight = roots.map(() => rng.range(0.6, 1.6));
  const done = centers.map(() => false);
  roots.forEach((r, s) => {
    cost[r] = 0;
    owner[r] = s;
  });
  for (;;) {
    let at = -1;
    for (let i = 0; i < centers.length; i++) {
      if (!done[i] && cost[i]! < Infinity && (at < 0 || cost[i]! < cost[at]!)) at = i;
    }
    if (at < 0) break;
    done[at] = true;
    for (const { a, b } of links) {
      const to = a === at ? b : b === at ? a : -1;
      if (to < 0 || done[to]) continue;
      const step = Math.hypot(centers[to]!.x - centers[at]!.x, centers[to]!.y - centers[at]!.y);
      const next = cost[at]! + step * weight[owner[at]!]!;
      if (next < cost[to]!) {
        cost[to] = next;
        owner[to] = owner[at]!;
      }
    }
  }
  return owner;
}

interface RawCut extends Omit<Cut, 'a' | 'b'> {
  a: number;
  b: number;
}

function cutOnce(traps: readonly Trapezoid[], area: number, rng: Rng): Shattered {
  const seeds = scatterSeeds(traps, Math.round(13 + area * 0.75), rng);
  const polygons: Polygon[] = [];

  const bisector = (from: number, to: number): [number, number, number] => {
    const [s, q] = [seeds[from]!, seeds[to]!];
    const l = s.distanceTo(q);
    return [(q.x - s.x) / l, (q.y - s.y) / l, (q.lengthSq() - s.lengthSq()) / 2 / l];
  };
  // Cada célula inteira primeiro: depois, um trapézio só precisa ser cortado pelas vizinhas de verdade.
  const cells = seeds.map((_, cell) => {
    const far = 40;
    const [xs, ys] = [[-far, far, far, -far], [-far, -far, far, far]];
    let poly: Polygon | null = { xs, ys, sides: [LEFT, LEFT, LEFT, LEFT], cell, trap: traps[0]!, part: -1 };
    for (let o = 0; o < seeds.length && poly; o++) if (o !== cell) poly = clip(poly, ...bisector(cell, o), o);
    if (!poly) throw new Error('shatter: dois centros no mesmo ponto');
    return {
      near: poly.sides.filter((side) => side >= 0),
      x0: Math.min(...poly.xs),
      x1: Math.max(...poly.xs),
      y0: Math.min(...poly.ys),
      y1: Math.max(...poly.ys),
    };
  });
  for (const trap of traps) {
    const { l0, r0, l1, r1, y0, y1 } = trap;
    const base: Polygon = { xs: [], ys: [], sides: [], cell: 0, trap, part: -1 };
    const corners: [number, number, number][] = [
      [l0, y0, BOTTOM],
      [r0, y0, RIGHT],
      [r1, y1, TOP],
      [l1, y1, LEFT],
    ];
    corners.forEach(([x, y, side], i) => {
      const [nextX, nextY] = corners[(i + 1) % 4]!;
      if (Math.hypot(nextX - x, nextY - y) < EPS) return; // triângulo
      base.xs.push(x);
      base.ys.push(y);
      base.sides.push(side);
    });
    cells.forEach(({ near, x0, x1, y0: low, y1: high }, cell) => {
      if (low > y1 || high < y0 || x0 > Math.max(r0, r1) || x1 < Math.min(l0, l1)) return;
      let poly: Polygon | null = { ...base, cell };
      for (let k = 0; k < near.length && poly; k++) poly = clip(poly, ...bisector(cell, near[k]!), near[k]!);
      if (poly) polygons.push(poly);
    });
  }

  // Uma célula pode atravessar o vão do E ou do U: cada pedaço conexo conta em separado.
  const parent = polygons.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const span = (p: Polygon, side: number): [number, number] | null => {
    const k = p.sides.indexOf(side);
    if (k < 0) return null;
    const a = p.xs[k]!;
    const b = p.xs[(k + 1) % p.xs.length]!;
    return [Math.min(a, b), Math.max(a, b)];
  };
  const floors = new Map<string, { j: number; span: [number, number] }[]>();
  polygons.forEach((q, j) => {
    const bottom = span(q, BOTTOM);
    if (!bottom) return;
    const key = `${q.cell}:${q.trap.y0}`;
    const list = floors.get(key);
    if (list) list.push({ j, span: bottom });
    else floors.set(key, [{ j, span: bottom }]);
  });
  polygons.forEach((p, i) => {
    const top = span(p, TOP);
    if (!top) return;
    for (const { j, span: bottom } of floors.get(`${p.cell}:${p.trap.y1}`) ?? []) {
      if (Math.min(top[1], bottom[1]) - Math.max(top[0], bottom[0]) > 1e-5) parent[find(i)] = find(j);
    }
  });
  const names = new Map<number, number>();
  polygons.forEach((p, i) => {
    const root = find(i);
    if (!names.has(root)) names.set(root, names.size);
    p.part = names.get(root)!;
  });

  const measure = (count: number) => {
    const list = Array.from({ length: count }, () => ({ x: 0, y: 0, area: 0 }));
    for (const p of polygons) {
      const c = list[p.part]!;
      const n = p.xs.length;
      for (let i = 1; i + 1 < n; i++) {
        const x = [p.xs[0]!, p.xs[i]!, p.xs[i + 1]!];
        const y = [p.ys[0]!, p.ys[i]!, p.ys[i + 1]!];
        const a = areaOf(x, y);
        c.x += (a * (x[0]! + x[1]! + x[2]!)) / 3;
        c.y += (a * (y[0]! + y[1]! + y[2]!)) / 3;
        c.area += a;
      }
    }
    for (const c of list) {
      c.x /= c.area;
      c.y /= c.area;
    }
    return list;
  };

  // As faixas picam cada corte em pedacinhos: aqui eles voltam a ser um trecho só.
  const runs = new Map<string, { part: number; from: number; to: number }[]>();
  polygons.forEach((p) => {
    p.sides.forEach((other, k) => {
      if (other < 0) return;
      const j = (k + 1) % p.xs.length;
      const lo = Math.min(p.cell, other);
      const hi = Math.max(p.cell, other);
      const [s, q] = [seeds[lo]!, seeds[hi]!];
      const l = s.distanceTo(q);
      const [tx, ty] = [-(q.y - s.y) / l, (q.x - s.x) / l];
      const a = p.xs[k]! * tx + p.ys[k]! * ty;
      const b = p.xs[j]! * tx + p.ys[j]! * ty;
      const key = `${p.cell}:${other}`;
      if (!runs.has(key)) runs.set(key, []);
      runs.get(key)!.push({ part: p.part, from: Math.min(a, b), to: Math.max(a, b) });
    });
  });
  const joined = (key: string) => {
    const list = (runs.get(key) ?? []).sort((a, b) => a.from - b.from);
    const out: typeof list = [];
    for (const r of list) {
      const last = out[out.length - 1];
      if (last && last.part === r.part && r.from - last.to < 1e-5) last.to = Math.max(last.to, r.to);
      else out.push({ ...r });
    }
    return out;
  };
  const raw: RawCut[] = [];
  for (const key of runs.keys()) {
    const [lo, hi] = key.split(':').map(Number) as [number, number];
    if (lo > hi) continue;
    const [s, q] = [seeds[lo]!, seeds[hi]!];
    const l = s.distanceTo(q);
    const [nx, ny] = [(q.x - s.x) / l, (q.y - s.y) / l];
    const d = ((q.x + s.x) * nx + (q.y + s.y) * ny) / 2;
    const others = joined(`${hi}:${lo}`);
    for (const r of joined(key)) {
      for (const o of others) {
        const from = Math.max(r.from, o.from);
        const to = Math.min(r.to, o.to);
        if (to - from < 1e-5) continue;
        raw.push({
          a: r.part,
          b: o.part,
          ax: nx * d - ny * from,
          ay: ny * d + nx * from,
          bx: nx * d - ny * to,
          by: ny * d + nx * to,
          nx,
          ny,
        });
      }
    }
  }

  const wanted = Math.min(MAX_SHARDS, Math.max(MIN_SHARDS, Math.round(area / 4.6 + rng.range(0.6, 2.4))));
  const owner = group(measure(names.size), raw, wanted, rng);
  for (const p of polygons) p.part = owner[p.part]!;
  const cuts = raw
    .map((c) => ({ ...c, a: owner[c.a]!, b: owner[c.b]! }))
    .filter((c) => c.a !== c.b);

  const shards = measure(Math.max(...owner) + 1).map((c) => ({ ...c, radius: 0 }));
  const box = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
  for (const p of polygons) {
    const shard = shards[p.part]!;
    p.xs.forEach((x, k) => {
      const y = p.ys[k]!;
      shard.radius = Math.max(shard.radius, Math.hypot(x - shard.x, y - shard.y));
      box.minX = Math.min(box.minX, x);
      box.maxX = Math.max(box.maxX, x);
      box.minY = Math.min(box.minY, y);
      box.maxY = Math.max(box.maxY, y);
    });
  }
  return { shards, polygons, cuts, ...box };
}

export interface Sliced {
  traps: Trapezoid[];
  area: number;
}

/** A parte do trabalho que letras repetidas aproveitam. */
export function sliceGlyph(contours: readonly Vector2[][]): Sliced {
  const traps = slice(readEdges(contours));
  return { traps, area: traps.reduce((sum, t) => sum + ((t.r0 - t.l0 + t.r1 - t.l1) / 2) * (t.y1 - t.y0), 0) };
}

/** Corta a letra em 5 a 9 cacos. Entre algumas tentativas, fica com a que tem o menor caco maior. */
export function shatter({ traps, area }: Sliced, rng: Rng): Shattered {
  let best: Shattered | null = null;
  let score = -1;
  for (let i = 0; i < 5; i++) {
    const made = cutOnce(traps, area, rng);
    const smallest = Math.min(...made.shards.map((s) => s.area)) / area;
    const fits = made.shards.length >= MIN_SHARDS && made.shards.length <= MAX_SHARDS;
    if (fits && smallest > score) [best, score] = [made, smallest];
    if (score > 0.05) break;
  }
  if (!best) throw new Error('shatter: nenhum corte com a quantidade certa de cacos');
  return best;
}

// Mapa de distâncias: um quadro por letra, com a distância até a quebra (R) e até o contorno (G).
export const ATLAS = { columns: 4, rows: 4, width: 8, height: 9.2, x: -4, y: -1.7, texels: 10 } as const;

function drawAtlas(letters: readonly Shattered[], outlines: readonly number[][]): DataTexture {
  const w = Math.round(ATLAS.width * ATLAS.texels);
  const h = Math.round(ATLAS.height * ATLAS.texels);
  const stride = w * ATLAS.columns;
  const data = new Uint8Array(stride * h * ATLAS.rows * 2).fill(255);
  const draw = (letter: number, channel: number, ax: number, ay: number, bx: number, by: number) => {
    const reach = channel === 0 ? 1 : 0.3;
    const ox = (letter % ATLAS.columns) * w;
    const oy = Math.floor(letter / ATLAS.columns) * h;
    const toCol = (x: number) => (x - ATLAS.x) * ATLAS.texels - 0.5;
    const toRow = (y: number) => (y - ATLAS.y) * ATLAS.texels - 0.5;
    const c0 = Math.max(0, Math.floor(toCol(Math.min(ax, bx) - reach)));
    const c1 = Math.min(w - 1, Math.ceil(toCol(Math.max(ax, bx) + reach)));
    const r0 = Math.max(0, Math.floor(toRow(Math.min(ay, by) - reach)));
    const r1 = Math.min(h - 1, Math.ceil(toRow(Math.max(ay, by) + reach)));
    const dx = bx - ax;
    const dy = by - ay;
    const l2 = dx * dx + dy * dy || 1;
    for (let r = r0; r <= r1; r++) {
      const y = ATLAS.y + (r + 0.5) / ATLAS.texels;
      for (let c = c0; c <= c1; c++) {
        const x = ATLAS.x + (c + 0.5) / ATLAS.texels;
        const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / l2));
        const ex = ax + dx * t - x;
        const ey = ay + dy * t - y;
        const d2 = ex * ex + ey * ey;
        if (d2 >= reach * reach) continue;
        const value = Math.round(Math.sqrt(d2) * 255);
        const at = ((oy + r) * stride + ox + c) * 2 + channel;
        if (value < data[at]!) data[at] = value;
      }
    }
  };
  letters.forEach((letter, i) => {
    for (const c of letter.cuts) draw(i, 0, c.ax, c.ay, c.bx, c.by);
    const o = outlines[i]!;
    for (let k = 0; k < o.length; k += 4) draw(i, 1, o[k]!, o[k + 1]!, o[k + 2]!, o[k + 3]!);
  });
  const texture = new DataTexture(data, stride, h * ATLAS.rows, RGFormat, UnsignedByteType);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/** Ruído de valor suave, só para o relevo das quebras. */
function bump(x: number, y: number, z: number): number {
  return (
    Math.sin(x * 3.1 + z * 2.3) * Math.sin(y * 2.7 - z * 3.7 + 1.3) +
    0.5 * Math.sin(x * 6.7 - y * 5.3 + z * 7.1)
  );
}

/** O que cada face é, para o shader. */
export const FACE = 0;
export const SIDE = 1;
export const BREAK = 2;

/**
 * Uma geometria só para todas as letras. Cada vértice traz `meta` (caco, tipo de face, letra),
 * e a posição fica no espaço da letra na escala 1.
 */
export function buildGeometry(letters: readonly Shattered[]): { geometry: BufferGeometry; atlas: DataTexture } {
  const position: number[] = [];
  const normal: number[] = [];
  const meta: number[] = [];
  const index: number[] = [];
  const outlines: number[][] = [];
  const half = DEPTH / 2;
  let firstShard = 0;

  const vertex = (x: number, y: number, z: number, nx: number, ny: number, nz: number, shard: number, kind: number, letter: number) => {
    position.push(x, y, z);
    normal.push(nx * 127, ny * 127, nz * 127, 0);
    meta.push(shard, kind, letter, 0);
    return position.length / 3 - 1;
  };

  letters.forEach((letter, which) => {
    const outline: number[] = [];
    outlines.push(outline);

    // Todo ponto que cai no meio de um lado vira vértice dele. Sem isso, sobram frestas de um pixel.
    const px: number[] = [];
    const py: number[] = [];
    const known = new Map<number, number>();
    const keyOf = (cx: number, cy: number) => (cx + 2e5) * 4e5 + cy + 2e5;
    // Pontos em quadrados de meia unidade, para cada lado só olhar os que estão por perto.
    const squares = new Map<number, number[]>();
    const register = (x: number, y: number): number => {
      const cx = Math.round(x * 1e4);
      const cy = Math.round(y * 1e4);
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          const hit = known.get(keyOf(cx + i, cy + j));
          if (hit !== undefined) return hit;
        }
      }
      known.set(keyOf(cx, cy), px.length);
      const square = Math.floor(x * 2) * 1000 + Math.floor(y * 2);
      const list = squares.get(square);
      if (list) list.push(px.length);
      else squares.set(square, [px.length]);
      px.push(x);
      py.push(y);
      return px.length - 1;
    };
    const between = (a: number, b: number): number[] => {
      const dx = px[b]! - px[a]!;
      const dy = py[b]! - py[a]!;
      const l = Math.hypot(dx, dy);
      const found: { t: number; id: number }[] = [];
      const cell = (n: number) => Math.floor(n * 2);
      const slack = 1e-3;
      for (let sx = cell(Math.min(px[a]!, px[b]!) - slack); sx <= cell(Math.max(px[a]!, px[b]!) + slack); sx++) {
        for (let sy = cell(Math.min(py[a]!, py[b]!) - slack); sy <= cell(Math.max(py[a]!, py[b]!) + slack); sy++) {
          for (const k of squares.get(sx * 1000 + sy) ?? []) {
            if (k === a || k === b) continue;
            const ex = px[k]! - px[a]!;
            const ey = py[k]! - py[a]!;
            const t = (ex * dx + ey * dy) / l;
            if (t > 1e-4 && t < l - 1e-4 && Math.abs(ex * dy - ey * dx) / l < 2e-4) found.push({ t, id: k });
          }
        }
      }
      return found.sort((p, q) => p.t - q.t).map((f) => f.id);
    };

    const rings = letter.polygons.map((p) => p.xs.map((x, k) => register(x, p.ys[k]!)));
    const ends = letter.cuts.map((c) => {
      const a = register(c.ax, c.ay);
      const b = register(c.bx, c.by);
      const parts = Math.max(1, Math.round(Math.hypot(c.bx - c.ax, c.by - c.ay) / 0.5));
      for (let k = 1; k < parts; k++) {
        register(c.ax + ((c.bx - c.ax) * k) / parts, c.ay + ((c.by - c.ay) * k) / parts);
      }
      return [a, b] as const;
    });

    letter.polygons.forEach((p, i) => {
      const shard = firstShard + p.part;
      const ring = rings[i]!;
      const loop: number[] = [];
      const n = ring.length;
      let cx = 0;
      let cy = 0;
      for (let k = 0; k < n; k++) {
        const a = ring[k]!;
        const b = ring[(k + 1) % n]!;
        cx += px[a]! / n;
        cy += py[a]! / n;
        if (a === b) continue;
        const chain = [a, ...between(a, b), b];
        loop.push(...chain.slice(0, -1));

        const side = p.sides[k]!;
        if (side >= 0) continue;
        const edge = side === LEFT ? p.trap.left : side === RIGHT ? p.trap.right : null;
        const open = side === BOTTOM ? p.trap.openBottom : p.trap.openTop;
        for (let s = 0; s + 1 < chain.length; s++) {
          const [ax, ay] = [px[chain[s]!]!, py[chain[s]!]!];
          const [bx, by] = [px[chain[s + 1]!]!, py[chain[s + 1]!]!];
          const mid = (ax + bx) / 2;
          if (!edge && !open.some(([from, to]) => mid > from && mid < to)) continue;
          outline.push(ax, ay, bx, by);
          const l = Math.hypot(bx - ax, by - ay);
          const flat: [number, number] = [(by - ay) / l, (ax - bx) / l];
          const smooth = (y: number): [number, number] => {
            if (!edge) return flat;
            const t = (y - edge.ay) / (edge.by - edge.ay);
            const nx = edge.nax + (edge.nbx - edge.nax) * t;
            const ny = edge.nay + (edge.nby - edge.nay) * t;
            const sign = (nx * flat[0] + ny * flat[1] < 0 ? -1 : 1) / Math.hypot(nx, ny);
            return [nx * sign, ny * sign];
          };
          const [na, nb] = [smooth(ay), smooth(by)];
          const v0 = vertex(ax, ay, half, na[0], na[1], 0, shard, SIDE, which);
          vertex(ax, ay, -half, na[0], na[1], 0, shard, SIDE, which);
          vertex(bx, by, -half, nb[0], nb[1], 0, shard, SIDE, which);
          vertex(bx, by, half, nb[0], nb[1], 0, shard, SIDE, which);
          index.push(v0, v0 + 1, v0 + 2, v0, v0 + 2, v0 + 3);
        }
      }
      for (const face of [1, -1]) {
        const center = vertex(cx, cy, half * face, 0, 0, face, shard, FACE, which);
        for (const id of loop) vertex(px[id]!, py[id]!, half * face, 0, 0, face, shard, FACE, which);
        for (let k = 0; k < loop.length; k++) {
          const a = center + 1 + k;
          const b = center + 1 + ((k + 1) % loop.length);
          if (face > 0) index.push(center, a, b);
          else index.push(center, b, a);
        }
      }
    });

    // Quebras: o mesmo relevo dos dois lados, então um caco entra no outro sem sobra.
    const rows = 3;
    letter.cuts.forEach((c, i) => {
      const [a, b] = ends[i]!;
      if (a === b) return;
      const chain = [a, ...between(a, b), b];
      const l = Math.hypot(c.bx - c.ax, c.by - c.ay);
      const point = (col: number, row: number): [number, number, number] => {
        const x = px[chain[col]!]!;
        const y = py[chain[col]!]!;
        const v = row / rows;
        const t = Math.hypot(x - c.ax, y - c.ay) / l;
        // Zero nas bordas: ali o relevo apareceria na face ou no contorno.
        const inside = Math.sin(Math.PI * v) * Math.min(1, 5 * t * (1 - t)) * Math.min(1, l);
        const z = half - v * DEPTH;
        const push = 0.16 * inside * bump(x, y, z);
        return [x + c.nx * push, y + c.ny * push, z];
      };
      for (let col = 0; col + 1 < chain.length; col++) {
        for (let row = 0; row < rows; row++) {
          const [p, q, r, s] = [point(col, row), point(col, row + 1), point(col + 1, row + 1), point(col + 1, row)];
          const flip = (col + row) % 2 === 0;
          for (const tri of flip ? [[p, q, r], [p, r, s]] : [[p, q, s], [q, r, s]]) {
            const [u, v, w] = tri as [typeof p, typeof p, typeof p];
            const [e1x, e1y, e1z] = [v[0] - u[0], v[1] - u[1], v[2] - u[2]];
            const [e2x, e2y, e2z] = [w[0] - u[0], w[1] - u[1], w[2] - u[2]];
            let nx = e1y * e2z - e1z * e2y;
            let ny = e1z * e2x - e1x * e2z;
            let nz = e1x * e2y - e1y * e2x;
            const size = Math.hypot(nx, ny, nz) || 1;
            nx /= size;
            ny /= size;
            nz /= size;
            const outward = nx * c.nx + ny * c.ny > 0;
            for (const [part, sign] of [[c.a, 1], [c.b, -1]] as const) {
              const keep = outward === (sign > 0);
              const k = keep ? 1 : -1;
              const first = vertex(...u, nx * k, ny * k, nz * k, firstShard + part, BREAK, which);
              vertex(...v, nx * k, ny * k, nz * k, firstShard + part, BREAK, which);
              vertex(...w, nx * k, ny * k, nz * k, firstShard + part, BREAK, which);
              if (keep) index.push(first, first + 1, first + 2);
              else index.push(first, first + 2, first + 1);
            }
          }
        }
      }
    });
    firstShard += letter.shards.length;
  });

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Int8Array(normal), 4, true));
  geometry.setAttribute('meta', new BufferAttribute(new Uint8Array(meta), 4));
  geometry.setIndex(new BufferAttribute(new Uint32Array(index), 1));
  return { geometry, atlas: drawAtlas(letters, outlines) };
}
