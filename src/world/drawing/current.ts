// O desenho da pessoa como correnteza (#517, #514): um feixe de linhas que corre no sentido do traço,
// com pulsos de luz que levam a música por ele.
import {
  BufferAttribute,
  DataTexture,
  DoubleSide,
  FloatType,
  Group,
  InstancedBufferGeometry,
  Mesh,
  type PerspectiveCamera,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import { BOUNDS, type CreateDrawing, type GesturePoint, type Space } from '../../core/contract';
import { disposeTree } from '../../core/dispose';
import { keepWidth, LINE_FRAGMENT, lineUniforms, RAMP } from '../lines';
import { isFramed } from '../view';

type Layout = Space['layout'];

export const MAX_STROKES = 8;
/** Dois lugares a mais: o traço que sai ainda está sumindo quando o novo começa. */
const SLOTS = MAX_STROKES + 2;
/** Linhas de cada traço. As últimas ficam para a ponta, que ainda segue o dedo. */
const ROWS = 448;
const TIP = 32;
const LIMIT = ROWS - TIP;
const MIN_SPACING = 0.75;
/** Mais que isto e a faixa cortaria as ondas curtas. Daí em diante, o começo do traço se desfaz. */
const MAX_SPACING = 6;
const MIN_LENGTH = 7;
const STUB = 9;
/** Linhas do feixe, do meio (0) às bordas (-1 e 1). */
const LINES = [-1, -0.5, 0, 0.5, 1] as const;
/** As duas metades do leito, um pouco mais largo que as linhas. */
const BED = [[-1.3, 0], [0, 1.3]] as const;

/** Passado da música que escorre pelo traço. */
const HISTORY = 128;
const HISTORY_RATE = 30;
/** Volta exata de todos os pulsos, para o tempo não perder precisão nem dar salto. */
const WRAP = 65536;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const smoothstep = (a: number, b: number, n: number): number => {
  const t = clamp((n - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// O traço

/** `lift` é a altura acima do mar; onde `sky` é 1, a altura do mar já não conta. */
export interface Node {
  x: number;
  lift: number;
  z: number;
  sky: number;
  /** Altura na tela quando foi desenhado, de 0 a 1. */
  tone: number;
}

/** Início de cada linha de texels em `shape`. */
const PLANE = ROWS * 4;
const TANGENT = PLANE;
const MEASURE = PLANE * 2;
export const SHAPE_SIZE = PLANE * 3;

export interface Path {
  /** x, lift, z, sky | tangente, tone | distância percorrida, largura, lado do feixe em dois números. */
  readonly shape: Float32Array;
  /** Linhas em uso, com a ponta. */
  readonly count: number;
  readonly spacing: number;
  /** Distância percorrida na primeira linha: cresce quando o começo se desfaz. */
  readonly start: number;
  readonly length: number;
  /** Primeira linha que mudou desde o último `settle`. */
  readonly stale: number;
  begin(node: Node): void;
  add(node: Node): void;
  finish(): void;
  /** Refaz a ponta, as tangentes e as larguras. */
  settle(eye: Vector3, width: number): void;
}

/** Uma direção em dois números, sem emenda: o octaedro aberto num quadrado. */
const packSide = (shape: Float32Array, at: number, x: number, y: number, z: number): void => {
  const sum = Math.abs(x) + Math.abs(y) + Math.abs(z);
  const [u, v] = [x / sum, z / sum];
  shape[at] = y >= 0 ? u : (1 - Math.abs(v)) * (u >= 0 ? 1 : -1);
  shape[at + 1] = y >= 0 ? v : (1 - Math.abs(u)) * (v >= 0 ? 1 : -1);
};

/**
 * Traço em linhas de distância igual, seja qual for o número de pontos. Ao encher, perde uma linha sim, outra não,
 * e dobra a distância: o que já foi desenhado não muda de lugar.
 */
export function createPath(shape: Float32Array, onShift: (from: number, to: number) => void = () => {}): Path {
  const pen = [0, 0, 0, 0, 0];
  const last = [0, 0, 0, 0, 0];
  const tip = [0, 0, 0, 0, 0];
  const step = [0, 0, 0, 0, 0];
  let fixed = 0;
  let count = 0;
  let spacing = MIN_SPACING;
  let start = 0;
  let travel = 0;
  let stale = 0;
  /** O começo de um traço ainda curto, guardado enquanto o fio provisório está no lugar dele. */
  const kept = new Float32Array(5 * Math.ceil(MIN_LENGTH / MIN_SPACING + 1));
  let stubbed = 0;

  const load = (to: number[], n: Node) => {
    to[0] = n.x;
    to[1] = n.lift;
    to[2] = n.z;
    to[3] = n.sky;
    to[4] = n.tone;
  };
  const write = (row: number, s: number, from: readonly number[]) => {
    const at = row * 4;
    for (let k = 0; k < 4; k++) shape[at + k] = from[k]!;
    shape[TANGENT + at + 3] = from[4]!;
    shape[MEASURE + at] = s;
  };
  const move = (from: number, to: number) => {
    for (let k = 0; k < 4; k++) {
      for (let p = 0; p < 3; p++) shape[p * PLANE + to * 4 + k] = shape[p * PLANE + from * 4 + k]!;
    }
    onShift(from, to);
  };
  const push = (node: readonly number[]) => {
    if (fixed === LIMIT) {
      if (spacing < MAX_SPACING) {
        for (let i = 1; i < LIMIT / 2; i++) move(i * 2, i);
        fixed = LIMIT / 2;
        stale = Math.min(stale, fixed);
        spacing *= 2;
      } else {
        for (let i = 1; i < LIMIT; i++) move(i, i - 1);
        fixed--;
        stale--;
        start += spacing;
      }
    }
    write(fixed, start + fixed * spacing, node);
    fixed++;
  };
  const line = (x: number, lift: number, z: number, sky: number, tone: number) => {
    const from = [pen[0]!, pen[1]!, pen[2]!, pen[3]!, pen[4]!];
    const to = [x, lift, z, sky, tone];
    const distance = Math.hypot(x - from[0]!, lift - from[1]!, z - from[2]!);
    let done = 0;
    while (travel + distance - done >= spacing) {
      done += spacing - travel;
      travel = 0;
      for (let k = 0; k < 5; k++) step[k] = from[k]! + (to[k]! - from[k]!) * (done / distance);
      push(step);
    }
    travel += distance - done;
    for (let k = 0; k < 5; k++) pen[k] = to[k]!;
  };

  return {
    shape,
    get count() {
      return count;
    },
    get spacing() {
      return spacing;
    },
    get start() {
      return start;
    },
    get stale() {
      return stale;
    },
    get length() {
      return count ? shape[MEASURE + (count - 1) * 4]! - start : 0;
    },
    begin(node) {
      fixed = start = travel = stale = stubbed = 0;
      spacing = MIN_SPACING;
      load(pen, node);
      load(last, node);
      load(tip, node);
      push(pen);
    },
    add(node) {
      load(tip, node);
      const far = Math.hypot(tip[0]! - last[0]!, tip[1]! - last[1]!, tip[2]! - last[2]!);
      if (far < 0.4) return;
      // Curva até o meio do trecho, com o ponto anterior de guia: arredonda os cantos do mouse.
      const a = [pen[0]!, pen[1]!, pen[2]!, pen[3]!, pen[4]!];
      const parts = clamp(Math.ceil(far / 2), 1, 24);
      for (let i = 1; i <= parts; i++) {
        const t = i / parts;
        const [p, q, r] = [(1 - t) ** 2, 2 * t * (1 - t), t * t * 0.5];
        for (let k = 0; k < 5; k++) step[k] = a[k]! * p + last[k]! * q + (last[k]! + tip[k]!) * r;
        line(step[0]!, step[1]!, step[2]!, step[3]!, step[4]!);
      }
      load(last, node);
    },
    finish() {
      line(tip[0]!, tip[1]!, tip[2]!, tip[3]!, tip[4]!);
    },
    settle(eye, width) {
      for (let i = 0; i < stubbed; i++) {
        for (let k = 0; k < 5; k++) step[k] = kept[i * 5 + k]!;
        write(i, i * MIN_SPACING, step);
      }
      stubbed = 0;
      const end = (fixed - 1) * 4;
      const rest = Math.hypot(tip[0]! - shape[end]!, tip[1]! - shape[end + 1]!, tip[2]! - shape[end + 2]!);
      if ((fixed - 1) * spacing + rest < MIN_LENGTH) {
        // Um toque só, ou quase: um fio curto deitado ali.
        for (stubbed = 0; stubbed < fixed; stubbed++) {
          for (let k = 0; k < 4; k++) kept[stubbed * 5 + k] = shape[stubbed * 4 + k]!;
          kept[stubbed * 5 + 4] = shape[TANGENT + stubbed * 4 + 3]!;
        }
        for (let i = 0; i < STUB; i++) {
          for (let k = 0; k < 5; k++) step[k] = tip[k]!;
          step[0]! += (i / (STUB - 1) - 0.5) * MIN_LENGTH;
          write(i, (i / (STUB - 1)) * MIN_LENGTH, step);
        }
        count = STUB;
      } else {
        const parts = rest < 1e-3 ? 0 : clamp(Math.ceil(rest / spacing), 1, TIP);
        for (let i = 1; i <= parts; i++) {
          const t = i / parts;
          for (let k = 0; k < 4; k++) step[k] = shape[end + k]! + (tip[k]! - shape[end + k]!) * t;
          step[4] = shape[TANGENT + end + 3]! + (tip[4]! - shape[TANGENT + end + 3]!) * t;
          write(fixed - 1 + i, start + (fixed - 1) * spacing + rest * t, step);
        }
        count = fixed + parts;
      }
      for (let i = 0; i < count; i++) {
        const at = i * 4;
        const a = Math.max(0, i - 1) * 4;
        const b = Math.min(count - 1, i + 1) * 4;
        const dx = shape[b]! - shape[a]!;
        const dy = shape[b + 1]! - shape[a + 1]!;
        const dz = shape[b + 2]! - shape[a + 2]!;
        const d = Math.hypot(dx, dy, dz);
        shape[TANGENT + at] = d > 1e-4 ? dx / d : 1;
        shape[TANGENT + at + 1] = d > 1e-4 ? dy / d : 0;
        shape[TANGENT + at + 2] = d > 1e-4 ? dz / d : 0;
        // Suaviza a perspectiva de quem desenhou: ao longe o feixe não some, e perto não vira um tapete.
        const away = Math.hypot(shape[at]! - eye.x, shape[at + 1]! - eye.y, shape[at + 2]! - eye.z);
        shape[MEASURE + at + 1] = clamp((away / 75) ** 0.6, 0.55, 1.7);
      }
      // Numa curva mais fechada que o feixe, o lado de dentro dobraria sobre si mesmo: ali ele afina.
      for (let i = 0; i < count; i++) {
        const at = i * 4;
        // Só conta o que vira para o lado do feixe. Subir do mar para o céu não o dobra.
        const inSky = shape[at + 3]!;
        const tx = shape[TANGENT + at]!;
        const ty = shape[TANGENT + at + 1]!;
        const tz = shape[TANGENT + at + 2]!;
        const away = Math.hypot(eye.x - shape[at]!, eye.y - shape[at + 1]!, eye.z - shape[at + 2]!);
        const ux = ((eye.x - shape[at]!) / away) * inSky;
        const uy = ((eye.y - shape[at + 1]!) / away) * inSky + 1 - inSky;
        const uz = ((eye.z - shape[at + 2]!) / away) * inSky;
        const sx = ty * uz - tz * uy;
        const sy = tz * ux - tx * uz;
        const sz = tx * uy - ty * ux;
        const wide = Math.hypot(sx, sy, sz);
        // Deitado no mar, o feixe tem o lado do mar. No céu, o de quem o desenhou, e fica assim para sempre.
        if (wide > 1e-3) packSide(shape, MEASURE + at + 2, sx / wide, sy / wide, sz / wide);
        else packSide(shape, MEASURE + at + 2, 1, 0, 0);
        if (i === 0 || i === count - 1) continue;
        const turn =
          Math.abs(
            (shape[TANGENT + at + 4]! - shape[TANGENT + at - 4]!) * sx +
              (shape[TANGENT + at + 5]! - shape[TANGENT + at - 3]!) * sy +
              (shape[TANGENT + at + 6]! - shape[TANGENT + at - 2]!) * sz,
          ) / Math.max(wide, 1e-3);
        const radius = (shape[MEASURE + at + 4]! - shape[MEASURE + at - 4]!) / Math.max(turn, 1e-3);
        shape[MEASURE + at + 1] = Math.min(shape[MEASURE + at + 1]!, Math.max(0.25, radius * 0.55) / width);
      }
      for (let way = 1; way >= -1; way -= 2) {
        for (let i = way > 0 ? 1 : count - 2; i >= 0 && i < count; i += way) {
          const at = MEASURE + i * 4;
          const gone = Math.abs(shape[at]! - shape[at - way * 4]!);
          shape[at + 1] = Math.min(shape[at + 1]!, shape[at + 1 - way * 4]! + (0.12 * gone) / width);
        }
      }
      stale = stubbed ? 0 : fixed;
    },
  };
}

/**
 * O gesto que criou o mundo, deitado no mar com a mesma conta que espalha as letras (`arrange`, em ruin.ts):
 * esticado na tela até ocupar a parte visível da água. Se lá mudar, aqui muda junto.
 */
export function traceGesture(points: readonly GesturePoint[], layout: Layout, camera: PerspectiveCamera): Node[] {
  if (!points.length) return [];
  camera.updateMatrixWorld();
  const point = new Vector3();
  const eye = camera.position;
  const middle = layout.reduce((sum, slot) => sum + slot.z, 0) / layout.length;
  const scale = layout.reduce((sum, slot) => sum + slot.scale, 0) / layout.length;
  const nearZ = Math.min(BOUNDS.maxZ - 4, eye.z - Math.max(24, (eye.z - middle) * 0.62));
  const farZ = Math.max(BOUNDS.minZ + 10, Math.min(middle - 40, nearZ - 30));
  const screenY = (z: number) => point.set(0, 0, z).project(camera).y;
  const bottom = Math.max(-0.8, screenY(nearZ));
  const top = Math.max(bottom + 0.05, screenY(farZ));
  const onSea = (x: number, y: number) => {
    point.set(x / camera.aspect, y, 0.5).unproject(camera).sub(eye);
    const t = point.y < -1e-4 ? -eye.y / point.y : 1e4;
    return { x: eye.x + point.x * t, z: eye.z + point.z * t };
  };
  const { z } = onSea(0, (top + bottom) / 2);
  const unit = (point.set(1, 0, z).project(camera).x - point.set(0, 0, z).project(camera).x) * camera.aspect;
  const size = clamp(scale * (Math.hypot(eye.z - z, eye.y) / Math.hypot(eye.z - middle, eye.y)) ** 0.55, 0.5, 1.45);
  const side = camera.aspect * 0.96 - unit * 4.4 * size;

  let [x0, x1, y0, y1] = [Infinity, -Infinity, Infinity, -Infinity];
  for (const p of points) {
    x0 = Math.min(x0, (p.x * 2 - 1) * camera.aspect);
    x1 = Math.max(x1, (p.x * 2 - 1) * camera.aspect);
    y0 = Math.min(y0, 1 - p.y * 2);
    y1 = Math.max(y1, 1 - p.y * 2);
  }
  const fitX = (2 * side) / Math.max(x1 - x0, 1e-3);
  const fitY = (top - bottom) / Math.max(y1 - y0, 1e-3);
  const kx = Math.min(fitX, Math.max(fitY * 2.2, 1));
  const ky = Math.min(fitY, fitX * 1.6);
  const place = (mid: number, half: number, lo: number, hi: number) =>
    half * 2 >= hi - lo ? (lo + hi) / 2 : clamp(mid, lo + half, hi - half);
  const cx = place((x0 + x1) / 2, ((x1 - x0) / 2) * kx, -side, side);
  const cy = place(bottom + ((y0 + y1) / 4 + 0.5) * (top - bottom), ((y1 - y0) / 2) * ky, bottom, top);
  return points.map((p) => {
    const at = onSea(
      cx + ((p.x * 2 - 1) * camera.aspect - (x0 + x1) / 2) * kx,
      cy + (1 - p.y * 2 - (y0 + y1) / 2) * ky,
    );
    return {
      x: clamp(at.x, BOUNDS.minX, BOUNDS.maxX),
      lift: 0,
      z: clamp(at.z, BOUNDS.minZ, BOUNDS.maxZ),
      sky: 0,
      tone: clamp(1 - p.y, 0, 1),
    };
  });
}

// ---------------------------------------------------------------------------
// Desenho

/** Cada linha do feixe começa e acaba num ponto, em degraus. O leito acompanha. */
const WITHIN = /* glsl */ `
  float within(float v, float walked, float total) {
    return step(abs(v) * min(5.0, total * 0.2), walked) * step(abs(v) * min(8.0, total * 0.25), total - walked);
  }
`;

const VERTEX = /* glsl */ `
  ${WITHIN}
  uniform highp sampler2D uShape;
  uniform highp sampler2D uSea;
  uniform highp sampler2D uPast;
  // comprimento, quanto já nasceu, quanto já sumiu, brilho da ponta
  uniform vec4 uStrokes[${SLOTS}];
  // linhas, distância da primeira, distância entre linhas, semente
  uniform vec4 uRows[${SLOTS}];
  uniform float uNow;
  uniform float uHead;
  uniform float uClock;
  uniform float uWidth;
  uniform float uLine;
  uniform float uReaction;
  uniform float uStill;
  uniform float uCamera;
  uniform vec2 uView;
  uniform float uRatio;
  varying vec3 vLine;
  varying float vAlong;
  varying float vPhase;
  varying float vTone;
  varying float vLoud;
  varying float vAlpha;
  // leito: distância do meio, quanto já andou, comprimento, 1 se é leito
  varying vec4 vBed;

  struct River {
    vec3 place;
    vec3 side;
    float along;
    float reach;
    float tone;
    float sky;
  };

  vec3 unpackSide(vec2 p) {
    vec3 n = vec3(p.x, 1.0 - abs(p.x) - abs(p.y), p.y);
    if (n.y < 0.0) n.xz = (1.0 - abs(n.zx)) * vec2(n.x >= 0.0 ? 1.0 : -1.0, n.z >= 0.0 ? 1.0 : -1.0);
    return normalize(n);
  }

  /** Ponto do traço na linha \`row\`, a \`v\` do meio (-1 a 1). */
  River river(int slot, int row, float v) {
    vec4 a = texelFetch(uShape, ivec2(row, slot * 3), 0);
    vec4 b = texelFetch(uShape, ivec2(row, slot * 3 + 1), 0);
    vec4 c = texelFetch(uShape, ivec2(row, slot * 3 + 2), 0);
    vec4 h = texelFetch(uSea, ivec2(row, slot * 2), 0);
    h.xyz += texelFetch(uSea, ivec2(row, slot * 2 + 1), 0).xyz * (uNow - h.w);
    float sea = h.y + v * (h.z - h.x) * 0.5 + v * v * ((h.x + h.z) * 0.5 - h.y);
    River r;
    r.sky = a.w;
    r.along = c.x;
    r.tone = b.w;
    // O grave corre largo, o agudo, fino.
    r.reach = c.y * uWidth * mix(1.15, 0.8, smoothstep(0.25, 0.75, b.w));
    r.side = unpackSide(c.zw);
    r.place = vec3(a.x, a.y + (1.0 - a.w) * sea, a.z);
    // Suspenso, o rio ondula sozinho.
    r.place.y += a.w * (sin(c.x * 0.09 - uClock * 0.7) + 0.5 * sin(c.x * 0.21 - uClock * 1.1)) * 0.9;
    r.place += r.side * v * r.reach;
    return r;
  }

  vec3 listening(float tone) {
    float low = 1.0 - smoothstep(0.2, 0.46, tone);
    float high = smoothstep(0.54, 0.8, tone);
    return vec3(low, 1.0 - low - high, high);
  }

  vec4 past(float delay) {
    float at = uHead - delay * ${HISTORY_RATE.toFixed(1)};
    float i = floor(at);
    ivec2 a = ivec2(int(i) & ${HISTORY - 1}, 0);
    ivec2 b = ivec2(int(i + 1.0) & ${HISTORY - 1}, 0);
    return mix(texelFetch(uPast, a, 0), texelFetch(uPast, b, 0), at - i);
  }

  /** O que este trecho ouve: um pouco do agora e, mais forte, o que entrou no começo do traço e vem descendo. */
  float heard(float walked, float total, float tone) {
    float delay = min(walked / 55.0, 3.4 * walked / max(total, 1.0)) * uStill;
    vec4 now = past(0.0);
    vec4 then = past(delay);
    vec3 level = 0.35 * now.xyz + 0.7 * then.xyz;
    level.x = min(level.x + 0.12 * now.w + 0.3 * then.w, 1.25);
    return dot(listening(tone), level) * uReaction;
  }

  /** Aproxima só a profundidade, sem mexer na tela: a malha do mar tem folga em relação a heightAt. */
  vec4 above(vec3 place, float sky, float gap) {
    vec4 seen = viewMatrix * vec4(place, 1.0);
    float away = max(-seen.z, 1.0);
    float lift = (1.0 - sky) * min((0.5 + 0.12 * max(gap - 2.0, 0.0)) * away / uCamera, 0.12 * away);
    return projectionMatrix * vec4(seen.xyz * (1.0 - lift / away), 1.0);
  }

  float alive(vec4 stroke, float walked) {
    float born = smoothstep(0.0, 9.0, stroke.y * (stroke.x + 9.0) - walked);
    // Some do começo para o fim, levado pela própria corrente.
    return born * smoothstep(0.0, 0.4, walked / max(stroke.x, 1.0) + 0.4 - stroke.z * 1.4);
  }

  void main() {
    vec4 stroke = uStrokes[gl_InstanceID];
    vec4 rows = uRows[gl_InstanceID];
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    if (rows.x < 2.0 || position.y > rows.x - 0.5) return;
    float v = position.x;
    int row = int(position.y);
    bool last = position.y > rows.x - 1.5;
    River r = river(gl_InstanceID, row, v);
    float walked = r.along - rows.y;
    vec4 p = above(r.place, r.sky, rows.z);
    vBed = vec4(v, walked, stroke.x, 0.0);
    if (position.z == 0.0) {
      vBed.w = 1.0;
      vAlpha = alive(stroke, walked) * (1.0 - r.sky);
      gl_Position = p;
      return;
    }
    vec4 q = above(river(gl_InstanceID, last ? row - 1 : row + 1, v).place, r.sky, rows.z);
    // Direção na tela, sem dividir por w: vale também para quem está atrás da câmera.
    vec2 along = (q.xy * p.w - p.xy * q.w) * uView * (last ? -1.0 : 1.0);
    along = length(along) > 1e-6 ? normalize(along) : vec2(0.0, 1.0);
    vec2 across = vec2(-along.y, along.x);

    // Linhas que ficariam coladas somem, e o feixe vira uma linha só.
    vec4 s = projectionMatrix * vec4(mat3(viewMatrix) * r.side * r.reach * 0.5, 0.0);
    float gap = abs(dot((s.xy * p.w - p.xy * s.w) / max(p.w * p.w, 1e-3) * uView, across)) / uRatio;
    float edge = abs(v);
    float inside = within(v, walked, stroke.x);

    vLoud = heard(walked, stroke.x, r.tone);
    vAlong = r.along;
    vPhase = rows.w + v * 0.77;
    vTone = mix(0.5, 0.3, edge) + 0.3 * vLoud + stroke.w * exp(-(stroke.x - walked) * 0.25);
    vAlpha = alive(stroke, walked) * inside * mix(1.0, smoothstep(1.6, 4.0, gap), smoothstep(0.0, 0.4, edge));
    float half_ = max(0.5, uLine * uRatio * 0.5 * (edge < 0.25 ? 1.35 : 1.0) * (1.0 + 0.35 * min(vLoud, 1.0)));
    p.xy += across * position.z * (half_ + 1.0) / uView * p.w;
    vLine = vec3(position.z * (half_ + 1.0), half_, 1.0) * p.w;
    gl_Position = p;
  }
`;

const FRAGMENT = /* glsl */ `
  uniform float uFlow;
  uniform float uGlow;
  varying float vAlong;
  varying float vPhase;
  varying float vTone;
  varying float vLoud;
  varying float vAlpha;
  varying vec4 vBed;
  uniform vec3 uGround;
  ${WITHIN}
  ${RAMP}
  ${LINE_FRAGMENT}

  /** Pulso que anda no sentido do traço: frente nítida e cauda curta. */
  float pulse(float period, float rate, float tail) {
    float ahead = 1.0 - fract((vAlong - uFlow * rate) / period + vPhase);
    return exp(-ahead * period / tail) * smoothstep(0.0, 0.25, ahead * period);
  }

  void main() {
    if (vBed.w > 0.5) {
      // Chapado e opaco: por baixo do feixe, as linhas do mar ficam escondidas.
      gl_FragColor = vec4(uGround, vAlpha * within(vBed.x, vBed.y, vBed.z));
      #include <colorspace_fragment>
      return;
    }
    float light = pulse(32.0, 1.5, 3.5) + 0.6 * pulse(16.0, 1.0, 1.6);
    float tone = vTone + light * (0.34 + 0.8 * vLoud);
    float cover = lineCover() * vAlpha * min(1.0, uGlow * (0.8 + tone));
    if (cover < 0.004) discard;
    gl_FragColor = vec4(ramp(min(1.0, tone * uGlow)), cover);
    #include <colorspace_fragment>
  }
`;

const dataTexture = (data: Float32Array, width: number, height: number): DataTexture => {
  const texture = new DataTexture(data, width, height, RGBAFormat, FloatType);
  texture.needsUpdate = true;
  return texture;
};

interface Stroke {
  readonly path: Path;
  /** Alturas do mar em cada linha: esquerda, meio, direita, instante | velocidades. */
  readonly sea: Float32Array;
  used: boolean;
  gesture: boolean;
  /** Ordem de chegada. */
  order: number;
  leaving: boolean;
  dirty: boolean;
  born: number;
  fade: number;
  head: number;
  /** Segundos desde que o dedo parou de alimentar a corrente. */
  rest: number;
  // Caixa do trecho sobre o mar.
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** Alcance do empurrão, em unidades do mundo. */
const FLOW_REACH = 7;

export const createDrawing: CreateDrawing = (ctx) => {
  const { scene, camera, gesture, world, reducedMotion } = ctx;
  const { space, matter } = world;
  if (!space || !matter) throw new Error('current: space e matter precisam existir antes do desenho');
  const rng = ctx.rng.fork('current');
  const params = {
    glow: 1,
    width: 3.2,
    lineWidth: 1.5,
    speed: 9,
    reaction: 1,
    push: 1,
    pushSeconds: 3.5,
    fadeSeconds: 2.6,
  };

  const shapes = new Float32Array(SHAPE_SIZE * SLOTS);
  const seas = new Float32Array(PLANE * 2 * SLOTS);
  const past = new Float32Array(HISTORY * 4);
  const shapeTexture = dataTexture(shapes, ROWS, SLOTS * 3);
  const seaTexture = dataTexture(seas, ROWS, SLOTS * 2);
  const pastTexture = dataTexture(past, HISTORY, 1);

  const strokes: Stroke[] = Array.from({ length: SLOTS }, (_, i) => {
    const sea = seas.subarray(i * PLANE * 2, (i + 1) * PLANE * 2);
    const path = createPath(shapes.subarray(i * SHAPE_SIZE, (i + 1) * SHAPE_SIZE), (from, to) => {
      for (let k = 0; k < 4; k++) {
        sea[to * 4 + k] = sea[from * 4 + k]!;
        sea[PLANE + to * 4 + k] = sea[PLANE + from * 4 + k]!;
      }
    });
    const stroke: Stroke = {
      path, sea, used: false, gesture: false, order: 0, leaving: false, dirty: false,
      born: 1, fade: 0, head: 0, rest: 0, minX: 0, maxX: 0, minZ: 0, maxZ: 0,
    };
    return stroke;
  });

  const measures = Array.from({ length: SLOTS }, () => new Vector4());
  const rows = Array.from({ length: SLOTS }, () => new Vector4(0, 0, 1, rng.next()));
  const uniforms = {
    ...lineUniforms(),
    uGround: { value: space.horizonColor },
    uShape: { value: shapeTexture },
    uSea: { value: seaTexture },
    uPast: { value: pastTexture },
    uStrokes: { value: measures },
    uRows: { value: rows },
    uNow: { value: 0 },
    uHead: { value: 0 },
    uFlow: { value: rng.range(0, 900) },
    uClock: { value: rng.range(0, 900) },
    uWidth: { value: params.width },
    uLine: { value: params.lineWidth },
    uReaction: { value: 1 },
    uStill: { value: reducedMotion ? 0 : 1 },
    uCamera: { value: 20 },
    uGlow: { value: 1 },
  };

  const bundle = new InstancedBufferGeometry();
  const grid = new Float32Array(ROWS * (LINES.length + BED.length) * 2 * 3);
  const index = new Uint16Array((ROWS - 1) * (LINES.length + BED.length) * 6);
  let q = 0;
  // O leito vem antes das linhas no mesmo desenho: onde dois traços se cruzam, um passa por cima do outro inteiro.
  BED.forEach(([left, right], k) => {
    for (let r = 0; r < ROWS; r++) {
      const at = (k * ROWS + r) * 2;
      grid.set([left, r, 0, right, r, 0], at * 3);
      if (r < ROWS - 1) for (const n of [at, at + 2, at + 1, at + 1, at + 2, at + 3]) index[q++] = n;
    }
  });
  LINES.forEach((v, k) => {
    for (let r = 0; r < ROWS; r++) {
      const at = ((BED.length + k) * ROWS + r) * 2;
      grid.set([v, r, -1, v, r, 1], at * 3);
      if (r < ROWS - 1) for (const n of [at, at + 2, at + 1, at + 1, at + 2, at + 3]) index[q++] = n;
    }
  });
  bundle.setAttribute('position', new BufferAttribute(grid, 3));
  bundle.setIndex(new BufferAttribute(index, 1));
  bundle.instanceCount = SLOTS;

  const lines = new Mesh(
    bundle,
    new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT, transparent: true, depthWrite: false, side: DoubleSide }),
  );
  keepWidth(lines, uniforms);
  lines.frustumCulled = false;
  // Antes das outras linhas: as letras e a chuva passam por cima.
  lines.renderOrder = -1;
  const root = new Group();
  root.name = 'current';
  root.add(lines);
  scene.add(root);

  let arrivals = 0;
  let live: Stroke | null = null;
  let now = 0;

  const take = (isGesture: boolean): Stroke => {
    let kept = 0;
    let oldest: Stroke | null = null;
    let free: Stroke | null = null;
    let gone: Stroke | null = null;
    for (const s of strokes) {
      if (!s.used) free ??= s;
      else if (s.leaving) gone = !gone || s.fade > gone.fade ? s : gone;
      else {
        kept++;
        // O gesto que criou o mundo fica: as letras nasceram nele.
        if (!s.gesture && (!oldest || s.order < oldest.order)) oldest = s;
      }
    }
    if (kept >= MAX_STROKES && oldest) oldest.leaving = true;
    const stroke = free ?? gone ?? oldest ?? strokes[0]!;
    Object.assign(stroke, {
      used: true, gesture: isGesture, order: arrivals++, leaving: false, dirty: true,
      born: 1, fade: 0, head: 0, rest: 0,
    });
    return stroke;
  };

  /** Lê o mar numa linha. A velocidade medida entre uma leitura e outra completa os quadros do meio. */
  const sound = (stroke: Stroke, row: number, first: boolean) => {
    const { shape } = stroke.path;
    const { sea } = stroke;
    const at = row * 4;
    if (shape[at + 3] === 1) return;
    const elapsed = now - sea[at + 3]!;
    if (!first && elapsed < 1e-3) return;
    const tx = shape[TANGENT + at]!;
    const tz = shape[TANGENT + at + 2]!;
    const long = Math.hypot(tx, tz);
    const tone = shape[TANGENT + at + 3]!;
    const reach = shape[MEASURE + at + 1]! * params.width * (1.15 - 0.35 * smoothstep(0.25, 0.75, tone));
    const sideX = long > 1e-3 ? (-tz / long) * reach : reach;
    const sideZ = long > 1e-3 ? (tx / long) * reach : 0;
    for (let k = 0; k < 3; k++) {
      const h = matter.heightAt(shape[at]! + sideX * (k - 1), shape[at + 2]! + sideZ * (k - 1));
      sea[PLANE + at + k] = first || elapsed > 0.6 ? 0 : (h - sea[at + k]!) / elapsed;
      sea[at + k] = h;
    }
    sea[at + 3] = now;
  };

  const settle = (stroke: Stroke) => {
    const { path } = stroke;
    // A ponta se refaz inteira a cada movimento, junto com a linha de onde ela sai.
    const from = Math.max(0, path.stale - 1);
    path.settle(camera.position, params.width);
    stroke.dirty = false;
    for (let i = from; i < path.count; i++) sound(stroke, i, true);
    stroke.minX = stroke.minZ = Infinity;
    stroke.maxX = stroke.maxZ = -Infinity;
    for (let i = 0; i < path.count; i++) {
      if (path.shape[i * 4 + 3]! >= 0.5) continue;
      stroke.minX = Math.min(stroke.minX, path.shape[i * 4]!);
      stroke.maxX = Math.max(stroke.maxX, path.shape[i * 4]!);
      stroke.minZ = Math.min(stroke.minZ, path.shape[i * 4 + 2]!);
      stroke.maxZ = Math.max(stroke.maxZ, path.shape[i * 4 + 2]!);
    }
    shapeTexture.needsUpdate = true;
  };

  // --- O gesto inicial

  let marked = NaN;
  const markOf = (): number => {
    const first = space.layout[0]!;
    const end = space.layout[space.layout.length - 1]!;
    return camera.aspect + first.x * 1.7 + first.z * 3.1 + end.z * 5.3 + end.scale * 7.9;
  };
  let origin: Stroke | null = null;
  const layGesture = () => {
    // Se a pessoa está em outro ponto de vista, o traço fica onde está, com as letras que nasceram nele.
    if (origin && !isFramed(camera, space.layout)) return;
    marked = markOf();
    const nodes = traceGesture(gesture.points, space.layout, camera);
    if (!nodes.length) return;
    if (!origin) {
      origin = take(true);
      origin.born = 0;
    }
    origin.path.begin(nodes[0]!);
    for (let i = 1; i < nodes.length; i++) origin.path.add(nodes[i]!);
    origin.path.finish();
    settle(origin);
  };
  layGesture();

  // --- O que a pessoa desenha

  const node: Node = { x: 0, lift: 0, z: 0, sky: 0, tone: 0 };
  const ray = new Vector3();
  const lastRay = new Vector3();
  const projected = new Vector3();
  let sky = 0;

  /**
   * No horizonte o ponto salta do mar, longe, para o céu, a no máximo 110. Na tela os dois estão no mesmo raio, então
   * o céu vai para a distância em que o mar acaba: a água sobe sem degrau, e na tela nada sai do lugar.
   */
  const read = (point: Vector3, first: boolean) => {
    const eye = camera.position;
    const high = point.y - matter.heightAt(point.x, point.z) > 0.05;
    ray.copy(point).sub(eye);
    let depth = ray.length();
    ray.divideScalar(Math.max(depth, 1e-3));
    if (high) {
      depth = Math.hypot(
        eye.y,
        Math.max(eye.x - BOUNDS.minX, BOUNDS.maxX - eye.x),
        Math.max(eye.z - BOUNDS.minZ, BOUNDS.maxZ - eye.z),
      );
    }
    const target = high ? 1 : 0;
    // Entre deitado na água e de frente para quem desenha, o feixe gira aos poucos.
    if (first) sky = target;
    else sky += (target - sky) * (1 - Math.exp(-lastRay.distanceTo(ray) / (high ? 0.05 : 0.02)));
    if (Math.abs(target - sky) < 0.02) sky = target;
    lastRay.copy(ray);
    projected.copy(point).project(camera);
    node.x = eye.x + ray.x * depth;
    node.z = eye.z + ray.z * depth;
    node.sky = sky;
    node.lift = sky === 0 ? 0 : eye.y + ray.y * depth - (1 - sky) * matter.heightAt(node.x, node.z);
    node.tone = clamp((projected.y + 1) / 2, 0, 1);
  };

  const end = () => {
    if (!live) return;
    live.path.finish();
    live.dirty = true;
    live = null;
  };

  let cursor = 0;
  let head = 0;
  const heard = { bass: 0, mid: 0, high: 0, beat: 0 };
  /** Média lenta do grave: numa faixa em que ele nunca descansa, o que conta é quanto passa dela. */
  let usualBass = 0.4;

  return {
    params,
    begin(point) {
      end();
      live = take(false);
      live.head = 1;
      read(point, true);
      live.path.begin(node);
    },
    extend(point) {
      if (!live) return;
      read(point, false);
      live.path.add(node);
      live.dirty = true;
      live.rest = 0;
    },
    end,

    flowAt(x, z, out) {
      out.set(0, 0);
      for (let i = 0; i < SLOTS; i++) {
        const stroke = strokes[i]!;
        if (!stroke.used || stroke.leaving) continue;
        const force = Math.exp(-stroke.rest / params.pushSeconds) * 1.05 - 0.05;
        if (force <= 0) continue;
        if (x < stroke.minX - FLOW_REACH || x > stroke.maxX + FLOW_REACH) continue;
        if (z < stroke.minZ - FLOW_REACH || z > stroke.maxZ + FLOW_REACH) continue;
        const { shape, count } = stroke.path;
        let sumX = 0;
        let sumZ = 0;
        let sum = 0;
        let best = 0;
        for (let at = 0; at < count * 4; at += 4) {
          const dx = shape[at]! - x;
          const dz = shape[at + 2]! - z;
          const near = 1 - (dx * dx + dz * dz) / (FLOW_REACH * FLOW_REACH);
          if (near <= 0) continue;
          const w = near * near * (1 - shape[at + 3]!);
          sumX += shape[TANGENT + at]! * w;
          sumZ += shape[TANGENT + at + 2]! * w;
          sum += w;
          if (w > best) best = w;
        }
        if (sum <= 0) continue;
        // As letras nasceram sobre o gesto: ali a corrente só as embala, para o desenho não se desfazer.
        const scale = (params.push * force * best * (stroke.gesture ? 0.3 : 1)) / sum;
        out.x += sumX * scale;
        out.y += sumZ * scale;
      }
      return out;
    },

    update({ dt, audio }) {
      now += dt;
      if (markOf() !== marked) layGesture();

      // Sobe depressa e desce devagar; em movimento reduzido, a luz só respira.
      const rise = 1 - Math.exp(-dt / (reducedMotion ? 0.9 : 0.035));
      const drop = 1 - Math.exp(-dt / (reducedMotion ? 0.9 : 0.22));
      usualBass += (audio.bass - usualBass) * (1 - Math.exp(-dt / 5));
      const bass = 0.65 * audio.bass + 0.8 * Math.max(0, audio.bass - usualBass);
      heard.bass += (bass - heard.bass) * (bass > heard.bass ? rise : drop);
      heard.mid += (audio.mid - heard.mid) * (audio.mid > heard.mid ? rise : drop);
      heard.high += (audio.high - heard.high) * (audio.high > heard.high ? rise : drop);
      const beat = reducedMotion ? 0 : audio.beat;
      heard.beat += (beat - heard.beat) * (beat > heard.beat ? rise : drop);
      // Num quadro lento passa mais de um passo do histórico: preenche todos, para não sobrar som velho.
      const newest = head + dt * HISTORY_RATE;
      for (let i = Math.ceil(head); i <= Math.ceil(newest); i++) {
        const at = (i % HISTORY) * 4;
        past[at] = heard.bass;
        past[at + 1] = heard.mid;
        past[at + 2] = heard.high;
        past[at + 3] = heard.beat;
      }
      head = newest % HISTORY;
      pastTexture.needsUpdate = true;

      const pace = reducedMotion ? 0.25 : 1;
      const run = params.speed * pace * (0.55 + 0.9 * Math.min(1, audio.level));
      uniforms.uFlow.value = (uniforms.uFlow.value + dt * run) % WRAP;
      uniforms.uClock.value = (uniforms.uClock.value + dt * pace) % WRAP;
      uniforms.uHead.value = head + HISTORY;
      uniforms.uNow.value = now;
      uniforms.uWidth.value = params.width;
      uniforms.uReaction.value = params.reaction * (reducedMotion ? 0.7 : 1);
      uniforms.uGlow.value = params.glow;
      uniforms.uLine.value = params.lineWidth;
      uniforms.uCamera.value = Math.max(4, camera.position.y);

      let total = 0;
      for (let i = 0; i < SLOTS; i++) {
        const stroke = strokes[i]!;
        const row = rows[i]!;
        if (!stroke.used) {
          row.x = 0;
          continue;
        }
        if (stroke.dirty) settle(stroke);
        stroke.born = Math.min(1, stroke.born + dt / 2.4);
        stroke.rest += dt;
        stroke.head = stroke === live ? 1 : stroke.head * Math.exp(-dt * 1.6);
        if (stroke.leaving) stroke.fade += dt / Math.max(0.1, params.fadeSeconds);
        if (stroke.fade >= 1) stroke.used = false;
        const { path } = stroke;
        row.x = stroke.used ? path.count : 0;
        row.y = path.start;
        row.z = path.length / Math.max(1, path.count - 1);
        measures[i]!.set(path.length, smoothstep(0, 1, stroke.born), stroke.fade, stroke.head);
        total += row.x;
      }

      // `heightAt` custa caro: em vez de ler tudo, dá a volta em todas as linhas em cerca de um décimo de segundo.
      let budget = total ? clamp(Math.ceil((total * dt) / 0.12), 40, 110) : 0;
      budget = Math.min(budget, total);
      while (budget > 0) {
        const stroke = strokes[Math.floor(cursor / ROWS)]!;
        const line = cursor % ROWS;
        if (stroke.used && line < stroke.path.count) {
          sound(stroke, line, false);
          budget--;
          cursor++;
        } else cursor = (Math.floor(cursor / ROWS) + 1) * ROWS;
        if (cursor >= SLOTS * ROWS) cursor = 0;
      }
      seaTexture.needsUpdate = true;
    },
    dispose: () => disposeTree(root),
  };
};
