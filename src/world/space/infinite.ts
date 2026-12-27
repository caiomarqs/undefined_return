// Espaço infinito: céu, luz e câmera (#553). Só um azul; a hora muda a claridade, nunca a matiz.
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  Mesh,
  OneFactor,
  OneMinusSrcColorFactor,
  PerspectiveCamera,
  Points,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
} from 'three';
import { type CreateSpace, type Rng, WORD } from '../../core/contract';
import { disposeTree } from '../../core/dispose';

// ---------------------------------------------------------------------------
// Cor por hora

export interface Palette {
  horizon: Color;
  mid: Color;
  zenith: Color;
  /** 0 a 1. */
  stars: number;
  moon: number;
  light: number;
  ambient: number;
}

const tone = (
  hour: number,
  horizon: number,
  mid: number,
  zenith: number,
  stars: number,
  moon: number,
  light: number,
  ambient: number,
) => ({
  hour,
  palette: { horizon: new Color(horizon), mid: new Color(mid), zenith: new Color(zenith), stars, moon, light, ambient },
});

/** Cada parte do dia no seu auge. Entre uma e outra, a passagem é contínua. */
const DAY = [
  tone(3, 0x023163, 0x012143, 0x011224, 1, 1, 0.92, 0.82), // madrugada
  tone(8, 0x1b66b6, 0x08498f, 0x033870, 0.22, 0.72, 1.1, 1.2), // manhã
  tone(14, 0x115aa9, 0x094c96, 0x084284, 0.08, 0.6, 1.15, 1.25), // tarde
  tone(18.5, 0x2270c4, 0x033f7f, 0x012042, 0.55, 0.9, 1, 0.95), // entardecer
  tone(22, 0x023e7d, 0x012b57, 0x011933, 0.85, 1, 1, 0.92), // noite
] as const;

export function createPalette(): Palette {
  return { horizon: new Color(), mid: new Color(), zenith: new Color(), stars: 0, moon: 0, light: 0, ambient: 0 };
}

/** Escreve em `out` as cores da hora, de 0 a 24. */
export function paletteAt(hour: number, out: Palette): Palette {
  const h = ((hour % 24) + 24) % 24;
  let i = DAY.length - 1;
  for (let k = 0; k < DAY.length; k++) if (h >= DAY[k]!.hour) i = k;
  if (h < DAY[0]!.hour) i = DAY.length - 1;
  const from = DAY[i]!;
  const to = DAY[(i + 1) % DAY.length]!;
  const span = (to.hour - from.hour + 24) % 24;
  const k = ((h - from.hour + 24) % 24) / span;
  const t = k * k * (3 - 2 * k);
  const a = from.palette;
  const b = to.palette;
  out.horizon.lerpColors(a.horizon, b.horizon, t);
  out.mid.lerpColors(a.mid, b.mid, t);
  out.zenith.lerpColors(a.zenith, b.zenith, t);
  out.stars = a.stars + (b.stars - a.stars) * t;
  out.moon = a.moon + (b.moon - a.moon) * t;
  out.light = a.light + (b.light - a.light) * t;
  out.ambient = a.ambient + (b.ambient - a.ambient) * t;
  return out;
}

// ---------------------------------------------------------------------------
// Enquadramento

/** Largura de cada letra da fonte do site na escala 1 (7 de altura). */
const WIDTHS: Record<string, number> = {
  U: 5.93, N: 5.96, D: 6.04, E: 4.89, F: 4.78, I: 1.7, _: 4.67, R: 5.69, T: 5.92,
};
/** Caixa usada para conferir a tela: a da letra mais larga, mesmo no I e no `_`. */
const LETTER_WIDTH = 6.04;
export const LETTER_HEIGHT = 7;
const LETTER_DEPTH = 1;

interface Row {
  from: number;
  to: number;
  /** Onde a linha toca o mar, em fração da altura da tela, de cima para baixo. */
  base: number;
}

interface Composition {
  fov: number;
  cameraHeight: number;
  /** Linha do horizonte, em fração da altura da tela. */
  horizon: number;
  /** z da linha mais próxima. */
  front: number;
  gap: number;
  maxScale: number;
  /** Quanto as pontas da palavra avançam, em unidades da escala 1. */
  arc: number;
  /** Passeio da câmera em relação ao da tela larga. */
  motion: number;
  rows: readonly Row[];
}

