import {
  BufferAttribute,
  BufferGeometry,
  Color,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  Mesh,
  type PerspectiveCamera,
  RepeatWrapping,
  RGBAFormat,
  ShaderMaterial,
  Vector2,
  Vector3,
} from 'three';
import { BOUNDS, type CreateMatter, type Rng, SKY_REACH } from '../../core/contract';
import { disposeTree } from '../../core/dispose';

const WAVES = 7;
const RINGS = 8;
const RIPPLES = 6;
const LIGHTS = 16;
const NOISE_SIZE = 512;
const NOISE_CELLS = 64;
const TAU = Math.PI * 2;

/** As ondas somem quando a malha já não as desenha direito: de 16 a 34 comprimentos de onda da câmera. */
const FADE_NEAR = 16;
const FADE_FAR = 34;
/** Rumo ao horizonte o mar achata, para a linha com o céu ficar reta. */
const FLAT_NEAR = 280;
const FLAT_FAR = 850;

const RING_LIFE = 6;
const RING_SPEED = 13;
const RING_K = TAU / 10;
/** Arredonda o centro do anel. Sem isto, nasce ali um bico que a malha não consegue desenhar. */
const RING_CORE = 3;

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export interface Sea {
  /** x e z da direção, número de onda, fase. */
  readonly waves: Float32Array;
  readonly amplitudes: Float32Array;
  /** x, z, idade, força. Força 0 = livre. */
  readonly rings: Float32Array;
  /** Quanto cada onda empurra a água para o lado, em amplitudes. */
  steepness: number;
  /** Ponto abaixo da câmera. */
  originX: number;
  originZ: number;
  /** Move as fases e os anéis. A altura não entra na fase, então mudar `scale` nunca dá salto. */
  advance(dt: number, speed: number): void;
  setScale(scale: number): void;
  tap(x: number, z: number, strength: number): void;
  heightAt(x: number, z: number): number;
  /** Onde vai parar o vértice que nasce em (x, z): a mesma conta do vertex shader. */
  displace(x: number, z: number, out: Vector3): Vector3;
  /** Altura que a superfície não ultrapassa. */
  ceiling: number;
  readonly wind: number;
}

