// Quebra uma letra em cacos que se encaixam e monta a geometria deles.
//
// O contorno do R na fonte cruza a si mesmo, e a triangulação comum erra nele. Por isso a face é
// fatiada em trapézios pela regra "nonzero", que é a mesma do desenho da fonte, e só depois cortada.
import { BufferAttribute, BufferGeometry, InstancedBufferAttribute, InstancedBufferGeometry, ShapeUtils, Vector2 } from 'three';
import type { Font } from 'three/addons/loaders/FontLoader.js';
import type { Rng } from '../../core/contract';
import { lineQuad } from '../lines';

/** Altura da maiúscula na escala 1, conforme a convenção do `layout`. */
export const CAP_HEIGHT = 7;
export const DEPTH = 1.7;
export const MIN_SHARDS = 5;
export const MAX_SHARDS = 9;

const CAP_UNITS = 1010;
const CURVE_STEPS = 6;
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
}

interface Trapezoid {
  /** Faixa em que está, de baixo para cima. */
  band: number;
  y0: number;
  y1: number;
  l0: number;
  r0: number;
  l1: number;
  r1: number;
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
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/** Fica o lado de `nx * x + ny * y <= d`. Do outro está a célula `side`. */
interface Plane {
  nx: number;
  ny: number;
  d: number;
  side: number;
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
    points.forEach((a, i) => {
      const b = points[(i + 1) % points.length]!;
      edges.push({ ax: a.x, ay: a.y, bx: b.x, by: b.y, up: b.y > a.y });
    });
  }
  return edges;
}

const xAt = (e: Edge, y: number): number => e.ax + ((e.bx - e.ax) * (y - e.ay)) / (e.by - e.ay);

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

  const traps: Trapezoid[] = [];
  for (let k = 0; k + 1 < levels.length; k++) {
    const y0 = levels[k]!;
    const y1 = levels[k + 1]!;
    const mid = (y0 + y1) / 2;
    const crossing = edges
      .filter((e) => Math.min(e.ay, e.by) < mid && Math.max(e.ay, e.by) > mid)
      .map((e) => ({ e, x: xAt(e, mid) }))
      .sort((a, b) => a.x - b.x);
    let winding = 0;
    let left: Edge | null = null;
    for (const { e } of crossing) {
      const before = winding;
      winding += e.up ? 1 : -1;
      if (before === 0) left = e;
      else if (winding === 0 && left) {
        traps.push({ band: k, y0, y1, l0: xAt(left, y0), r0: xAt(e, y0), l1: xAt(left, y1), r1: xAt(e, y1) });
      }
    }
  }
  return traps;
}