const WIDE: Composition = {
  fov: 40,
  cameraHeight: 19.5,
  horizon: 0.36,
  front: -6,
  gap: 1.5,
  maxScale: 1.3,
  arc: 5,
  motion: 1,
  rows: [{ from: 0, to: 16, base: 0.62 }],
};

const TALL: Composition = {
  fov: 66,
  cameraHeight: 31,
  horizon: 0.235,
  front: 2,
  gap: 1.15,
  maxScale: 1.8,
  arc: 3,
  motion: 0.6,
  rows: [
    { from: 0, to: 9, base: 0.465 },
    { from: 9, to: 16, base: 0.655 },
  ],
};

/** Áreas do shell, em px: textos nos quatro cantos e o player embaixo, no centro. */
export const SHELL = { side: 46, corner: 224, player: { width: 280, height: 136 } } as const;
const EDGE = 12;

/** Amplitudes do passeio da câmera em relação à distância até as letras. */
const DRIFT = { x: 0.02, y: 0.008, z: 0.012, roll: 0.0045 } as const;
const SWAY = { x: 0.032, y: 0.012 } as const;

export interface Framing {
  fov: number;
  base: Vector3;
  target: Vector3;
  distance: number;
  /** Quanto a câmera anda, em unidades do mundo, para cada amplitude relativa. */
  step: number;
}

const rad = Math.PI / 180;

/** Coloca a câmera. `x`, `y` e `z` vão de -1 a 1; `sway` é o ponteiro. */
export function poseCamera(
  camera: PerspectiveCamera,
  f: Framing,
  x: number,
  y: number,
  z: number,
  swayX: number,
  swayY: number,
  roll: number,
): void {
  camera.position.set(
    f.base.x + f.step * (DRIFT.x * x + SWAY.x * swayX),
    f.base.y + f.step * (DRIFT.y * y + SWAY.y * swayY),
    f.base.z + f.step * DRIFT.z * z,
  );
  camera.lookAt(f.target);
  camera.rotateZ(DRIFT.roll * roll);
  camera.updateMatrixWorld();
}

type Visit = (x: number, y: number, z: number, swayX: number, swayY: number, roll: number) => boolean;

/** Passa pelas poses mais afastadas do repouso. Para e devolve falso se alguma não servir. */
export function eachExtreme(drift: number, sway: number, visit: Visit): boolean {
  for (let i = 0; i < 16; i++) {
    const sx = i & 1 ? 1 : -1;
    const sy = i & 2 ? 1 : -1;
    const ok = visit(drift * sx, drift * sy, drift * (i & 4 ? 1 : -1), sway * sx, sway * sy, drift * (i & 8 ? 1 : -1));
    if (!ok) return false;
  }
  return true;
}

const corner = new Vector3();

/** Verdadeiro se a caixa da letra aparece inteira e longe dos textos, na pose atual da câmera. */
function letterIsClear(camera: PerspectiveCamera, w: number, h: number, x: number, z: number, scale: number): boolean {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  for (let i = 0; i < 8; i++) {
    corner
      .set(
        x + ((i & 1 ? 1 : -1) * LETTER_WIDTH * scale) / 2,
        i & 2 ? LETTER_HEIGHT * scale : 0,
        z + (i & 4 ? 1 : -1) * LETTER_DEPTH * scale,
      )
      .project(camera);
    left = Math.min(left, corner.x);
    right = Math.max(right, corner.x);
    top = Math.min(top, -corner.y);
    bottom = Math.max(bottom, -corner.y);
  }
  left = ((left + 1) / 2) * w;
  right = ((right + 1) / 2) * w;
  top = ((top + 1) / 2) * h;
  bottom = ((bottom + 1) / 2) * h;
  if (left < EDGE || right > w - EDGE || top < EDGE || bottom > h - EDGE) return false;
  const besideText = left < SHELL.side || right > w - SHELL.side;
  if (besideText && (top < SHELL.corner || bottom > h - SHELL.corner)) return false;
  const overPlayer = right > (w - SHELL.player.width) / 2 && left < (w + SHELL.player.width) / 2;
  return !(overPlayer && bottom > h - SHELL.player.height);
}