/** A forma do mar, sem nada de WebGL. O `SURFACE` abaixo repete esta conta em GLSL. */
export function createSea(rng: Rng, energy: number): Sea {
  const waves = new Float32Array(WAVES * 4);
  const base = new Float32Array(WAVES);
  const omega = new Float32Array(WAVES);
  const phase = new Float64Array(WAVES);
  const amplitudes = new Float32Array(WAVES);
  const rings = new Float32Array(RINGS * 4);

  const e = Math.min(1, Math.max(0, energy));
  // Vêm de trás das letras para a câmera, na diagonal: de frente, viram faixas paralelas ao horizonte.
  const wind = Math.PI / 2 + rng.range(0.3, 0.95) * (rng.chance(0.5) ? 1 : -1);
  let length = (34 + 42 * e) * rng.range(0.9, 1.1);
  for (let i = 0; i < WAVES; i++) {
    const spread = 0.25 + 0.75 * (i / (WAVES - 1));
    const angle = wind + spread * rng.range(-1, 1);
    const k = TAU / length;
    waves[i * 4] = Math.cos(angle);
    waves[i * 4 + 1] = Math.sin(angle);
    waves[i * 4 + 2] = k;
    omega[i] = Math.sqrt(9 * k);
    phase[i] = rng.range(0, TAU);
    waves[i * 4 + 3] = phase[i]!;
    base[i] = ((0.02 + 0.095 * e ** 1.2) * rng.range(0.8, 1.2)) / k;
    length = Math.max(9, length * rng.range(0.64, 0.74));
  }

  let dx = 0;
  let dz = 0;
  let height = 0;
  const swell = (x: number, z: number) => {
    const distance = Math.hypot(x - sea.originX, z - sea.originZ);
    const flat = 1 - smoothstep(FLAT_NEAR, FLAT_FAR, distance);
    dx = dz = height = 0;
    for (let i = 0; i < WAVES; i++) {
      const cx = waves[i * 4]!;
      const cz = waves[i * 4 + 1]!;
      const k = waves[i * 4 + 2]!;
      const reach = TAU / k;
      const a = amplitudes[i]! * flat * (1 - smoothstep(FADE_NEAR * reach, FADE_FAR * reach, distance));
      const p = k * (cx * x + cz * z) + waves[i * 4 + 3]!;
      const push = sea.steepness * a * Math.cos(p);
      dx += cx * push;
      dz += cz * push;
      height += a * Math.sin(p);
    }
  };

  const ringsAt = (x: number, z: number): number => {
    let sum = 0;
    for (let i = 0; i < RINGS; i++) {
      const strength = rings[i * 4 + 3]!;
      if (strength === 0) continue;
      const age = rings[i * 4 + 2]!;
      const r = Math.hypot(x - rings[i * 4]!, z - rings[i * 4 + 1]!, RING_CORE);
      const u = r - RING_SPEED * age;
      const width = 4 + 1.2 * age;
      sum += strength * ringFade(age) * Math.exp(-(u * u) / (width * width)) * Math.cos(RING_K * u);
    }
    return sum;
  };

  const sea: Sea = {
    waves,
    amplitudes,
    rings,
    steepness: 0,
    originX: 0,
    originZ: 0,
    ceiling: 0,
    wind,
    advance(dt, speed) {
      for (let i = 0; i < WAVES; i++) {
        phase[i] = (phase[i]! - omega[i]! * speed * dt) % TAU;
        waves[i * 4 + 3] = phase[i]!;
      }
      for (let i = 0; i < RINGS; i++) {
        if (rings[i * 4 + 3] === 0) continue;
        rings[i * 4 + 2]! += dt;
        if (rings[i * 4 + 2]! >= RING_LIFE) rings[i * 4 + 3] = 0;
      }
    },
    setScale(scale) {
      let slope = 0;
      let sum = 0;
      for (let i = 0; i < WAVES; i++) {
        amplitudes[i] = base[i]! * scale;
        sum += amplitudes[i]!;
        slope += amplitudes[i]! * waves[i * 4 + 2]!;
      }
      // Acima de 1 a crista dobraria sobre si mesma, e haveria duas alturas no mesmo ponto.
      sea.steepness = Math.min(0.9, 0.75 / Math.max(slope, 1e-6));
      sea.ceiling = sum;
    },
    tap(x, z, strength) {
      let slot = 0;
      for (let i = 0; i < RINGS; i++) {
        if (rings[i * 4 + 3] === 0) {
          slot = i;
          break;
        }
        if (rings[i * 4 + 2]! > rings[slot * 4 + 2]!) slot = i;
      }
      rings[slot * 4] = x;
      rings[slot * 4 + 1] = z;
      rings[slot * 4 + 2] = 0;
      rings[slot * 4 + 3] = strength;
    },
    heightAt(x, z) {
      // A água anda para o lado: procura o vértice que foi parar em (x, z).
      let sx = x;
      let sz = z;
      for (let n = 0; n < 12; n++) {
        swell(sx, sz);
        const ex = x - dx - sx;
        const ez = z - dz - sz;
        sx += ex;
        sz += ez;
        if (ex * ex + ez * ez < 1e-4) break;
      }
      return height + ringsAt(x, z);
    },
    displace(x, z, out) {
      swell(x, z);
      out.set(x + dx, 0, z + dz);
      out.y = height + ringsAt(out.x, out.z);
      return out;
    },
  };
  sea.setScale(1);
  return sea;
}

function ringFade(age: number): number {
  return smoothstep(0, 0.3, age) * Math.exp(-age / 2) * (1 - smoothstep(RING_LIFE * 0.6, RING_LIFE, age));
}

const glsl = (n: number) => n.toFixed(6);