function clip(poly: Polygon, { nx, ny, d, side }: Plane): Polygon | null {
  let whole = true;
  for (let i = 0; i < poly.xs.length && whole; i++) whole = poly.xs[i]! * nx + poly.ys[i]! * ny <= d;
  if (whole) return poly;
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
  let x = 0;
  let y = 0;
  const sample = () => {
    let pick = rng.next() * total;
    let k = 0;
    while (k < traps.length - 1 && pick > areas[k]!) pick -= areas[k++]!;
    const t = traps[k]!;
    const v = rng.next();
    const l = t.l0 + (t.l1 - t.l0) * v;
    const r = t.r0 + (t.r1 - t.r0) * v;
    x = l + (r - l) * rng.next();
    y = t.y0 + (t.y1 - t.y0) * v;
  };
  sample();
  const seeds = [new Vector2(x, y)];
  while (seeds.length < count) {
    const best = new Vector2();
    let far = -1;
    sample();
    for (let i = 0; i < 7; i++) {
      sample();
      let near = Infinity;
      for (const s of seeds) near = Math.min(near, (s.x - x) ** 2 + (s.y - y) ** 2);
      if (near <= far) continue;
      far = near;
      best.set(x, y);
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
      let near = Infinity;
      for (const r of roots) near = Math.min(near, (centers[r]!.x - c.x) ** 2 + (centers[r]!.y - c.y) ** 2);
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

function cutOnce(traps: readonly Trapezoid[], area: number, rng: Rng): Shattered {
  const seeds = scatterSeeds(traps, Math.round(13 + area * 0.75), rng);
  const polygons: Polygon[] = [];

  const bisector = (from: number, to: number): Plane => {
    const [s, q] = [seeds[from]!, seeds[to]!];
    const l = s.distanceTo(q);
    return { nx: (q.x - s.x) / l, ny: (q.y - s.y) / l, d: (q.lengthSq() - s.lengthSq()) / 2 / l, side: to };
  };
  // Cada célula inteira primeiro: depois, um trapézio só precisa ser cortado pelas vizinhas de verdade.
  const cells = seeds.map((_, cell) => {
    const far = 40;
    const [xs, ys] = [[-far, far, far, -far], [-far, -far, far, far]];
    let poly: Polygon | null = { xs, ys, sides: [LEFT, LEFT, LEFT, LEFT], cell, trap: traps[0]!, part: -1 };
    // Das mais próximas para as mais distantes: passado o dobro do maior canto, nenhuma outra corta a célula.
    const { x: sx, y: sy } = seeds[cell]!;
    const away = seeds.map((s) => (s.x - sx) ** 2 + (s.y - sy) ** 2);
    const order = seeds.map((_, o) => o).filter((o) => o !== cell).sort((a, b) => away[a]! - away[b]!);
    for (const o of order) {
      if (!poly) break;
      let reach = 0;
      for (let k = 0; k < poly.xs.length; k++) reach = Math.max(reach, (poly.xs[k]! - sx) ** 2 + (poly.ys[k]! - sy) ** 2);
      if (away[o]! > reach * 4) break;
      poly = clip(poly, bisector(cell, o));
    }
    if (!poly) throw new Error('shatter: dois centros no mesmo ponto');
    return {
      near: poly.sides.filter((side) => side >= 0).map((side) => bisector(cell, side)),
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
      for (let k = 0; k < near.length && poly; k++) poly = clip(poly, near[k]!);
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
  const floors = new Map<number, { j: number; span: [number, number] }[]>();
  polygons.forEach((q, j) => {
    const bottom = span(q, BOTTOM);
    if (!bottom) return;
    const key = q.cell * 1e3 + q.trap.band;
    const list = floors.get(key);
    if (list) list.push({ j, span: bottom });
    else floors.set(key, [{ j, span: bottom }]);
  });
  polygons.forEach((p, i) => {
    const top = span(p, TOP);
    if (!top) return;
    for (const { j, span: bottom } of floors.get(p.cell * 1e3 + p.trap.band + 1) ?? []) {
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
        const [x0, y0, x1, y1, x2, y2] = [p.xs[0]!, p.ys[0]!, p.xs[i]!, p.ys[i]!, p.xs[i + 1]!, p.ys[i + 1]!];
        const a = ((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0)) / 2;
        c.x += (a * (x0 + x1 + x2)) / 3;
        c.y += (a * (y0 + y1 + y2)) / 3;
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
  const runs = new Map<number, { part: number; from: number; to: number }[]>();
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
      const key = p.cell * 1e3 + other;
      if (!runs.has(key)) runs.set(key, []);
      runs.get(key)!.push({ part: p.part, from: Math.min(a, b), to: Math.max(a, b) });
    });
  });
  const joined = (key: number) => {
    const list = (runs.get(key) ?? []).sort((a, b) => a.from - b.from);
    const out: typeof list = [];
    for (const r of list) {
      const last = out[out.length - 1];
      if (last && last.part === r.part && r.from - last.to < 1e-5) last.to = Math.max(last.to, r.to);
      else out.push({ ...r });
    }
    return out;
  };
  /** Lascas vizinhas: as que dividem um trecho de corte. */
  const links: { a: number; b: number }[] = [];
  for (const key of runs.keys()) {
    const [lo, hi] = [Math.floor(key / 1e3), key % 1e3];
    if (lo > hi) continue;
    const others = joined(hi * 1e3 + lo);
    for (const r of joined(key)) {
      for (const o of others) if (Math.min(r.to, o.to) - Math.max(r.from, o.from) >= 1e-5) links.push({ a: r.part, b: o.part });
    }
  }

  const wanted = Math.min(MAX_SHARDS, Math.max(MIN_SHARDS, Math.round(area / 4.6 + rng.range(0.6, 2.4))));
  const owner = group(measure(names.size), links, wanted, rng);
  for (const p of polygons) p.part = owner[p.part]!;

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
  return { shards, polygons, ...box };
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

/** O que cada face é, para o shader. */
export const FACE = 0;
export const SIDE = 1;
export const BREAK = 2;
export const BACK = 3;

/** O que cada linha é. As de quebra somem quando os cacos dos dois lados se encaixam. */
export const RIM = 0;
export const RIM_BACK = 1;
export const CORNER = 2;
/** Lateral de uma curva: só aparece onde ela vira de costas para quem olha. */
export const CURVE = 3;
export const CUT = 4;
export const CUT_BACK = 5;
export const CUT_CORNER = 6;

/** Mais que isto entre dois trechos do contorno é quina, e não curva. Cosseno do ângulo. */
const SHARP = 0.86;
/** Menos que isto, os dois trechos são a mesma reta. */
const STRAIGHT = 0.995;
/** Desvio, em unidades da letra, a partir do qual um ponto faz parte do desenho. */
const BEND = 1.5e-3;

interface Loop {
  shard: number;
  ids: number[];
}

/** Os cacos de uma letra só pelo contorno: pontos em comum e, para cada caco, as voltas que o fecham. */
function outline(letter: Shattered): { xs: number[]; ys: number[]; loops: Loop[]; owner: Map<number, number> } {
  const xs: number[] = [];
  const ys: number[] = [];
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
    known.set(keyOf(cx, cy), xs.length);
    const square = Math.floor(x * 2) * 1000 + Math.floor(y * 2);
    const list = squares.get(square);
    if (list) list.push(xs.length);
    else squares.set(square, [xs.length]);
    xs.push(x);
    ys.push(y);
    return xs.length - 1;
  };
  /** Todo ponto que cai no meio de um lado vira ponta dele: só assim os lados de dois vizinhos se anulam. */
  const between = (a: number, b: number): number[] => {
    const dx = xs[b]! - xs[a]!;
    const dy = ys[b]! - ys[a]!;
    const l = Math.hypot(dx, dy);
    const found: { t: number; id: number }[] = [];
    const slack = 1e-3;
    const [x0, x1] = [Math.floor((Math.min(xs[a]!, xs[b]!) - slack) * 2), Math.floor((Math.max(xs[a]!, xs[b]!) + slack) * 2)];
    const [y0, y1] = [Math.floor((Math.min(ys[a]!, ys[b]!) - slack) * 2), Math.floor((Math.max(ys[a]!, ys[b]!) + slack) * 2)];
    for (let sx = x0; sx <= x1; sx++) {
      for (let sy = y0; sy <= y1; sy++) {
        const list = squares.get(sx * 1000 + sy);
        if (!list) continue;
        for (const k of list) {
          if (k === a || k === b) continue;
          const ex = xs[k]! - xs[a]!;
          const ey = ys[k]! - ys[a]!;
          const t = (ex * dx + ey * dy) / l;
          if (t > 1e-4 && t < l - 1e-4 && Math.abs(ex * dy - ey * dx) / l < 2e-4) found.push({ t, id: k });
        }
      }
    }
    return found.length > 1 ? found.sort((p, q) => p.t - q.t).map((f) => f.id) : found.map((f) => f.id);
  };

  const rings = letter.polygons.map((p) => p.xs.map((x, k) => register(x, p.ys[k]!)));
  const size = xs.length;
  /** Saídas de cada ponto, por caco, com ele à esquerda. O que vai e volta fica dentro do caco, e se anula. */
  const next = Array.from(letter.shards, () => new Map<number, number[]>());
  letter.polygons.forEach(({ part }, i) => {
    const exits = next[part]!;
    const ring = rings[i]!;
    for (let k = 0; k < ring.length; k++) {
      const end = ring[(k + 1) % ring.length]!;
      let from = ring[k]!;
      if (from === end) continue;
      for (const to of [...between(from, end), end]) {
        const back = exits.get(to);
        const at = back ? back.indexOf(from) : -1;
        if (at >= 0) back!.splice(at, 1);
        else if (exits.has(from)) exits.get(from)!.push(to);
        else exits.set(from, [to]);
        from = to;
      }
    }
  });

  const loops: Loop[] = [];
  next.forEach((exits, shard) => {
    for (const [first, list] of exits) {
      while (list.length) {
        const ids = [first];
        let before = first;
        let at = list.pop()!;
        while (at !== first) {
          ids.push(at);
          const ways = exits.get(at);
          if (!ways?.length) throw new Error('shatter: contorno aberto');
          let pick = 0;
          if (ways.length > 1) {
            // Duas pontas do caco se tocam: segue rente à borda, para a volta não cruzar a si mesma.
            const back = Math.atan2(ys[before]! - ys[at]!, xs[before]! - xs[at]!);
            let least = Infinity;
            ways.forEach((to, k) => {
              const turn = (back - Math.atan2(ys[to]! - ys[at]!, xs[to]! - xs[at]!) + 4 * Math.PI) % (2 * Math.PI);
              if (turn < least) [least, pick] = [turn, k];
            });
          }
          before = at;
          at = ways.splice(pick, 1)[0]!;
        }
        loops.push({ shard, ids });
      }
    }
  });

  // Fica só quem dobra a linha de algum caco. Nos vizinhos dele o ponto também fica, senão sobraria uma fresta.
  const keep = new Uint8Array(size);
  for (const { ids } of loops) {
    const n = ids.length;
    let start = 0;
    for (let k = 1; k < n; k++) if (xs[ids[k]!]! < xs[ids[start]!]! || (xs[ids[k]!]! === xs[ids[start]!]! && ys[ids[k]!]! < ys[ids[start]!]!)) start = k;
    let last = ids[start]!;
    keep[last] = 1;
    for (let k = 1; k < n; k++) {
      const at = ids[(start + k) % n]!;
      const to = ids[(start + k + 1) % n]!;
      const [dx, dy] = [xs[to]! - xs[last]!, ys[to]! - ys[last]!];
      const [ex, ey] = [xs[at]! - xs[last]!, ys[at]! - ys[last]!];
      const off = Math.abs(ex * dy - ey * dx) / Math.max(Math.hypot(dx, dy), 1e-9);
      if (off < BEND && ex * dx + ey * dy >= 0) continue;
      keep[at] = 1;
      last = at;
    }
  }
  const slim = loops.map(({ shard, ids }) => ({ shard, ids: ids.filter((id) => keep[id]) })).filter(({ ids }) => Math.abs(areaOf(ids.map((id) => xs[id]!), ids.map((id) => ys[id]!))) > 1e-3);
  /** Caco que tem cada lado, no sentido em que ele fica à esquerda. */
  const owner = new Map<number, number>();
  for (const { shard, ids } of slim) ids.forEach((a, k) => owner.set(a * size + ids[(k + 1) % ids.length]!, shard));
  return { xs, ys, loops: slim, owner };
}

const holds = (ring: readonly Vector2[], x: number, y: number): boolean => {
  let inside = false;
  ring.forEach((a, k) => {
    const b = ring[(k + 1) % ring.length]!;
    if (a.y > y !== b.y > y && x < a.x + ((b.x - a.x) * (y - a.y)) / (b.y - a.y)) inside = !inside;
  });
  return inside;
};

/**
 * Uma geometria só para todas as letras: `body` são as faces e `edges`, as arestas de verdade.
 * As posições ficam no espaço da letra na escala 1, e cada vértice diz de que caco é.
 */
export function buildGeometry(letters: readonly Shattered[]): { body: BufferGeometry; edges: InstancedBufferGeometry } {
  const position: number[] = [];
  /** Caco e tipo da face. */
  const meta: number[] = [];
  const index: number[] = [];
  const from: number[] = [];
  const to: number[] = [];
  /** Caco, caco vizinho, tipo da linha e pontas que avançam para fechar a quina. */
  const edge: number[] = [];
  /** Para que lado olham as duas faces que se encontram na linha. */
  const flank: number[] = [];
  const half = DEPTH / 2;
  let first = 0;

  const vertex = (x: number, y: number, z: number, shard: number, kind: number) => {
    position.push(x, y, z);
    meta.push(shard, kind, 0, 0);
    return position.length / 3 - 1;
  };

  for (const letter of letters) {
    const { xs, ys, loops, owner } = outline(letter);
    const size = xs.length;
    const inside: { outers: number[][]; holes: number[][] }[] = letter.shards.map(() => ({ outers: [], holes: [] }));
    for (const { shard, ids } of loops) {
      const solid = areaOf(ids.map((id) => xs[id]!), ids.map((id) => ys[id]!)) > 0;
      inside[shard]![solid ? 'outers' : 'holes'].push(ids);

      const me = first + shard;
      const sides = ids.map((a, k) => {
        const b = ids[(k + 1) % ids.length]!;
        const other = owner.get(b * size + a);
        const l = Math.hypot(xs[b]! - xs[a]!, ys[b]! - ys[a]!);
        return { a, b, other: other === undefined ? -1 : first + other, dx: (xs[b]! - xs[a]!) / l, dy: (ys[b]! - ys[a]!) / l };
      });
      sides.forEach((side, k) => {
        const { a, b, other, dx, dy } = side;
        const before = sides[(k + sides.length - 1) % sides.length]!;
        const after = sides[(k + 1) % sides.length]!;
        const broken = other >= 0;
        const [ax, ay, bx, by] = [xs[a]!, ys[a]!, xs[b]!, ys[b]!];
        const kind = broken ? BREAK : SIDE;
        const v = vertex(ax, ay, half, me, kind);
        vertex(ax, ay, -half, me, kind);
        vertex(bx, by, -half, me, kind);
        vertex(bx, by, half, me, kind);
        index.push(v, v + 1, v + 2, v, v + 2, v + 3);

        const bend = before.dx * dx + before.dy * dy;
        // Uma quina com a quebra se desfaz no encaixe: ali a ponta só avança enquanto o caco está solto.
        const cap = (near: typeof side, turned: boolean) => (!turned ? 0 : near.other >= 0 && !broken ? 2 : 1);
        const caps = cap(before, bend < STRAIGHT) + 3 * cap(after, after.dx * dx + after.dy * dy < STRAIGHT);
        for (const [z, line] of [[half, broken ? CUT : RIM], [-half, broken ? CUT_BACK : RIM_BACK]] as const) {
          from.push(ax, ay, z);
          to.push(bx, by, z);
          edge.push(me, broken ? other : me, line, caps);
          flank.push(0, 0, 0, 0);
        }
        // Do contorno para a quebra a linha é da quebra: com a letra inteira, ali não há quina nenhuma.
        if (bend > STRAIGHT) return;
        const cut = broken ? other : before.other;
        from.push(ax, ay, half);
        to.push(ax, ay, -half);
        edge.push(me, cut >= 0 ? cut : me, cut >= 0 ? CUT_CORNER : bend < SHARP ? CORNER : CURVE, 0);
        flank.push(before.dy * 127, -before.dx * 127, dy * 127, -dx * 127);
      });
    }

    // Um tico fora do lugar, só para triangular: pontos alinhados seriam descartados, e abririam uma fresta.
    const nudge = (id: number) => new Vector2(xs[id]! + 1e-7 * ((id * 7919) % 13), ys[id]! + 1e-7 * ((id * 104729) % 17));
    inside.forEach(({ outers, holes }, shard) => {
      // Um caco pode ser duas partes que só se tocam numa ponta.
      for (const outer of outers) {
        const shape = outer.map(nudge);
        const own = outers.length === 1 ? holes : holes.filter((hole) => holds(shape, xs[hole[0]!]!, ys[hole[0]!]!));
        const triangles = ShapeUtils.triangulateShape(shape, own.map((hole) => hole.map(nudge)));
        const ids = [outer, ...own].flat();
        const front = position.length / 3;
        for (const id of ids) vertex(xs[id]!, ys[id]!, half, first + shard, FACE);
        const back = position.length / 3;
        for (const id of ids) vertex(xs[id]!, ys[id]!, -half, first + shard, BACK);
        for (const [a, b, c] of triangles as [number, number, number][]) {
          index.push(front + a, front + b, front + c, back + a, back + c, back + b);
        }
      }
    });
    first += letter.shards.length;
  }

  const body = new BufferGeometry();
  body.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  body.setAttribute('meta', new BufferAttribute(new Uint8Array(meta), 4));
  body.setIndex(new BufferAttribute(new Uint32Array(index), 1));

  const quad = lineQuad();
  const edges = new InstancedBufferGeometry();
  edges.index = quad.index;
  edges.setAttribute('position', quad.getAttribute('position'));
  edges.setAttribute('aFrom', new InstancedBufferAttribute(new Float32Array(from), 3));
  edges.setAttribute('aTo', new InstancedBufferAttribute(new Float32Array(to), 3));
  edges.setAttribute('aEdge', new InstancedBufferAttribute(new Uint8Array(edge), 4));
  edges.setAttribute('aFlank', new InstancedBufferAttribute(new Int8Array(flank), 4, true));
  edges.instanceCount = from.length / 3;
  return { body, edges };
}