/** Escreve em `layout` as posições de uma linha centrada, com o espaço próprio de cada letra. */
function placeRow(layout: { x: number; z: number; scale: number }[], c: Composition, row: Row, z: number, scale: number): void {
  let total = -c.gap;
  for (let i = row.from; i < row.to; i++) total += WIDTHS[WORD[i]!]! + c.gap;
  let x = -total / 2;
  for (let i = row.from; i < row.to; i++) {
    const width = WIDTHS[WORD[i]!]!;
    const slot = layout[i]!;
    slot.x = (x + width / 2) * scale;
    slot.z = z + c.arc * ((2 * slot.x) / (total * scale)) ** 2 * scale;
    slot.scale = scale;
    x += width + c.gap;
  }
}

/**
 * Escolhe a câmera pela composição (horizonte e linhas em frações da tela) e procura a maior escala
 * em que cada linha cabe, mesmo com a câmera e o ponteiro nos extremos.
 */
export function frameWord(
  camera: PerspectiveCamera,
  w: number,
  h: number,
  drift: number,
  sway: number,
  layout: { x: number; z: number; scale: number }[],
  out: Framing,
): void {
  const c = h > w ? TALL : WIDE;
  const half = Math.tan((c.fov / 2) * rad);
  const pitch = Math.atan((1 - 2 * c.horizon) * half);
  const reach = (row: Row) => c.cameraHeight / Math.tan(pitch - Math.atan((1 - 2 * row.base) * half));
  const nearest = reach(c.rows[c.rows.length - 1]!);
  const farthest = reach(c.rows[0]!);

  out.fov = c.fov;
  out.base.set(0, c.cameraHeight, c.front + nearest);
  out.distance = (nearest + farthest) / 2;
  out.step = out.distance * c.motion;
  out.target.set(0, c.cameraHeight - Math.tan(pitch) * out.distance, out.base.z - out.distance);

  camera.fov = c.fov;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();

  for (const row of c.rows) {
    const z = out.base.z - reach(row);
    const fits = (scale: number) => {
      placeRow(layout, c, row, z, scale);
      return eachExtreme(drift, sway, (x, y, dz, px, py, roll) => {
        poseCamera(camera, out, x, y, dz, px, py, roll);
        for (let i = row.from; i < row.to; i++) {
          const slot = layout[i]!;
          if (!letterIsClear(camera, w, h, slot.x, slot.z, slot.scale)) return false;
        }
        return true;
      });
    };
    let low = 0.15;
    let high = c.maxScale;
    for (let i = 0; i < 14; i++) {
      const middle = (low + high) / 2;
      if (fits(middle)) low = middle;
      else high = middle;
    }
    placeRow(layout, c, row, z, low);
  }
}

/** Lua no céu livre entre os textos de cima. `u` e `v`, de 0 a 1, dizem onde dentro dele. */
export function placeMoon(
  camera: PerspectiveCamera,
  f: Framing,
  w: number,
  h: number,
  u: number,
  v: number,
  radius: number,
  drift: number,
  sway: number,
  out: Vector3,
): void {
  poseCamera(camera, f, 0, 0, 0, 0, 0, 0);
  const focal = h / 2 / Math.tan((f.fov / 2) * rad);
  const pitch = Math.asin(-camera.getWorldDirection(corner).y);
  const horizon = h / 2 - Math.tan(pitch) * focal;
  // O disco cresce perto da borda, por causa da perspectiva.
  const size = focal * radius * 1.3;
  const angle = (focal * f.step) / f.distance;
  const shiftX = angle * (DRIFT.x * drift + SWAY.x * sway) * 1.15 + horizon * DRIFT.roll * drift;
  const shiftY = angle * (DRIFT.y * drift + SWAY.y * sway) * 1.15 + (w / 2) * DRIFT.roll * drift;
  const minX = Math.min(w / 2, SHELL.side + size + shiftX);
  const top = size + shiftY + EDGE;
  const bottom = Math.max(top, horizon - size * 1.5 - shiftY);
  const x = minX + (w - 2 * minX) * u;
  const y = top + (bottom - top) * v;
  out.set((x / w) * 2 - 1, 1 - (y / h) * 2, 0.5).unproject(camera).sub(camera.position).normalize();
}