const SURFACE = /* glsl */ `
uniform vec4 uWaves[${WAVES}];
uniform float uAmplitudes[${WAVES}];
uniform vec4 uRings[${RINGS}];
uniform float uSteepness;
uniform vec2 uOrigin;

// Devolve a posição. slope é a inclinação real, e lost, o que as ondas já apagadas somariam de rugosidade.
vec3 surface(vec2 start, out vec2 slope, out float lost, out float fold, out float ring) {
  float dist = distance(start, uOrigin);
  float flatten = 1.0 - smoothstep(${glsl(FLAT_NEAR)}, ${glsl(FLAT_FAR)}, dist);
  vec3 p = vec3(start.x, 0.0, start.y);
  vec2 grad = vec2(0.0);
  float jxx = 1.0, jxz = 0.0, jzz = 1.0;
  lost = 0.0;
  for (int i = 0; i < ${WAVES}; i++) {
    vec2 dir = uWaves[i].xy;
    float k = uWaves[i].z;
    float reach = ${glsl(TAU)} / k;
    float keep = flatten * (1.0 - smoothstep(${glsl(FADE_NEAR)} * reach, ${glsl(FADE_FAR)} * reach, dist));
    float a = uAmplitudes[i] * keep;
    float phase = k * dot(dir, start) + uWaves[i].w;
    float s = sin(phase), c = cos(phase);
    p.xz += dir * uSteepness * a * c;
    p.y += a * s;
    grad += dir * k * a * c;
    float j = uSteepness * k * a * s;
    jxx -= dir.x * dir.x * j;
    jxz -= dir.x * dir.y * j;
    jzz -= dir.y * dir.y * j;
    float full = k * uAmplitudes[i];
    lost += 0.5 * full * full * (1.0 - keep * keep);
  }
  fold = jxx * jzz - jxz * jxz;
  slope = vec2(jzz * grad.x - jxz * grad.y, jxx * grad.y - jxz * grad.x) / max(fold, 0.1);

  ring = 0.0;
  for (int i = 0; i < ${RINGS}; i++) {
    vec4 tap = uRings[i];
    if (tap.w == 0.0) continue;
    float age = tap.z;
    vec2 away = p.xz - tap.xy;
    float r = sqrt(dot(away, away) + ${glsl(RING_CORE ** 2)});
    float u = r - ${glsl(RING_SPEED)} * age;
    float width = 4.0 + 1.2 * age;
    float life = smoothstep(0.0, 0.3, age) * exp(-age / 2.0) * (1.0 - smoothstep(${glsl(RING_LIFE * 0.6)}, ${glsl(RING_LIFE)}, age));
    float body = tap.w * life * exp(-u * u / (width * width));
    float c = cos(${glsl(RING_K)} * u);
    p.y += body * c;
    slope += away / r * body * (-2.0 * u / (width * width) * c - ${glsl(RING_K)} * sin(${glsl(RING_K)} * u));
    ring += body * max(c, 0.0);
  }
  return p;
}
`;

const VERTEX = /* glsl */ `
uniform float uYaw;
uniform float uHalfAngle;
uniform float uNear;
centroid varying vec3 vWorld;
centroid varying vec2 vStart;
centroid varying vec2 vSlope;
centroid varying vec3 vExtra;
${SURFACE}
void main() {
  // position.x: ângulo de -1 a 1. position.y: distância, em escala logarítmica até 900 e daí ao infinito.
  // As fileiras se concentram até 300, onde ficam os limites do mundo e onde as coisas boiam.
  float angle = uYaw + position.x * uHalfAngle;
  float dist = position.y < 0.86
    ? uNear * pow(300.0 / uNear, position.y / 0.86)
    : 300.0 * pow(3.0, (position.y - 0.86) / 0.14) * position.z;
  vStart = uOrigin + dist * vec2(cos(angle), sin(angle));
  float lost, fold, ring;
  vWorld = surface(vStart, vSlope, lost, fold, ring);
  vExtra = vec3(lost, fold, ring);
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
  // O mar passa do alcance da câmera; sem isto, seria cortado antes do horizonte.
  gl_Position.z = min(gl_Position.z, 0.99994 * gl_Position.w);
}
`;

