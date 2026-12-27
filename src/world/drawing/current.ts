// O desenho da pessoa como correnteza (#517): luz que corre no sentido do traço e carrega a música.
import {
  BufferAttribute,
  Color,
  CustomBlending,
  DataTexture,
  DoubleSide,
  FloatType,
  Group,
  InstancedBufferGeometry,
  MaxEquation,
  BufferGeometry,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  type PerspectiveCamera,
  Points,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  Vector3,
  Vector4,
} from 'three';
import { BOUNDS, type CreateDrawing, type GesturePoint, type Space } from '../../core/contract';
import { disposeTree } from '../../core/dispose';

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
const ACROSS = 8;
const SPARKS = 150;

/** Passado da música que escorre pelo traço. */
const HISTORY = 128;
const HISTORY_RATE = 30;
/** Volta exata de todos os ruídos, para o tempo não perder precisão nem dar salto. */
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
  /** x, lift, z, sky | tangente, tone | distância percorrida, largura. */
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
        // Suaviza a perspectiva: ao longe o traço não some, e perto não vira um tapete.
        const away = Math.hypot(shape[at]! - eye.x, shape[at + 1]! - eye.y, shape[at + 2]! - eye.z);
        shape[MEASURE + at + 1] = clamp((away / 75) ** 0.6, 0.55, 1.7);
      }
      // Numa curva mais fechada que a faixa, o lado de dentro dobraria sobre si mesmo: ali ela afina.
      for (let i = 1; i < count - 1; i++) {
        const at = i * 4;
        // Só conta o que vira para o lado da faixa. Subir do mar para o céu não a dobra.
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
        const turn =
          Math.abs(
            (shape[TANGENT + at + 4]! - shape[TANGENT + at - 4]!) * sx +
              (shape[TANGENT + at + 5]! - shape[TANGENT + at - 3]!) * sy +
              (shape[TANGENT + at + 6]! - shape[TANGENT + at - 2]!) * sz,
          ) / Math.max(Math.hypot(sx, sy, sz), 1e-3);
        const radius = (shape[MEASURE + at + 4]! - shape[MEASURE + at - 4]!) / Math.max(turn, 1e-3);
        shape[MEASURE + at + 1] = Math.min(shape[MEASURE + at + 1]!, Math.max(1.4, radius * 1.1) / width);
      }
      for (let way = 1; way >= -1; way -= 2) {
        for (let i = way > 0 ? 1 : count - 2; i >= 0 && i < count; i += way) {
          const at = MEASURE + i * 4;
          const gone = Math.abs(shape[at]! - shape[at - way * 4]!);
          shape[at + 1] = Math.min(shape[at + 1]!, shape[at + 1 - way * 4]! + (0.3 * gone) / width);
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

const NOISE = /* glsl */ `
  float lattice(ivec2 p) {
    uint h = uint(p.x & 255) * 374761393u + uint(p.y & 255) * 668265263u;
    h = (h ^ (h >> 13)) * 1274126177u;
    return float((h ^ (h >> 16)) >> 8) / 16777215.0;
  }
  float noise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = p - cell;
    ivec2 i = ivec2(cell);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(lattice(i), lattice(i + ivec2(1, 0)), f.x),
      mix(lattice(i + ivec2(0, 1)), lattice(i + ivec2(1, 1)), f.x), f.y);
  }
`;

const RIVER = /* glsl */ `
  uniform highp sampler2D uShape;
  uniform highp sampler2D uSea;
  uniform highp sampler2D uPast;
  // comprimento, quanto já nasceu, quanto já sumiu, brilho da ponta
  uniform vec4 uStrokes[${SLOTS}];
  // linhas, distância da primeira, distância entre linhas, semente
  uniform vec4 uRows[${SLOTS}];
  uniform float uNow;
  uniform float uHead;
  uniform float uFlow;
  uniform float uClock;
  uniform float uWidth;
  uniform float uReaction;
  uniform float uStill;
  uniform float uCamera;

  struct River {
    vec3 place;
    vec3 side;
    float along;
    float reach;
    float tone;
    float sky;
  };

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
    vec2 flatSide = length(b.xz) > 1e-3 ? normalize(vec2(-b.z, b.x)) : vec2(1.0, 0.0);
    r.side = vec3(flatSide.x, 0.0, flatSide.y);
    r.place = vec3(a.x, a.y + (1.0 - a.w) * sea, a.z);
    if (a.w > 0.0) {
      vec3 facing = cross(b.xyz, cameraPosition - r.place);
      facing = length(facing) > 1e-3 ? normalize(facing) : r.side;
      r.side = normalize(mix(r.side, facing, a.w) + vec3(0.0, 1e-4, 0.0));
      // Suspenso, o rio ondula sozinho.
      r.place.y += a.w * (sin(c.x * 0.09 - uClock * 0.7) + 0.5 * sin(c.x * 0.21 - uClock * 1.1)) * 0.9;
    }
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
  vec3 heard(float walked, float total, float tone) {
    vec3 share = listening(tone);
    float delay = min(walked / 55.0, 3.4 * walked / max(total, 1.0)) * uStill;
    vec4 now = past(0.0);
    vec4 then = past(delay);
    vec3 level = 0.35 * now.xyz + 0.7 * then.xyz;
    level.x = min(level.x + 0.12 * now.w + 0.3 * then.w, 1.25);
    return share * level * uReaction;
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
`;

const RIBBON_VERTEX = /* glsl */ `
  ${RIVER}
  varying float vAlong;
  varying float vAcross;
  varying float vReach;
  varying float vAlive;
  varying float vHead;
  varying float vSky;
  varying vec2 vEnds;
  varying vec2 vWater;
  varying vec3 vHeard;
  varying vec3 vShare;
  flat varying float vSeed;

  void main() {
    vec4 stroke = uStrokes[gl_InstanceID];
    vec4 rows = uRows[gl_InstanceID];
    if (rows.x < 2.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    River r = river(gl_InstanceID, int(min(position.y, rows.x - 1.0)), position.x);
    float walked = r.along - rows.y;
    vAlong = r.along;
    vAcross = position.x;
    vReach = r.reach;
    vSky = r.sky;
    vSeed = rows.w;
    vWater = r.place.xz;
    vEnds = vec2(walked, stroke.x - walked);
    vShare = listening(r.tone);
    vHeard = heard(walked, stroke.x, r.tone);
    vAlive = alive(stroke, walked);
    vHead = stroke.w;
    gl_Position = above(r.place, r.sky, rows.z);
  }
`;

const LIGHT = /* glsl */ `
  uniform vec3 uLetter;
  uniform vec3 uAccent;
  uniform vec3 uBright;
  /** Cobre o fundo em vez de somar: assim nenhum trecho passa do branco azulado. */
  vec4 light(float power) {
    float t = 1.0 - exp(-power);
    vec3 color = mix(uLetter, uAccent, smoothstep(0.4, 0.85, t));
    return vec4(mix(color, uBright, smoothstep(0.7, 1.0, t)), t);
  }
`;

const RIBBON_FRAGMENT = /* glsl */ `
  uniform float uFlow;
  uniform float uClock;
  uniform float uGlow;
  varying float vAlong;
  varying float vAcross;
  varying float vReach;
  varying float vAlive;
  varying float vHead;
  varying float vSky;
  varying vec2 vEnds;
  varying vec2 vWater;
  varying vec3 vHeard;
  varying vec3 vShare;
  flat varying float vSeed;
  ${NOISE}
  ${LIGHT}

  /** Fio de luz: a linha onde o ruído passa pelo meio. \`rate\` é a pressa em relação à corrente. */
  float thread(float along, float across, float rate, float stretch, float fine, float sharp, float pixel) {
    float n = noise(vec2((along - uFlow * rate) * stretch, across * fine + vSeed * 17.0 + fine * 9.0));
    float line = 1.0 - abs(n * 2.0 - 1.0);
    // Mais fino que um pixel, o fio vira a média dele, e não um pontilhado.
    return mix(pow(line, sharp), 1.3 / sharp, smoothstep(0.1, 0.5, pixel * fine));
  }

  void main() {
    if (vAlive <= 0.001) discard;
    // As pontas afinam e se desmancham, em vez de terminar num corte.
    float total = vEnds.x + vEnds.y;
    float close = min(vEnds.x / min(11.0, total * 0.45), vEnds.y / min(6.0, total * 0.45));
    float taper = 0.45 + 0.55 * smoothstep(0.0, 1.0, close);
    float bend = noise(vec2((vAlong - uFlow * 0.5) * 0.0625, vSeed * 31.0)) - 0.5;
    float bend2 = noise(vec2((vAlong - uFlow) * 0.1875, vSeed * 13.0)) - 0.5;
    float r = vAcross / taper + (bend * 0.5 + bend2 * 0.2) * (1.0 - vAcross * vAcross);
    float across = r * vReach;
    float pixel = fwidth(vAcross) * vReach;
    float edge = 1.0 - smoothstep(0.5, 1.0, abs(vAcross));

    float loud = vHeard.x + vHeard.y + vHeard.z;
    float swell = 0.3 + 0.12 * vHeard.x;
    float halo = exp(-r * r * 3.4) * edge;
    float body = exp(-r * r / (swell * swell));

    // A luz vem em golfadas, nunca como uma faixa lisa.
    float surge = noise(vec2((vAlong - uFlow) * 0.0625, across * 0.14 + vSeed * 7.0));
    float tear = noise(vec2((vAlong - uFlow * 0.75) * 0.1875, across * 0.4 + vSeed * 23.0));
    surge = 0.2 + 1.2 * smoothstep(0.25, 0.8, 0.65 * surge + 0.35 * tear);
    float ends = smoothstep(0.0, 0.7, close * 1.5 + (tear - 0.5) * smoothstep(1.0, 0.0, close)) * smoothstep(0.0, 0.25, close);

    float wide = thread(vAlong, across + bend * 3.0, 0.75, 0.03125, 0.55, 14.0, pixel);
    float fine = thread(vAlong, across + bend2 * 2.0, 1.0, 0.0625, 0.95, 11.0, pixel);
    float hair = thread(vAlong, across - bend * 2.0, 1.25, 0.09375, 2.0, 9.0, pixel);
    float threads = wide * (0.8 + 0.6 * vShare.x) + fine * (0.7 + 0.8 * vHeard.y) + hair * (0.35 + 1.3 * vHeard.z);

    // Quebrada pela água: a mesma luz, partida nas marolas em volta. No céu, vira névoa rasgada.
    float chop = noise(vec2(vWater.x * 0.35 + uClock * 0.25, vWater.y * 1.1 + vSeed));
    chop = mix(0.35 + 1.3 * smoothstep(0.3, 0.75, chop), 0.2 + 1.1 * smoothstep(0.3, 0.75, tear), vSky);
    // Espuma rendada: fica nas bordas entre bolhas de ruído, não dentro delas.
    float lace = thread(vAlong, across + tear * 2.0, 0.75, 0.5, 1.3, 5.0, pixel)
      * (0.35 + 1.3 * noise(vec2((vAlong - uFlow * 0.75) * 1.5, across * 2.7 + 40.0)));
    float foam = lace * smoothstep(0.7, 1.3, surge) * (1.0 - smoothstep(0.3, 1.0, pixel * 1.6));

    // O corpo nunca chega ao branco: quem brilha são os fios e a espuma.
    float water = halo * chop * (0.3 + 0.34 * loud) + body * (0.4 + surge) * chop * (0.36 + 0.5 * loud);
    // Longe, a faixa deitada vira meia dúzia de pixels: a luz se concentra neles para o desenho não se perder.
    float far = 1.0 + 2.2 * smoothstep(0.04, 0.35, pixel);
    float power = 0.95 * (1.0 - exp(-water * far))
      + exp(-r * r * 5.0) * edge * threads * (0.3 + surge) * (0.95 + 1.7 * loud) * far
      + exp(-r * r * 7.0) * foam * (0.6 + 1.6 * loud);
    // A ponta que segue o dedo.
    power = power * ends + vHead * exp(-vEnds.y * 0.28) * exp(-r * r * 7.0) * smoothstep(0.0, 1.2, vEnds.y) * smoothstep(0.0, 1.2, vEnds.x) * 1.4;
    vec4 color = light(power * uGlow * vAlive);
    if (color.a < 0.003) discard;
    gl_FragColor = vec4(color.rgb, 1.0);
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * color.a, color.a);
  }
`;

const SPARK_VERTEX = /* glsl */ `
  uniform float uPixels;
  uniform float uSparks;
  uniform float uRise;
  attribute vec3 meta;
  varying float vPower;
  void main() {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 1.0;
    vPower = 0.0;
    int slot = int(meta.x);
    vec4 stroke = uStrokes[slot];
    vec4 rows = uRows[slot];
    if (rows.x < 2.0) return;
    // O trajeto dobra de tamanho em degraus, para as faíscas não pularem enquanto o traço cresce.
    float total = 24.0 * exp2(ceil(log2(max(stroke.x, 24.0) / 24.0)));
    float walked = mod(position.x * total + uFlow * (0.7 + 0.6 * position.y), total);
    if (walked >= stroke.x) return;
    float at = min(walked / rows.z, rows.x - 1.001);
    int row = int(at);
    float v = (position.z * 2.0 - 1.0) * 0.55 + 0.12 * sin(uClock * (0.8 + position.y) + meta.z * 40.0);
    River a = river(slot, row, v);
    River b = river(slot, row + 1, v);
    vec3 place = mix(a.place, b.place, fract(at));
    float sky = mix(a.sky, b.sky, fract(at));
    float tone = mix(a.tone, b.tone, fract(at));
    vec3 hears = heard(walked, stroke.x, tone);
    float loud = hears.x + hears.y + hears.z;

    // Uma parte se solta e cai para cima, como a chuva deste mundo.
    float age = fract(meta.z + uClock * (0.09 + 0.1 * position.y));
    float loose = step(0.35, meta.y);
    float shown = mix(1.0, smoothstep(0.0, 0.12, age) * (1.0 - age) * 1.7, loose);
    place.y += loose * age * age * (4.0 + 6.0 * position.y + 9.0 * sky) * (0.7 + 0.8 * loud) * uRise + 0.12;
    float twinkle = 0.55 + 0.45 * sin(uClock * (2.0 + 5.0 * position.y) + meta.z * 60.0) * uStill;
    vPower = shown * twinkle * alive(stroke, walked) * uSparks * (0.6 + 1.2 * loud + 1.2 * hears.z)
      * smoothstep(0.0, 5.0, walked) * smoothstep(0.0, 3.0, stroke.x - walked);
    vec4 seen = above(place, sky, rows.z);
    float size = uPixels * (0.17 + 0.2 * position.y * position.y + 0.08 * loud) / sqrt(seen.w * 60.0);
    // Menor que um pixel e meio, a faísca perde brilho em vez de encolher.
    vPower *= min(1.0, size / 3.0);
    gl_PointSize = clamp(size, 3.0, 14.0);
    if (vPower > 0.01) gl_Position = seen;
  }
`;

const SPARK_FRAGMENT = /* glsl */ `
  varying float vPower;
  uniform float uGlow;
  ${LIGHT}
  void main() {
    float d = length(gl_PointCoord * 2.0 - 1.0);
    float fall = max(1.0 - d, 0.0);
    vec4 color = light(vPower * uGlow * 4.0 * fall * fall);
    gl_FragColor = vec4(color.rgb, 1.0);
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * color.a, color.a);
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
  const { scene, camera, renderer, gesture, world, reducedMotion } = ctx;
  const { space, matter } = world;
  if (!space || !matter) throw new Error('current: space e matter precisam existir antes do desenho');
  const rng = ctx.rng.fork('current');
  const params = {
    glow: 1,
    width: 6,
    speed: 9,
    reaction: 1,
    sparks: 1,
    sparkRise: 1,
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
    uReaction: { value: 1 },
    uStill: { value: reducedMotion ? 0 : 1 },
    uCamera: { value: 20 },
    uGlow: { value: 1 },
    uSparks: { value: 1 },
    uRise: { value: 1 },
    uPixels: { value: 900 },
    uLetter: { value: new Color(0x3597ff) },
    uAccent: { value: new Color(0x85c0ff) },
    uBright: { value: new Color(0xcfe6ff) },
  };
  const material = (vertexShader: string, fragmentShader: string) =>
    new ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      transparent: true,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
    });

  const ribbon = new InstancedBufferGeometry();
  const grid = new Float32Array(ROWS * (ACROSS + 1) * 3);
  const index = new Uint16Array((ROWS - 1) * ACROSS * 6);
  for (let r = 0, q = 0; r < ROWS; r++) {
    for (let c = 0; c <= ACROSS; c++) {
      const at = r * (ACROSS + 1) + c;
      grid[at * 3] = (c / ACROSS) * 2 - 1;
      grid[at * 3 + 1] = r;
      if (r === ROWS - 1 || c === ACROSS) continue;
      const below = at + ACROSS + 1;
      for (const v of [at, below, at + 1, at + 1, below, below + 1]) index[q++] = v;
    }
  }
  ribbon.setAttribute('position', new BufferAttribute(grid, 3));
  ribbon.setIndex(new BufferAttribute(index, 1));
  ribbon.instanceCount = SLOTS;

  const cloud = new BufferGeometry();
  const seeds = new Float32Array(SLOTS * SPARKS * 3);
  const metas = new Float32Array(SLOTS * SPARKS * 3);
  for (let i = 0; i < SLOTS * SPARKS; i++) {
    for (let k = 0; k < 3; k++) seeds[i * 3 + k] = rng.next();
    metas.set([Math.floor(i / SPARKS), rng.next(), rng.next()], i * 3);
  }
  cloud.setAttribute('position', new BufferAttribute(seeds, 3));
  cloud.setAttribute('meta', new BufferAttribute(metas, 3));

  const band = new Mesh(ribbon, material(RIBBON_VERTEX, RIBBON_FRAGMENT));
  band.material.side = DoubleSide;
  const sparks = new Points(cloud, material(RIVER + SPARK_VERTEX, SPARK_FRAGMENT));
  // Vale o mais claro: a faísca nunca escurece o fio que está atrás dela.
  sparks.material.blendEquation = MaxEquation;
  const root = new Group();
  root.name = 'current';
  // Antes do halo das letras: o escurecido atrás da palavra completa cobre a correnteza também.
  band.renderOrder = -2;
  sparks.renderOrder = -1;
  band.frustumCulled = sparks.frustumCulled = false;
  root.add(band, sparks);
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
    // Entre deitada na água e de frente para quem olha, a faixa gira aos poucos.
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

  const buffer = new Vector2();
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
      uniforms.uSparks.value = params.sparks;
      uniforms.uRise.value = params.sparkRise;
      uniforms.uCamera.value = Math.max(4, camera.position.y);
      uniforms.uPixels.value = renderer.getDrawingBufferSize(buffer).y / 2 / Math.tan((camera.fov * Math.PI) / 360);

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