// ---------------------------------------------------------------------------
// Céu

const NOISE = /* glsl */ `
  float hash(vec2 p) {
    vec3 q = fract(vec3(p.xyx) * 0.1031);
    q += dot(q, q.yzx + 33.33);
    return fract((q.x + q.y) * q.z);
  }
  float noise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
    return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float sum = 0.0, a = 0.5;
    for (int i = 0; i < 4; i++) {
      sum += a * noise(p);
      p = mat2(1.6, 1.2, -1.2, 1.6) * p + 17.3;
      a *= 0.5;
    }
    return sum;
  }
`;

// O céu acompanha a câmera e fica no fundo do buffer de profundidade.
const SKY_VERTEX = /* glsl */ `
  varying vec3 vDir, vView;
  void main() {
    vDir = position;
    vView = mat3(viewMatrix) * position;
    gl_Position = projectionMatrix * vec4(vView, 1.0);
    gl_Position.z = gl_Position.w * 0.99999;
  }
`;

const SKY_FRAGMENT = /* glsl */ `
  uniform vec3 uHorizon, uMid, uZenith, uMoonDir, uPhase;
  uniform vec2 uSeed;
  uniform float uMoon, uMoonSize, uGlow, uVeil, uTime;
  varying vec3 vDir, vView;
  ${NOISE}
  const vec3 BLUE = vec3(0.0356, 0.3095, 1.0); // #3597FF
  const vec3 WHITE = vec3(0.6240, 0.7913, 1.0); // #CFE6FF

  // Luz fraca é azul cheio; só a forte chega perto do branco. Somar branco direto daria lilás.
  vec3 glowOf(float k) {
    return mix(BLUE, WHITE, smoothstep(0.1, 0.95, k)) * k;
  }

  void main() {
    vec3 dir = normalize(vDir);
    float el = max(dir.y, 0.0);

    // Sai do horizonte sem quina, para não riscar uma linha onde o degradê começa.
    vec3 color = mix(uHorizon, uMid, 1.0 - exp(-el * el / (el + 0.018) * 16.0));
    color = mix(color, uZenith, smoothstep(0.03, 0.42, el));

    // Tudo que não é degradê nasce acima do horizonte: na linha a cor é exatamente a da neblina.
    float rise = smoothstep(0.0, 0.13, el);
    float moonDot = dot(dir, uMoonDir);
    float away = acos(clamp(moonDot, -1.0, 1.0));
    float near = exp(-away / 0.045);
    float wide = exp(-away / 0.2);

    vec2 sheet = vec2(atan(dir.x, -dir.z) * 3.0, el * 17.0) + uSeed;
    float warp = fbm(sheet * 0.8 + vec2(uTime * 0.004, 0.0));
    float veil = fbm(sheet + vec2(uTime * 0.01, 0.0) + warp * 1.7);
    veil = smoothstep(0.38, 0.88, veil) * uVeil * (1.0 - smoothstep(0.2, 0.6, el));

    float shine = (near * 0.5 + wide * 0.2) * uGlow * uMoon * (1.0 - veil * 0.3);
    shine += veil * (0.045 + 0.4 * wide * uMoon + 0.25 * near * uMoon);
    color += glowOf(shine * rise);

    if (moonDot > 0.9) {
      // Medido no plano da imagem: a perspectiva deixaria a lua oval longe do centro da tela.
      vec3 moon = mat3(viewMatrix) * uMoonDir;
      vec2 q = (vView.xy / vView.z - moon.xy / moon.z) * -1.0 / (tan(uMoonSize) / sqrt(-moon.z));
      float r = length(q);
      float disc = 1.0 - smoothstep(1.0 - fwidth(r) * 1.5, 1.0, r);
      if (disc > 0.0) {
        vec3 n = vec3(q, sqrt(max(0.0, 1.0 - r * r)));
        vec2 s = q / (0.6 + 0.4 * n.z) + uSeed.yx;
        float seas = smoothstep(0.36, 0.72, fbm(s * 1.5 + fbm(s * 3.0) * 0.7)) * smoothstep(0.0, 0.6, n.z);
        float grain = fbm(s * 7.0) - 0.47;
        float lit = smoothstep(-0.1, 0.45, dot(n, uPhase));
        float shade = clamp(1.0 - 0.6 * seas + 0.3 * grain, 0.0, 1.0) * (0.82 + 0.18 * n.z);
        vec3 surface = mix(vec3(0.120, 0.420, 1.0), WHITE, shade) * (0.45 + 0.55 * shade);
        color = mix(color, mix(color, surface, lit * mix(0.45, 1.0, uMoon) * (1.0 - veil * 0.35)), disc);
      }
    }

    gl_FragColor = vec4(min(color, WHITE), 1.0);
    #include <colorspace_fragment>

    // Misturar luz entorta a matiz para o lilás. Aqui ela volta aos 211 graus de todo azul do site.
    gl_FragColor.g = mix(gl_FragColor.g, mix(gl_FragColor.r, gl_FragColor.b, 0.483), rise);

    // Ruído triangular de um nível de cor, que desfaz as faixas do degradê.
    float grit = hash(gl_FragCoord.xy) + hash(gl_FragCoord.xy + 71.7) - 1.0;
    gl_FragColor.rgb += grit * step(0.0005, el) / 255.0;
  }
`;