const FRAGMENT = /* glsl */ `
uniform sampler2D uNoise;
uniform vec3 uRipples[${RIPPLES}];
uniform vec2 uDrift[${RIPPLES}];
uniform vec2 uPatchDrift;
uniform float uRippleSlope;
uniform float uPixel;
uniform float uFade;
uniform float uMoonlight;
uniform float uGlow;
uniform vec3 uHorizon;
uniform vec3 uMoon;
uniform int uLightCount;
uniform vec4 uLights[${LIGHTS}];
uniform vec3 uDeep;
uniform vec3 uLetter;
uniform vec3 uAccent;
uniform vec3 uBright;
centroid varying vec3 vWorld;
centroid varying vec2 vStart;
centroid varying vec2 vSlope;
centroid varying vec3 vExtra;

float square(float v) { return v * v; }

// Ruído de gradiente guardado em textura: valor em x, derivada em yz. scale é o tamanho do pixel, em células.
vec3 noise(vec2 p, float scale) {
  float lod = max(0.0, log2(scale * ${glsl(NOISE_SIZE / NOISE_CELLS)}) - 1.5);
  return (textureLod(uNoise, p / ${glsl(NOISE_CELLS)}, lod).xyz - ${glsl(128 / 255)}) * vec3(2.0, 5.0, 5.0);
}

// Quanto da superfície, com esta inclinação e rugosidade, espelha a luz para o olho.
float mirror(vec3 view, vec3 light, vec2 slope, float rough) {
  vec3 h = view + light;
  vec2 miss = -h.xz / max(h.y, 0.02) - slope;
  return exp(-dot(miss, miss) / (2.0 * rough));
}

// Do azul ao quase branco passando pelas cores do site: misturar direto com o branco daria cinza.
vec3 shine(vec3 base, float power) {
  float t = 1.0 - exp(-power);
  vec3 c = mix(base, uLetter, 0.85 * smoothstep(0.0, 0.5, t));
  c = mix(c, uAccent, smoothstep(0.3, 0.8, t));
  return mix(c, uBright, smoothstep(0.65, 1.0, t));
}

void main() {
  vec3 toEye = cameraPosition - vWorld;
  float dist = length(toEye);
  vec3 view = toEye / dist;
  // Comprimento do pixel deitado na onda. O que for menor que ele vira rugosidade, não serrilhado.
  float grazing = (view.y - dot(vSlope, view.xz)) / sqrt(1.0 + dot(vSlope, vSlope));
  float footprint = uPixel * dist / max(grazing, 0.3 * view.y + 0.002);

  vec3 region = noise(vStart * 0.017 + uPatchDrift, footprint * 0.017);
  float gust = clamp(0.8 + 0.9 * region.x, 0.35, 1.4);

  vec2 slope = vSlope;
  float rough = 0.0024 + vExtra.x;
  vec2 at = vStart;
  float foamNoise = 0.0;
  for (int i = 0; i < ${RIPPLES}; i++) {
    vec2 dir = uRipples[i].xy;
    vec2 side = vec2(-dir.y, dir.x);
    float f = uRipples[i].z;
    float amount = uRippleSlope * gust;
    float keep = 1.0 - smoothstep(0.3, 1.1, footprint * f);
    if (keep > 0.0) {
      // Cristas mais compridas que largas, como as do vento.
      vec3 n = noise(vec2(dot(dir, at), 0.5 * dot(side, at)) * f + uDrift[i], footprint * f);
      vec2 tilt = dir * n.y + side * 0.5 * n.z;
      slope += tilt * amount * keep;
      // Cada camada entorta a seguinte e desfaz qualquer alinhamento.
      at += tilt * 0.12 / f;
      foamNoise += n.x * keep;
    }
    rough += 0.24 * amount * amount * (1.0 - keep * keep);
  }

  // Onde a inclinação muda demais de um pixel ao outro, o brilho viraria pontinhos.
  vec2 bend = fwidth(slope);
  rough += min(0.12 * dot(bend, bend), 0.008);

  // Só dá para ver as faces voltadas para o olho. Sem isto, as cristas ao longe ganham um contorno pontilhado.
  float seen = view.y - dot(slope, view.xz);
  slope -= view.xz / max(dot(view.xz, view.xz), 0.05) * max(0.0, 0.06 - seen);

  vec3 normal = normalize(vec3(-slope.x, 1.0, -slope.y));
  float facing = clamp(dot(normal, view), 0.0, 1.0);
  // A rugosidade levanta o ângulo médio: de longe o mar nunca vira espelho.
  float fresnel = 0.02 + 0.98 * square(square(1.0 - facing)) / (1.0 + 5.0 * sqrt(rough));

  vec3 bounce = reflect(-view, normal);
  float up = clamp(abs(bounce.y) + 0.5 * sqrt(rough), 0.0, 1.0);
  vec3 sky = uHorizon * mix(1.25, 0.18, sqrt(up));
  float nearMoon = max(dot(bounce, uMoon), 0.0);
  sky += uAccent * 0.10 * uMoonlight * square(square(nearMoon) * square(nearMoon)) * nearMoon;

  // A crista é fina e deixa passar luz.
  float crest = smoothstep(-2.0, 4.0, vWorld.y);
  float lit = clamp(0.5 + 1.6 * (dot(normal, uMoon) - uMoon.y), 0.0, 1.0);
  vec3 color = mix(uDeep, uHorizon * 0.8, crest * crest * (0.25 + 0.75 * lit) + 0.12 * lit);
  color = mix(color, sky, fresnel);

  float light = 0.0;
  vec3 halo = vec3(0.0);
  for (int i = 0; i < uLightCount; i++) {
    float power = uLights[i].w;
    if (power <= 0.0) continue;
    vec3 ray = uLights[i].xyz - vWorld;
    float away = dot(ray, ray);
    vec3 l = ray * inversesqrt(max(away, 1e-4));
    l.y = max(l.y, 0.02);
    float streak = mirror(view, l, slope, rough + 0.004) / (1.0 + away / 450.0);
    // De frente a água espelha pouco: o reflexo se apaga ao chegar perto da câmera.
    streak *= 0.12 + 0.88 * square(1.0 - clamp(dot(normalize(view + l), view), 0.0, 1.0));
    halo += power * (uLetter * 0.30 / (1.0 + away / 22.0) + uLetter * 1.5 * streak);
    light += 1.6 * power * streak * streak;
  }
  color += halo * uGlow;

  // Espuma rala, só onde a onda aperta.
  float foam = smoothstep(0.80, 0.45, vExtra.y + 0.35 * foamNoise) * smoothstep(-0.05, 0.30, foamNoise);

  // O anel acende só onde a água já está arrepiada, para não virar um tubo liso.
  float crown = vExtra.z * vExtra.z * smoothstep(-0.25, 0.45, foamNoise);
  float far = dist / uFade;
  float fog = 1.0 - exp(-far * sqrt(far));
  color = mix(color, uHorizon, fog);

  float spread = rough + 0.0012;
  float path = mirror(view, uMoon, slope, spread) / (spread * 22.0);
  float tilted = 1.0 - clamp(dot(normalize(view + uMoon), view), 0.0, 1.0);
  path *= (0.06 + 0.94 * tilted * tilted * tilted) * smoothstep(-0.02, 0.06, uMoon.y);
  path *= uMoonlight * exp(-square(far / 2.2));

  // Soma que nunca passa do branco azulado.
  color = shine(color, path + 0.5 * light * uGlow + (0.32 * foam + 0.28 * crown) * exp(-far));
  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}
`;

