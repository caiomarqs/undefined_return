// O mar em linhas (#514): uma superfície chapada, da cor do fundo, desenhada só por contorno.
// A malha é fixa e tem o tamanho do mundo. Como não depende da câmera, `heightAt` bate com ela de qualquer ângulo.
import { BufferAttribute, BufferGeometry, Color, Mesh, ShaderMaterial, Vector2, Vector3 } from 'three';
import { BOUNDS, type CreateMatter, type Rng, SKY_REACH } from '../../core/contract';
import { disposeTree } from '../../core/dispose';

const WAVES = 6;
const RINGS = 8;
const PULSES = 3;
const LIGHTS = 16;
const TAU = Math.PI * 2;

/** Meio e metade do tamanho dos limites do mundo. */
const CENTER_X = (BOUNDS.minX + BOUNDS.maxX) / 2;
const CENTER_Z = (BOUNDS.minZ + BOUNDS.maxZ) / 2;
const HALF_X = (BOUNDS.maxX - BOUNDS.minX) / 2;
const HALF_Z = (BOUNDS.maxZ - BOUNDS.minZ) / 2;
/** Fora dos limites a malha rareia, e cada onda baixa em 3 comprimentos dela: as curtas somem antes. */
const CALM_WAVES = 3;

const RING_LIFE = 6;
const RING_SPEED = 13;
const RING_K = TAU / 14;
/** Arredonda o centro do anel. Sem isto, nasce ali um bico que a malha não consegue desenhar. */
const RING_CORE = 4.5;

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
  /** Posições de `rings` a percorrer: depois da última em uso, não há nada. */
  ringCount: number;
  /** Altura que as ondas, sem os anéis, não ultrapassam. */
  ceiling: number;
  /** Move as fases e os anéis. A altura não entra na fase, então mudar `scale` nunca dá salto. */
  advance(dt: number, speed: number): void;
  setScale(scale: number): void;
  tap(x: number, z: number, strength: number): void;
  heightAt(x: number, z: number): number;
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
  // Na diagonal em relação à palavra: de frente, as cristas não viram faixas paralelas ao horizonte.
  const wind = Math.PI / 2 + rng.range(0.3, 0.95) * (rng.chance(0.5) ? 1 : -1);
  let length = (34 + 42 * e) * rng.range(0.9, 1.1);
  for (let i = 0; i < WAVES; i++) {
    const spread = 0.25 + 0.95 * (i / (WAVES - 1));
    const angle = wind + spread * rng.range(-1, 1);
    const k = TAU / length;
    waves[i * 4] = Math.cos(angle);
    waves[i * 4 + 1] = Math.sin(angle);
    waves[i * 4 + 2] = k;
    omega[i] = Math.sqrt(9 * k);
    phase[i] = rng.range(0, TAU);
    waves[i * 4 + 3] = phase[i]!;
    base[i] = ((0.022 + 0.105 * e ** 1.2) * rng.range(0.8, 1.2)) / k;
    length = Math.max(11, length * rng.range(0.64, 0.74));
  }

  const sea: Sea = {
    waves,
    amplitudes,
    rings,
    ringCount: 0,
    ceiling: 0,
    advance(dt, speed) {
      for (let i = 0; i < WAVES; i++) {
        phase[i] = (phase[i]! - omega[i]! * speed * dt) % TAU;
        waves[i * 4 + 3] = phase[i]!;
      }
      sea.ringCount = 0;
      for (let i = 0; i < RINGS; i++) {
        if (rings[i * 4 + 3] === 0) continue;
        rings[i * 4 + 2]! += dt;
        if (rings[i * 4 + 2]! >= RING_LIFE) rings[i * 4 + 3] = 0;
        else sea.ringCount = i + 1;
      }
    },
    setScale(scale) {
      sea.ceiling = 0;
      for (let i = 0; i < WAVES; i++) {
        amplitudes[i] = base[i]! * scale;
        sea.ceiling += amplitudes[i]!;
      }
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
      sea.ringCount = Math.max(sea.ringCount, slot + 1);
    },
    heightAt(x, z) {
      let y = 0;
      const outside = Math.hypot(Math.max(0, Math.abs(x - CENTER_X) - HALF_X), Math.max(0, Math.abs(z - CENTER_Z) - HALF_Z));
      for (let i = 0; i < WAVES; i++) {
        const w = i * 4;
        const k = waves[w + 2]!;
        const keep = 1 - smoothstep(0, (CALM_WAVES * TAU) / k, outside);
        y += keep * amplitudes[i]! * Math.sin(k * (waves[w]! * x + waves[w + 1]! * z) + waves[w + 3]!);
      }
      for (let i = 0; i < sea.ringCount; i++) {
        const strength = rings[i * 4 + 3]!;
        if (strength === 0) continue;
        const age = rings[i * 4 + 2]!;
        const u = Math.hypot(x - rings[i * 4]!, z - rings[i * 4 + 1]!, RING_CORE) - RING_SPEED * age;
        const width = 5 + 1.2 * age;
        y += strength * ringFade(age) * Math.exp(-(u * u) / (width * width)) * Math.cos(RING_K * u);
      }
      return y;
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
uniform int uRingCount;
const vec2 CENTER = vec2(${glsl(CENTER_X)}, ${glsl(CENTER_Z)});

float ringFade(float age) {
  return smoothstep(0.0, 0.3, age) * exp(-age / 2.0) * (1.0 - smoothstep(${glsl(RING_LIFE * 0.6)}, ${glsl(RING_LIFE)}, age));
}

// slope só interessa ao vértice; no pixel, o compilador descarta a conta.
float seaHeight(vec2 p, out vec2 slope) {
  float y = 0.0;
  slope = vec2(0.0);
  float outside = length(max(abs(p - CENTER) - vec2(${glsl(HALF_X)}, ${glsl(HALF_Z)}), 0.0));
  for (int i = 0; i < ${WAVES}; i++) {
    float k = uWaves[i].z, phase = k * dot(uWaves[i].xy, p) + uWaves[i].w;
    float a = uAmplitudes[i] * (1.0 - smoothstep(0.0, ${glsl(CALM_WAVES * TAU)} / k, outside));
    y += a * sin(phase);
    slope += uWaves[i].xy * k * a * cos(phase);
  }
  for (int i = 0; i < uRingCount; i++) {
    vec4 tap = uRings[i];
    vec2 away = p - tap.xy;
    float r = length(vec3(away, ${glsl(RING_CORE)}));
    float u = r - ${glsl(RING_SPEED)} * tap.z;
    float width = 5.0 + 1.2 * tap.z;
    float body = tap.w * ringFade(tap.z) * exp(-u * u / (width * width));
    float c = cos(${glsl(RING_K)} * u);
    y += body * c;
    slope -= away / r * body * (2.0 * u / (width * width) * c + ${glsl(RING_K)} * sin(${glsl(RING_K)} * u));
  }
  return y;
}
`;

const VERTEX = /* glsl */ `
uniform vec4 uLights[${LIGHTS}];
uniform float uGlow;
varying vec3 vWorld;
varying float vGlow, vFacing;
${SURFACE}
void main() {
  vec2 slope;
  vWorld = vec3(position.x, seaHeight(position.xz, slope), position.z);
  vec3 view = normalize(cameraPosition - vWorld);
  vFacing = view.y - dot(slope, view.xz);
  // A luz de cada letra é larga e suave: por vértice, sai de graça para o pixel.
  vGlow = 0.0;
  for (int i = 0; i < ${LIGHTS}; i++) {
    vec3 away = uLights[i].xyz - vWorld;
    vGlow += uLights[i].w * exp(-dot(away.xz, away.xz) / 70.0) / (1.0 + away.y * away.y / 150.0);
  }
  // Sozinha, acende as linhas até perto da cor de ação, que fica para a batida e o toque.
  vGlow = 0.6 * (1.0 - exp(-1.2 * vGlow * uGlow));
  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);
}
`;

const FRAGMENT = /* glsl */ `
uniform int uPattern;
uniform float uLevel, uPixel, uWidth, uDensity, uReach, uLight, uTurn, uCeiling, uShear;
uniform vec2 uPulses[${PULSES}];
uniform vec2 uHeart;
uniform vec3 uFill, uStructure, uForm, uAction;
varying vec3 vWorld;
varying float vGlow, vFacing;
${SURFACE}

float seaHeight(vec2 p) {
  vec2 slope;
  return seaHeight(p, slope);
}

// Quanto do pixel a linha cobre. f cresce 1 a cada linha e px é quanto ele cresce por pixel.
// Antes de duas linhas caberem no mesmo pixel, elas somem: é o que evita moiré e cintilação.
float stroke(float f, float px) {
  // Sem inclinação nenhuma não há onde passar uma linha.
  if (px < 1e-5) return 0.0;
  float away = abs(fract(f - 0.5) - 0.5) / px;
  return clamp(uWidth * 0.5 + 0.5 - away, 0.0, 1.0) * (1.0 - smoothstep(0.16, 0.34, px * uWidth));
}

float slopeOf(float f) { return length(vec2(dFdx(f), dFdy(f))); }

// x: quanto a linha aparece. y: de 0, estrutura, a 0.5, forma.
vec2 over(vec2 under, float cover, float tone) {
  return vec2(max(under.x, cover), mix(under.y, tone, cover));
}

// Curvas de nível. A escala se refina de perto e rareia ao longe, como a de um mapa: a cada 4 linhas, uma mestra.
// lod inteiro muda de escala; no caminho, as linhas menores se apagam e a mestra vira comum.
vec2 contours(float f, float px, float foot) {
  float lod = max(-1.0, 0.5 * log2(foot * 4.0));
  float size = exp2(-2.0 * floor(lod));
  float t = smoothstep(0.35, 1.0, fract(lod));
  vec2 ink = vec2(stroke(f * size, px * size) * (1.0 - t), 0.0);
  ink = over(ink, stroke(f * size / 4.0, px * size / 4.0), 0.5 * (1.0 - t));
  return over(ink, stroke(f * size / 16.0, px * size / 16.0), 0.5);
}

// Perfis paralelos: linhas iguais entre si. Ao longe, somem uma sim, outra não.
float profiles(float f, float foot) {
  float lod = max(-1.0, log2(foot * 3.5));
  float size = exp2(-floor(lod));
  float px = slopeOf(f) * size;
  return max(stroke(f * size, px) * (1.0 - smoothstep(0.35, 1.0, fract(lod))), stroke(f * size / 2.0, px / 2.0));
}

// Trilhas: o mar em células, e uma linha só onde a altura muda de degrau entre duas vizinhas.
vec2 traces(vec2 p, vec2 pace, float grow) {
  float size = 1.6 / uDensity * grow, unit = uLevel * grow;
  vec2 q = p / size;
  vec2 px = pace / size;
  vec2 cell = floor(q);
  vec2 f = q - cell - 0.5;
  float here = seaHeight((cell + 0.5) * size) / unit;
  vec2 ink = vec2(0.0);
  for (int i = 0; i < 2; i++) {
    vec2 axis = i == 0 ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
    float side = dot(f, axis);
    float next = seaHeight((cell + 0.5 + axis * sign(side)) * size) / unit;
    float top = max(here, next), low = min(here, next), level = floor(top);
    // Quem mal passou do degrau aparece aos poucos: a linha troca de lugar sem piscar.
    float sure = level > low ? smoothstep(0.0, 0.04, min(top - level, level - low)) : 0.0;
    float away = (0.5 - abs(side)) / dot(px, axis);
    float cover = clamp(uWidth * 0.5 + 0.5 - away, 0.0, 1.0) * sure;
    ink = over(ink, cover, mod(level, 3.0) == 0.0 ? 0.5 : 0.0);
  }
  ink.x *= 1.0 - smoothstep(0.2, 0.5, max(px.x, px.y) * uWidth);
  return ink;
}

// As três intensidades: 0 estrutura, 0.5 forma, 1 ação.
vec3 ramp(float tone) {
  return mix(mix(uStructure, uForm, min(1.0, tone * 2.0)), uAction, clamp(tone * 2.0 - 1.0, 0.0, 1.0));
}

void main() {
  vec2 p = vWorld.xz;
  vec3 eye = cameraPosition - vWorld;
  float dist = length(eye);
  // Tamanho do pixel deitado no mar liso: muda devagar, e a escala das linhas muda com ele, não com cada onda.
  float foot = uDensity * uPixel * dist / max(eye.y / dist, 0.03);

  vec2 ink;
  if (uPattern == 0) {
    float f = seaHeight(p) / uLevel;
    ink = contours(f, slopeOf(f), foot);
  } else if (uPattern == 1) {
    // Cada linha se desloca com a altura, como a agulha de um registrador: assim o perfil também se lê de cima.
    float y = seaHeight(p);
    vec2 f = (p + y * uShear) / 2.0 * uDensity;
    float cover = mix(profiles(f.y, foot), profiles(f.x, foot), uTurn);
    ink = vec2(cover, 0.5 * smoothstep(-0.5, 0.6, y / uCeiling));
  } else {
    // Ao longe, células e degraus dobram juntos. Só na passagem é preciso desenhar os dois tamanhos.
    float lod = max(-1.0, log2(foot * 7.0)), t = smoothstep(0.7, 1.0, fract(lod));
    // Medido fora do if: lá dentro, a placa de vídeo não garante as derivadas.
    vec2 pace = vec2(slopeOf(p.x), slopeOf(p.y));
    ink = traces(p, pace, exp2(floor(lod)));
    if (t > 0.0) ink = mix(ink, traces(p, pace, exp2(floor(lod) + 1.0)), t);
  }

  float world = distance(p, CENTER);
  // Na quina de uma crista a face está de lado, e a linha viraria um pontilhado.
  ink.x *= (1.0 - smoothstep(uReach * 0.5, uReach, world)) * smoothstep(0.01, 0.05, vFacing);

  // A batida sai da palavra e corre pelas linhas: frente nítida, cauda curta.
  float heat = vGlow;
  float gone = distance(p, uHeart);
  for (int i = 0; i < ${PULSES}; i++) {
    float behind = uPulses[i].x - gone;
    heat += uPulses[i].y * smoothstep(-1.5, 0.0, behind) * exp(-max(behind, 0.0) / 9.0);
  }

  vec3 color = mix(uFill, ramp(ink.y + heat), min(1.0, ink.x * uLight * (1.0 + heat)));

  // O anel: um traço na frente da onda e dois atrás, cada um mais fraco. Enfraquecer é descer na escala de azuis.
  for (int i = 0; i < uRingCount; i++) {
    vec4 tap = uRings[i];
    float r = distance(p, tap.xy) - ${glsl(RING_SPEED)} * tap.z;
    float px = slopeOf(r);
    float life = min(1.0, tap.w) * smoothstep(0.0, 0.1, tap.z) * (1.0 - smoothstep(${glsl(RING_LIFE * 0.35)}, ${glsl(RING_LIFE)}, tap.z));
    for (int k = 0; k < 3; k++) {
      float back = float(k) * 2.5;
      if (back > ${glsl(RING_SPEED)} * tap.z) break;
      float cover = clamp(uWidth * 0.65 + 0.5 - abs(r + back) / px, 0.0, 1.0);
      if (k > 0) cover *= 1.0 - smoothstep(0.1, 0.3, px / 2.5);
      float tone = life * (1.0 - 0.4 * float(k));
      color = mix(color, ramp(tone), cover * min(1.0, tone * 3.0));
    }
  }

  gl_FragColor = vec4(color, 1.0);
  #include <colorspace_fragment>
}
`;

/** Pontos de um eixo: passo fixo de `from` a `to` e, para fora, passos cada vez maiores até a borda do mundo. */
function axis(from: number, to: number, step: number, beyond: number, growth: number): number[] {
  const count = Math.round((to - from) / step);
  const points = Array.from({ length: count + 1 }, (_, i) => from + ((to - from) * i) / count);
  for (let i = 1, reach = 0; reach < beyond; i++) {
    reach += step * growth ** i;
    points.push(to + reach);
    points.unshift(from - reach);
  }
  return points;
}

/** Fina dentro de `BOUNDS`, onde as coisas boiam, e larga dali até onde as linhas já se apagaram. */
function seaMesh(): BufferGeometry {
  const xs = axis(BOUNDS.minX - 2, BOUNDS.maxX + 2, 1.65, 140, 1.085);
  const zs = axis(BOUNDS.minZ - 2, BOUNDS.maxZ + 2, 1.65, 165, 1.085);
  const position = new Float32Array(xs.length * zs.length * 3);
  let p = 0;
  for (const z of zs) {
    for (const x of xs) {
      position[p] = x;
      position[p + 2] = z;
      p += 3;
    }
  }
  const index: number[] = [];
  for (let r = 0; r < zs.length - 1; r++) {
    for (let c = 0; c < xs.length - 1; c++) {
      const a = r * xs.length + c;
      const b = a + xs.length;
      // Diagonais alternadas: a malha não ganha um sentido, e a silhueta das cristas fica igual de todo lado.
      if ((r + c) & 1) index.push(a, b, a + 1, a + 1, b, b + 1);
      else index.push(a, b, b + 1, a, b + 1, a + 1);
    }
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(position, 3));
  geometry.setIndex(new BufferAttribute(new Uint32Array(index), 1));
  return geometry;
}

export const createMatter: CreateMatter = ({ scene, camera, renderer, rng: root, gesture, world, hour, reducedMotion }) => {
  const rng = root.fork('water');
  const sea = createSea(rng.fork('waves'), gesture.energy);
  const params = {
    /** 0 curvas de nível, 1 perfis paralelos, 2 trilhas. */
    pattern: 1,
    waveHeight: 1,
    waveSpeed: 1,
    bassSwell: 0.6,
    lineWidth: 1.2,
    lineDensity: 1,
    lineLight: 1,
    letterGlow: 1,
    beatPulse: 1,
    touchHeight: 1.7,
    worldSize: 210,
  };
  const swell = sea.ceiling;
  /** Quanto a altura desloca os perfis. Num mar íngreme, menos, ou as linhas passariam umas por cima das outras. */
  let steepest = 0;
  for (let i = 0; i < WAVES; i++) steepest += sea.amplitudes[i]! * sea.waves[i * 4 + 2]!;
  const shear = Math.min(2.4, 0.6 / steepest);
  /** O único sinal da hora: linhas um pouco mais claras de dia. */
  const daylight = 1 - 0.1 * Math.cos((hour / 24) * TAU);

  const lights = new Float32Array(LIGHTS * 4);
  const pulses = new Float32Array(PULSES * 2);
  const heart = new Vector2();
  const uniforms = {
    uWaves: { value: sea.waves },
    uAmplitudes: { value: sea.amplitudes },
    uRings: { value: sea.rings },
    uRingCount: { value: 0 },
    uLights: { value: lights },
    uPulses: { value: pulses },
    uHeart: { value: heart },
    uGlow: { value: 1 },
    uPattern: { value: params.pattern },
    uLevel: { value: 1 },
    uPixel: { value: 0.001 },
    uWidth: { value: 1 },
    uDensity: { value: 1 },
    uReach: { value: params.worldSize },
    uLight: { value: 1 },
    uTurn: { value: 0 },
    uCeiling: { value: 1 },
    uShear: { value: shear },
    // O próprio objeto de `space`: a superfície é da cor do fundo.
    uFill: { value: world.space?.horizonColor ?? new Color(0x023e7d) },
    uStructure: { value: new Color(0x1170e1) },
    uForm: { value: new Color(0x61a8fb) },
    uAction: { value: new Color(0xcfe6ff) },
  };

  const mesh = new Mesh(seaMesh(), new ShaderMaterial({ uniforms, vertexShader: VERTEX, fragmentShader: FRAGMENT }));
  mesh.name = 'water';
  mesh.frustumCulled = false;
  scene.add(mesh);

  const buffer = new Vector2();
  const apply = () => {
    const scale = params.waveHeight * upright * calm * (1 + params.bassSwell * bass);
    sea.setScale(scale);
    renderer.getDrawingBufferSize(buffer);
    uniforms.uRingCount.value = sea.ringCount;
    uniforms.uPattern.value = Math.round(params.pattern);
    uniforms.uPixel.value = (2 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, buffer.y);
    // Nunca abaixo de um pixel de verdade: com a resolução reduzida, a linha afina e some aos pedaços.
    uniforms.uWidth.value = Math.max(1, params.lineWidth * renderer.getPixelRatio());
    uniforms.uDensity.value = params.lineDensity;
    // Mais linhas num mar bravo, mas não na mesma proporção: a calma também precisa se ler.
    uniforms.uLevel.value = (0.12 + 0.13 * swell * upright) / params.lineDensity;
    uniforms.uReach.value = params.worldSize;
    uniforms.uLight.value = params.lineLight * daylight;
    uniforms.uGlow.value = params.letterGlow;
    uniforms.uCeiling.value = Math.max(0.05, sea.ceiling);
  };

  /** Em tela em pé, ondas inteiras escondiam as letras. */
  const portrait = () => (camera.aspect < 1 ? 0.5 : 1);
  let upright = portrait();
  let bass = 0;
  let lastBeat = 0;
  let sinceBeat = 1;
  let sideways = false;
  const calm = reducedMotion ? 0.6 : 1;
  apply();

  /** Um pulso novo ocupa o lugar do que já foi mais longe. */
  const pulse = (strength: number) => {
    let slot = 0;
    for (let i = 0; i < PULSES; i++) {
      if (pulses[i * 2 + 1] === 0) {
        slot = i;
        break;
      }
      if (pulses[i * 2]! > pulses[slot * 2]!) slot = i;
    }
    pulses[slot * 2] = 0;
    pulses[slot * 2 + 1] = strength;
    heart.set(0, 0);
    const layout = world.space?.layout;
    if (layout?.length) for (const slot of layout) heart.y += slot.z / layout.length;
  };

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
      // Longe o bastante para alcançar qualquer canto dos limites do mundo, e não mais que isso.
      const reach = Math.hypot(
        oy,
        Math.max(ox - BOUNDS.minX, BOUNDS.maxX - ox),
        Math.max(oz - BOUNDS.minZ, BOUNDS.maxZ - oz),
      );
      // Só procura na camada onde pode haver onda. Rente à água, até um raio que sobe pode bater numa crista.
      const top = sea.ceiling + (sea.ringCount > 0 ? 2 * params.touchHeight : 0);
      const down = -direction.y;
      const enter = down > 0 ? Math.max(0, (oy - top) / down) : oy > top ? Infinity : 0;
      const leave = Math.min(reach, down > 0 ? (oy + top) / down : down < 0 ? (oy - top) / down : reach);
      if (enter <= leave) {
        const above = (d: number) => oy + direction.y * d - sea.heightAt(ox + direction.x * d, oz + direction.z * d);
        const stride = Math.max(0.75, (leave - enter) / 160);
        let before = enter;
        let t = enter;
        while (t < leave && above(t) > 0) {
          before = t;
          t = Math.min(leave, t + stride);
        }
        if (above(t) <= 1e-6) {
          for (let n = 0; n < 12; n++) {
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
      // Toque no ar não mexe na água.
      if (strength <= 0 || point.y > sea.heightAt(point.x, point.z) + 8) return;
      sea.tap(point.x, point.z, params.touchHeight * Math.min(1.2, strength));
    },
    setGlow(i, x, y, z, intensity) {
      if (i < 0 || i >= LIGHTS) return;
      lights[i * 4] = x;
      lights[i * 4 + 1] = y;
      lights[i * 4 + 2] = z;
      lights[i * 4 + 3] = intensity;
    },
    update({ dt, audio }) {
      sea.advance(dt, params.waveSpeed * (reducedMotion ? 0.4 : 1));

      // Sobe em meio segundo e desce em dois: o mar respira com o grave, não treme com ele.
      const target = reducedMotion ? 0 : Math.min(1, Math.max(0, audio.bass));
      bass += (target - bass) * (1 - Math.exp(-dt / (target > bass ? 0.5 : 1.8)));
      upright += (portrait() - upright) * (1 - Math.exp(-dt / 0.4));

      // A batida chega como um pico que decai. O pulso parte só na subida.
      sinceBeat += dt;
      if (!reducedMotion && audio.beat - lastBeat > 0.12 && sinceBeat > 0.2) {
        pulse(Math.min(1, audio.beat) * params.beatPulse);
        sinceBeat = 0;
      }
      lastBeat = audio.beat;
      for (let i = 0; i < PULSES; i++) {
        if (pulses[i * 2 + 1] === 0) continue;
        pulses[i * 2]! += 95 * dt;
        pulses[i * 2 + 1]! *= Math.exp(-dt / 1.1);
        if (pulses[i * 2]! > params.worldSize * 1.3) pulses[i * 2 + 1] = 0;
      }

      // Os perfis correm sempre atravessados em relação a quem olha. Viram com folga, para não hesitar na diagonal.
      const e = camera.matrixWorld.elements;
      const lookX = Math.abs(e[8]!) + Math.abs(e[4]!);
      const lookZ = Math.abs(e[10]!) + Math.abs(e[6]!);
      if (lookX > lookZ * 1.25) sideways = true;
      else if (lookZ > lookX * 1.25) sideways = false;
      uniforms.uTurn.value += ((sideways ? 1 : 0) - uniforms.uTurn.value) * (reducedMotion ? 1 : 1 - Math.exp(-dt / 0.18));
      apply();
    },
    dispose: () => disposeTree(mesh),
  };
};