const STAR_VERTEX = /* glsl */ `
  attribute vec3 aStar; // tamanho, brilho, fase
  uniform vec3 uMoonDir;
  uniform float uRatio, uTime, uStars, uTwinkle, uMoonSize;
  varying float vLight;
  void main() {
    gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position, 1.0);
    gl_Position.z = gl_Position.w * 0.99998;
    float away = acos(clamp(dot(position, uMoonDir), -1.0, 1.0));
    float clear = smoothstep(uMoonSize * 1.15, uMoonSize * 1.15 + 0.22, away);
    float haze = smoothstep(0.015, 0.16, position.y);
    float blink = 1.0 + uTwinkle * 0.45 * sin(uTime * (0.7 + aStar.z * 1.9) + aStar.z * 40.0);
    vLight = aStar.y * clear * haze * blink * uStars;
    gl_PointSize = aStar.x * uRatio;
  }
`;

const STAR_FRAGMENT = /* glsl */ `
  varying float vLight;
  void main() {
    float d = length(gl_PointCoord - 0.5) * 2.0;
    float core = exp(-d * d * 5.0) * smoothstep(1.0, 0.7, d);
    gl_FragColor = vec4(vec3(0.6240, 0.7913, 1.0) * vLight * core, 1.0);
    #include <colorspace_fragment>
  }
`;

const STAR_COUNT = 2600;