/** Ruído de gradiente que se repete a cada 64 células. Em textura, sai bem mais barato que calcular em cada pixel. */
function noiseTexture(rng: Rng): DataTexture {
  const cells = NOISE_CELLS;
  const gx = new Float32Array(cells * cells);
  const gy = new Float32Array(cells * cells);
  for (let i = 0; i < gx.length; i++) {
    const angle = rng.range(0, TAU);
    gx[i] = Math.cos(angle);
    gy[i] = Math.sin(angle);
  }
  const byte = (v: number, range: number) => Math.min(255, Math.max(0, Math.round(128 + (v / range) * 255)));
  const data = new Uint8Array(NOISE_SIZE * NOISE_SIZE * 4);
  for (let py = 0, o = 0; py < NOISE_SIZE; py++) {
    const y = ((py + 0.5) / NOISE_SIZE) * cells;
    const iy = Math.floor(y);
    const fy = y - iy;
    const v = fy ** 3 * (fy * (fy * 6 - 15) + 10);
    const dv = 30 * fy * fy * (fy * (fy - 2) + 1);
    const top = iy * cells;
    const bottom = ((iy + 1) % cells) * cells;
    for (let px = 0; px < NOISE_SIZE; px++, o += 4) {
      const x = ((px + 0.5) / NOISE_SIZE) * cells;
      const ix = Math.floor(x);
      const fx = x - ix;
      const u = fx ** 3 * (fx * (fx * 6 - 15) + 10);
      const du = 30 * fx * fx * (fx * (fx - 2) + 1);
      const jx = (ix + 1) % cells;
      const [ax, bx, cx, dx] = [gx[top + ix]!, gx[top + jx]!, gx[bottom + ix]!, gx[bottom + jx]!];
      const [ay, by, cy, dy] = [gy[top + ix]!, gy[top + jx]!, gy[bottom + ix]!, gy[bottom + jx]!];
      const a = ax * fx + ay * fy;
      const b = bx * (fx - 1) + by * fy;
      const c = cx * fx + cy * (fy - 1);
      const d = dx * (fx - 1) + dy * (fy - 1);
      const twist = a - b - c + d;
      data[o] = byte(a + u * (b - a) + v * (c - a) + u * v * twist, 2);
      data[o + 1] = byte(ax + u * (bx - ax) + v * (cx - ax) + u * v * (ax - bx - cx + dx) + du * (v * twist + b - a), 5);
      data[o + 2] = byte(ay + u * (by - ay) + v * (cy - ay) + u * v * (ay - by - cy + dy) + dv * (u * twist + c - a), 5);
      data[o + 3] = 255;
    }
  }
  const texture = new DataTexture(data, NOISE_SIZE, NOISE_SIZE, RGBAFormat);
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/** Leque à frente da câmera: `x` é o ângulo, `y`, a distância, e `z` estica as últimas fileiras até o horizonte. */
function fan(columns: number, rows: number, beyond: number): BufferGeometry {
  const position = new Float32Array((columns + 1) * (rows + beyond + 1) * 3);
  const index = new Uint32Array(columns * (rows + beyond) * 6);
  let p = 0;
  let q = 0;
  for (let r = 0; r <= rows + beyond; r++) {
    for (let c = 0; c <= columns; c++) {
      position[p++] = (c / columns) * 2 - 1;
      position[p++] = Math.min(1, r / rows);
      position[p++] = 1.6 ** Math.max(0, r - rows);
    }
  }
  // Em faixas estreitas, a placa de vídeo ainda lembra da fileira anterior e não refaz cada vértice.
  for (let from = 0; from < columns; from += 10) {
    for (let r = 0; r < rows + beyond; r++) {
      for (let c = from; c < Math.min(columns, from + 10); c++) {
        const a = r * (columns + 1) + c;
        const b = a + columns + 1;
        index[q++] = a;
        index[q++] = a + 1;
        index[q++] = b;
        index[q++] = b;
        index[q++] = a + 1;
        index[q++] = b + 1;
      }
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(new BufferAttribute(index, 1));
  return geometry;
}

export const createMatter: CreateMatter = ({ scene, camera, renderer, rng: root, gesture, world, reducedMotion }) => {
  const rng = root.fork('water');
  const energy = Math.min(1, Math.max(0, gesture.energy));
  const sea = createSea(rng.fork('waves'), energy);
  const params = {
    waveHeight: 1,
    waveSpeed: 1,
    bassSwell: 0.6,
    ripples: 1,
    moonlight: 1,
    letterGlow: 1,
    touchHeight: 1.7,
    fadeDistance: 420,
  };

  const drift = new Float32Array(RIPPLES * 2);
  const driftSpeed = new Float32Array(RIPPLES * 2);
  const ripples = new Float32Array(RIPPLES * 3);
  const small = rng.fork('ripples');
  let frequency = 0.17;
  for (let i = 0; i < RIPPLES; i++) {
    const angle = sea.wind + small.range(-0.75, 0.75);
    ripples.set([Math.cos(angle), Math.sin(angle), frequency], i * 3);
    drift.set([small.range(0, 256), small.range(0, 256)], i * 2);
    driftSpeed.set([-1.1 * Math.sqrt(frequency), small.range(-0.35, 0.35) * Math.sqrt(frequency)], i * 2);
    frequency *= small.range(1.85, 2.2);
  }

  const lights = new Float32Array(LIGHTS * 4);
  const origin = new Vector2();
  const patchDrift = new Vector2(small.range(0, 256), small.range(0, 256));
  const uniforms = {
    uWaves: { value: sea.waves },
    uAmplitudes: { value: sea.amplitudes },
    uRings: { value: sea.rings },
    uSteepness: { value: 0 },
    uOrigin: { value: origin },
    uYaw: { value: 0 },
    uHalfAngle: { value: 1 },
    uNear: { value: 10 },
    uNoise: { value: noiseTexture(rng.fork('noise')) },
    uRipples: { value: ripples },
    uDrift: { value: drift },
    uPatchDrift: { value: patchDrift },
    uRippleSlope: { value: 0 },
    uPixel: { value: 0.001 },
    uFade: { value: params.fadeDistance },
    uMoonlight: { value: 1 },
    uGlow: { value: 1 },
    // Os próprios objetos de `space`: se o céu mudar, o mar acompanha.
    uHorizon: { value: world.space?.horizonColor ?? new Color(0x023e7d) },
    uMoon: { value: world.space?.moonDirection ?? new Vector3(0, 0.4, -0.9).normalize() },
    uLightCount: { value: 0 },
    uLights: { value: lights },
    uDeep: { value: new Color(0x011c3f) },
    uLetter: { value: new Color(0x3597ff) },
    uAccent: { value: new Color(0x85c0ff) },
    uBright: { value: new Color(0xcfe6ff) },
  };

  const mesh = new Mesh(
    fan(170, 350, 8),
    new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT }),
  );
  mesh.name = 'water';
  mesh.frustumCulled = false;
  scene.add(mesh);

  const forward = new Vector3();
  const buffer = new Vector2();
  /** Abre o leque só no que a câmera enxerga, para a malha gastar os vértices onde aparecem. */
  const follow = (eye: PerspectiveCamera) => {
    eye.getWorldDirection(forward);
    const x = eye.matrixWorld.elements[12]!;
    const y = Math.max(1, eye.matrixWorld.elements[13]!);
    const z = eye.matrixWorld.elements[14]!;
    origin.set(x, z);
    sea.originX = x;
    sea.originZ = z;
    uniforms.uYaw.value = Math.atan2(forward.z, forward.x);

    const tanV = Math.tan((eye.fov * Math.PI) / 360);
    const down = Math.asin(Math.min(1, Math.max(-1, -forward.y)));
    // Nos cantos de baixo o leque precisa ser mais aberto que no meio da tela.
    const ahead = Math.cos(down) - tanV * Math.sin(Math.max(0, down));
    const half = ahead > 0.05 ? Math.atan2(tanV * eye.aspect, ahead) * 1.05 + 0.06 : Math.PI;
    uniforms.uHalfAngle.value = Math.min(Math.PI, half);
    const steepest = down + (eye.fov * Math.PI) / 360;
    const nearest = steepest < 1.5 ? y / Math.tan(Math.max(0.02, steepest)) : 0;
    uniforms.uNear.value = Math.min(200, Math.max(0.5, nearest * 0.7 - 4));
    uniforms.uPixel.value = (2 * tanV) / Math.max(1, renderer.getDrawingBufferSize(buffer).y);
  };
  mesh.onBeforeRender = (_renderer, _scene, eye) => follow(eye as PerspectiveCamera);

  /** Em tela em pé, ondas inteiras escondiam as letras. */
  const portrait = () => (camera.aspect < 1 ? 0.5 : 1);
  let upright = portrait();
  let bass = 0;
  const calm = reducedMotion ? 0.6 : 1;
  const applyScale = () => {
    sea.setScale(params.waveHeight * upright * calm * (1 + params.bassSwell * bass));
    uniforms.uSteepness.value = sea.steepness;
  };
  applyScale();
  camera.updateMatrixWorld();
  follow(camera);

  const direction = new Vector3();

  return {
    params,
    heightAt: sea.heightAt,
    raycast(clientX, clientY, out) {
      const box = renderer.domElement.getBoundingClientRect();
      camera.updateMatrixWorld();
      const eye = out.setFromMatrixPosition(camera.matrixWorld);
      const { x: ox, y: oy, z: oz } = eye;
      direction
        .set(((clientX - box.left) / box.width) * 2 - 1, 1 - ((clientY - box.top) / box.height) * 2, 0.5)
        .unproject(camera)
        .sub(eye)
        .normalize();
      if (direction.y < 0) {
        // Longe o bastante para alcançar qualquer canto dos limites do mundo, e não mais que isso.
        const reach = Math.hypot(
          oy,
          Math.max(ox - BOUNDS.minX, BOUNDS.maxX - ox),
          Math.max(oz - BOUNDS.minZ, BOUNDS.maxZ - oz),
        );
        const top = sea.ceiling + 2 * params.touchHeight;
        let t = Math.max(0, (oy - top) / -direction.y);
        const end = Math.min(reach, (oy + top) / -direction.y);
        const stride = Math.max(0.75, (end - t) / 120);
        const above = (d: number) =>
          oy + direction.y * d - sea.heightAt(ox + direction.x * d, oz + direction.z * d);
        let before = t;
        while (t < end && above(t) > 0) {
          before = t;
          t = Math.min(end, t + stride);
        }
        if (t < reach && above(t) <= 0) {
          for (let n = 0; n < 9; n++) {
            const middle = (before + t) / 2;
            if (above(middle) > 0) before = middle;
            else t = middle;
          }
          out.set(ox + direction.x * t, 0, oz + direction.z * t);
          out.y = sea.heightAt(out.x, out.z);
          return out;
        }
      }
      return out.addScaledVector(direction, SKY_REACH);
    },
    tap(point, strength) {
      // Toque no céu não mexe na água.
      if (strength <= 0 || point.y > sea.heightAt(point.x, point.z) + 8) return;
      sea.tap(point.x, point.z, params.touchHeight * Math.min(1.2, strength));
    },
    setGlow(i, x, y, z, intensity) {
      if (i < 0 || i >= LIGHTS) return;
      lights[i * 4] = x;
      lights[i * 4 + 1] = y;
      lights[i * 4 + 2] = z;
      lights[i * 4 + 3] = intensity;
      let lit = LIGHTS;
      while (lit > 0 && !(lights[lit * 4 - 1]! > 0)) lit--;
      uniforms.uLightCount.value = lit;
    },
    update({ dt, audio }) {
      const pace = params.waveSpeed * (reducedMotion ? 0.4 : 1);
      sea.advance(dt, pace);

      // Sobe em meio segundo e desce em dois: o mar respira com o grave, não treme com ele.
      const target = reducedMotion ? 0 : Math.min(1, Math.max(0, audio.bass));
      bass += (target - bass) * (1 - Math.exp(-dt / (target > bass ? 0.5 : 1.8)));
      upright += (portrait() - upright) * (1 - Math.exp(-dt / 0.4));
      applyScale();

      for (let i = 0; i < RIPPLES * 2; i++) drift[i] = (drift[i]! + driftSpeed[i]! * pace * dt) % 256;
      patchDrift.x = (patchDrift.x + 0.02 * pace * dt) % 256;
      uniforms.uRippleSlope.value = params.ripples * (0.13 + 0.12 * energy);
      uniforms.uFade.value = params.fadeDistance;
      uniforms.uMoonlight.value = params.moonlight;
      uniforms.uGlow.value = params.letterGlow;
      follow(camera);
    },
    dispose: () => disposeTree(mesh),
  };
};