/** Só na parte do céu que a câmera alcança, com um rio mais denso cruzando em diagonal. */
function starGeometry(rng: Rng): BufferGeometry {
  const positions = new Float32Array(STAR_COUNT * 3);
  const stars = new Float32Array(STAR_COUNT * 3);
  const slope = rng.range(0.25, 0.6) * (rng.chance(0.5) ? 1 : -1);
  const offset = rng.range(-0.4, 0.4);
  for (let i = 0; i < STAR_COUNT; i++) {
    const inRiver = rng.chance(0.38);
    let azimuth = rng.range(-1.15, 1.15);
    let elevation = rng.range(0.02, 0.95);
    if (inRiver) {
      const spread = (rng.next() + rng.next() + rng.next() - 1.5) * 0.16;
      elevation = rng.range(0.02, 0.6);
      azimuth = offset + elevation / slope + spread;
    }
    const flat = Math.cos(elevation);
    positions[i * 3] = Math.sin(azimuth) * flat;
    positions[i * 3 + 1] = Math.sin(elevation);
    positions[i * 3 + 2] = -Math.cos(azimuth) * flat;
    // Muitas fracas e poucas fortes, como no céu de verdade.
    const magnitude = rng.next() ** (inRiver ? 9 : 6);
    stars[i * 3] = 2 + magnitude * 3.4;
    stars[i * 3 + 1] = 0.16 + rng.next() * 0.22 + magnitude * 0.7;
    stars[i * 3 + 2] = rng.next();
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('aStar', new BufferAttribute(stars, 3));
  return geometry;
}

// ---------------------------------------------------------------------------

/** Vai de -1 a 1 sem repetir tão cedo. */
const wander = (time: number, slow: number, fast: number, phase: number): number =>
  0.65 * Math.sin((time * 2 * Math.PI) / slow + phase) + 0.35 * Math.sin((time * 2 * Math.PI) / fast + phase * 2.3);

export const createSpace: CreateSpace = ({ scene, camera, renderer, rng: worldRng, hour, reducedMotion }) => {
  const rng = worldRng.fork('infinite');
  const before = { fov: camera.fov, fog: scene.fog };

  const params = {
    hour,
    /** Raio, em graus. */
    moonSize: 1.75,
    moonGlow: 1,
    stars: 1,
    clouds: 0.8,
    moonLight: 2.6,
    skyLight: 2.6,
    frontLight: 2,
    fogNear: 100,
    fogFar: 520,
    cameraDrift: 1,
    pointerSway: 1,
  };

  const palette = createPalette();
  const horizonColor = new Color();
  const moonDirection = new Vector3(0, 0.15, -1).normalize();
  const layout = Array.from({ length: WORD.length }, () => ({ x: 0, z: 0, scale: 1 }));
  const framing: Framing = { fov: 50, base: new Vector3(), target: new Vector3(), distance: 1, step: 1 };

  const moonSpot = { u: rng.next(), v: rng.next() };
  const turn = rng.range(0, Math.PI * 2);
  const phase = rng.range(0.25, 1.05);
  const walk = [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)] as const;

  const root = new Group();
  const fog = new Fog(0, params.fogNear, params.fogFar);
  scene.fog = fog;

  const uTime = { value: 0 };
  const uMoonDir = { value: moonDirection };
  const uMoonSize = { value: 0 };
  const sky = new ShaderMaterial({
    side: BackSide,
    depthWrite: false,
    fog: false,
    vertexShader: SKY_VERTEX,
    fragmentShader: SKY_FRAGMENT,
    uniforms: {
      uHorizon: { value: horizonColor },
      uMid: { value: palette.mid },
      uZenith: { value: palette.zenith },
      uPhase: { value: new Vector3(Math.cos(turn) * Math.sin(phase), Math.sin(turn) * Math.sin(phase), Math.cos(phase)) },
      uSeed: { value: new Vector2(rng.range(0, 90), rng.range(0, 90)) },
      uMoon: { value: 1 },
      uGlow: { value: 1 },
      uVeil: { value: 1 },
      uMoonDir,
      uMoonSize,
      uTime,
    },
  });
  const starSky = new ShaderMaterial({
    // Soma que não estoura: a estrela sobre o céu claro continua azul.
    blending: CustomBlending,
    blendSrc: OneFactor,
    blendDst: OneMinusSrcColorFactor,
    transparent: true,
    depthWrite: false,
    fog: false,
    vertexShader: STAR_VERTEX,
    fragmentShader: STAR_FRAGMENT,
    uniforms: {
      uRatio: { value: 1 },
      uStars: { value: 1 },
      uTwinkle: { value: reducedMotion ? 0 : 1 },
      uMoonDir,
      uMoonSize,
      uTime,
    },
  });
  const dome = new Mesh(new SphereGeometry(1, 48, 24), sky);
  const stars = new Points(starGeometry(rng.fork('stars')), starSky);
  // Desenhado depois do que é opaco, para não pintar o que as letras e o mar cobrem.
  dome.renderOrder = 10;
  stars.renderOrder = -10;
  dome.frustumCulled = stars.frustumCulled = false;

  const moonLight = new DirectionalLight(0xb5daff);
  // A lua fica atrás das letras; sem este rebatimento, a face que se lê ficaria no escuro.
  const frontLight = new DirectionalLight(0x9fcdff);
  const skyLight = new HemisphereLight(0xa9d2ff, 0x3f86d6);
  root.add(dome, stars, moonLight, frontLight, skyLight);
  scene.add(root);

  const pointer = { x: 0, y: 0 };
  const eased = { x: 0, y: 0 };
  const size = renderer.getSize(new Vector2());
  const framed = { drift: NaN, sway: NaN, moon: NaN };

  const place = (time: number) => {
    if (reducedMotion) {
      poseCamera(camera, framing, 0, 0, 0, 0, 0, 0);
      return;
    }
    const d = params.cameraDrift;
    poseCamera(
      camera,
      framing,
      d * wander(time, 47, 19, walk[0]),
      d * wander(time, 37, 23, walk[1]),
      d * wander(time, 61, 29, walk[2]),
      params.pointerSway * eased.x,
      params.pointerSway * eased.y,
      d * wander(time, 31, 17, walk[3]),
    );
  };

  const reframe = () => {
    framed.drift = params.cameraDrift;
    framed.sway = params.pointerSway;
    framed.moon = params.moonSize;
    const drift = reducedMotion ? 0 : params.cameraDrift;
    const sway = reducedMotion ? 0 : params.pointerSway;
    frameWord(camera, size.x, size.y, drift, sway, layout, framing);
    placeMoon(camera, framing, size.x, size.y, moonSpot.u, moonSpot.v, params.moonSize * rad, drift, sway, moonDirection);
    // Mais alta que a lua que se vê, para a luz desenhar o topo das letras.
    moonLight.position.copy(moonDirection);
    moonLight.position.y += 0.45;
    moonLight.position.multiplyScalar(100);
    frontLight.position.set(-moonDirection.x * 90, 45, 100);
  };

  const paint = () => {
    paletteAt(params.hour, palette);
    horizonColor.copy(palette.horizon);
    fog.color.copy(horizonColor);
    fog.near = params.fogNear;
    fog.far = params.fogFar;
    uMoonSize.value = params.moonSize * rad;
    sky.uniforms.uMoon!.value = palette.moon;
    sky.uniforms.uGlow!.value = params.moonGlow;
    sky.uniforms.uVeil!.value = params.clouds;
    starSky.uniforms.uStars!.value = palette.stars * params.stars;
    starSky.uniforms.uRatio!.value = renderer.getPixelRatio();
    moonLight.intensity = params.moonLight * palette.light;
    frontLight.intensity = params.frontLight * palette.light;
    skyLight.intensity = params.skyLight * palette.ambient;
  };

  const onPointer = (event: PointerEvent) => {
    // Dedo nunca move a câmera, e botão apertado é arrastar ou desenhar.
    if (event.pointerType === 'touch' || event.buttons !== 0) return;
    pointer.x = Math.min(1, Math.max(-1, (event.clientX / size.x) * 2 - 1));
    pointer.y = Math.min(1, Math.max(-1, 1 - (event.clientY / size.y) * 2));
  };
  if (!reducedMotion) window.addEventListener('pointermove', onPointer, { passive: true });

  reframe();
  place(0);
  paint();

  return {
    params,
    horizonColor,
    moonDirection,
    layout,
    // A câmera livre chega com o novo visual, na próxima versão desta peça.
    orbit() {},
    zoom() {},
    recenter() {},
    resize(w, h) {
      size.set(w, h);
      reframe();
      place(uTime.value);
    },
    update({ dt, time }) {
      if (params.cameraDrift !== framed.drift || params.pointerSway !== framed.sway || params.moonSize !== framed.moon) reframe();
      const ease = 1 - Math.exp(-dt * 1.7);
      eased.x += (pointer.x - eased.x) * ease;
      eased.y += (pointer.y - eased.y) * ease;
      if (!reducedMotion) uTime.value = time;
      paint();
      place(time);
    },
    dispose() {
      window.removeEventListener('pointermove', onPointer);
      if (scene.fog === fog) scene.fog = before.fog;
      disposeTree(root);
      moonLight.dispose();
      frontLight.dispose();
      skyLight.dispose();
      camera.fov = before.fov;
      camera.updateProjectionMatrix();
    },
  };
};
