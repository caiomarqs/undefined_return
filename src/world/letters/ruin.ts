import {
  Color,
  DataTexture,
  Euler,
  FloatType,
  Group,
  Mesh,
  type PerspectiveCamera,
  Quaternion,
  RGBAFormat,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector3,
} from 'three';
import type { Font } from 'three/addons/loaders/FontLoader.js';
import { BOUNDS, type CreateLetters, type Gesture, type Rng, type Space, WORD } from '../../core/contract';
import { disposeTree } from '../../core/dispose';
import { CLEAR, keepWidth, LINE_FRAGMENT, LINE_VERTEX, lineUniforms, RAMP } from '../lines';
import { dragPoint, isFramed } from '../view';
import {
  BACK, BREAK, buildGeometry, CORNER, CURVE, CUT, FACE, glyphContours, RIM, shatter, type Shattered, type Sliced, sliceGlyph,
} from './shatter';

type Layout = Space['layout'];

const COUNT = WORD.length;
/** Texels por caco: posição e escala; rotação; estado; centro e raio. */
const TEXELS = 4;
/** Quanto a letra montada afunda na água, em unidades na escala 1. */
const DRAFT = 0.7;
const RISE_SECONDS = 3.8;
const TREMBLE_SECONDS = 1.6;
/** Folga do dedo, em pixels. */
const FINGER = 26;
/** Das letras até a borda do mundo. */
const MARGIN = 4;

const RUIN = 0;
const JOINING = 1;
const WHOLE = 2;
const BREAKING = 3;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const smooth = (n: number): number => {
  const t = clamp(n, 0, 1);
  return t * t * (3 - 2 * t);
};

interface Home {
  x: number;
  z: number;
  scale: number;
  /** 0 na parte baixa do traço, 1 na alta. Os cacos que flutuam sobem junto com ele. */
  height: number;
}

/**
 * Onde cada letra fica em ruína: o traço da pessoa, esticado até ocupar a parte visível do mar.
 * A conta é feita na tela, porque é lá que a pessoa reconhece o próprio desenho.
 */
export function arrange(
  spots: Gesture['spots'],
  layout: Layout,
  camera: PerspectiveCamera,
): Home[] {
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
  /** Tamanho na tela de uma unidade do mundo, na altura `y` da tela. */
  const unitAt = (y: number) => {
    const z = onSea(0, y).z;
    return (point.set(1, 0, z).project(camera).x - point.set(0, 0, z).project(camera).x) * camera.aspect;
  };
  const onSea = (x: number, y: number) => {
    point.set(x / camera.aspect, y, 0.5).unproject(camera).sub(eye);
    const t = point.y < -1e-4 ? -eye.y / point.y : 1e4;
    return { x: eye.x + point.x * t, z: eye.z + point.z * t };
  };

  /** Tamanho em ruína: suaviza a perspectiva, para a letra do fundo não sumir nem a da frente crescer demais. */
  const sizeAt = (z: number) => {
    const ratio = Math.hypot(eye.z - z, eye.y) / Math.hypot(eye.z - middle, eye.y);
    return clamp(scale * ratio ** 0.55, 0.5, 1.45);
  };
  const sideAt = (y: number) => camera.aspect * 0.96 - unitAt(y) * 4.4 * sizeAt(onSea(0, y).z);
  const side = sideAt((top + bottom) / 2);
  const raw = spots.map((s) => ({ x: (s.x * 2 - 1) * camera.aspect, y: 1 - s.y * 2 }));
  const xs = raw.map((p) => p.x);
  const ys = raw.map((p) => p.y);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  const fitX = (2 * side) / Math.max(box.x1 - box.x0, 1e-3);
  const fitY = (top - bottom) / Math.max(box.y1 - box.y0, 1e-3);
  // Estica mais num eixo que no outro só até onde a forma ainda se reconhece,
  // mas nunca deixa o traço mais estreito do que a pessoa desenhou.
  const kx = Math.min(fitX, Math.max(fitY * 2.2, 1));
  const ky = Math.min(fitY, fitX * 1.6);
  const place = (mid: number, half: number, lo: number, hi: number) =>
    half * 2 >= hi - lo ? (lo + hi) / 2 : clamp(mid, lo + half, hi - half);
  const cx = place((box.x0 + box.x1) / 2, ((box.x1 - box.x0) / 2) * kx, -side, side);
  // Um traço alto na tela cai no fundo do mar; um baixo, perto da câmera.
  const wantedY = bottom + ((box.y0 + box.y1) / 4 + 0.5) * (top - bottom);
  const cy = place(wantedY, ((box.y1 - box.y0) / 2) * ky, bottom, top);
  const items = raw.map((p, i) => ({
    // O desvio mínimo por índice separa letras que caíram no mesmo ponto.
    x: cx + (p.x - (box.x0 + box.x1) / 2) * kx + (i - 7.5) * 1e-3,
    y: cy + (p.y - (box.y0 + box.y1) / 2) * ky + ((i % 2) - 0.5) * 1e-3,
  }));

  // Na parte mais próxima as letras são maiores que em qualquer outra: mais longe que isto, um par nunca se toca.
  const widest = unitAt(bottom) * sizeAt(onSea(0, bottom).z) * 1.05;
  for (let round = 0; round < 90; round++) {
    for (let i = 0; i < items.length; i++) {
      for (let j = i + 1; j < items.length; j++) {
        const a = items[i]!;
        const b = items[j]!;
        if (Math.abs(b.x - a.x) > widest * 7.4 || Math.abs(b.y - a.y) > widest * 5) continue;
        const y = (a.y + b.y) / 2;
        const unit = unitAt(y) * sizeAt(onSea(0, y).z);
        const [w, h] = [unit * 7.4, unit * 5];
        const dx = (b.x - a.x) / w;
        const dy = (b.y - a.y) / h;
        const d = Math.hypot(dx, dy);
        if (d >= 1) continue;
        const push = ((1 - d) * 0.35) / Math.max(d, 1e-4);
        a.x -= dx * push * w;
        b.x += dx * push * w;
        a.y -= dy * push * h;
        b.y += dy * push * h;
      }
    }
    for (const p of items) {
      p.y = clamp(p.y, bottom, top);
      p.x = clamp(p.x, -sideAt(p.y), sideAt(p.y));
    }
  }
  return items.map((p) => {
    const at = onSea(p.x, p.y);
    const z = clamp(at.z, BOUNDS.minZ + 4, BOUNDS.maxZ - 4);
    return { x: clamp(at.x, BOUNDS.minX + 4, BOUNDS.maxX - 4), z, scale: sizeAt(z), height: (p.y - bottom) / (top - bottom) };
  });
}

const READ_SHARD = /* glsl */ `
  uniform highp sampler2D uShards;
  vec4 shardTexel(int row, int column) { return texelFetch(uShards, ivec2(column, row), 0); }
  vec3 turn(vec4 q, vec3 v) { return v + 2.0 * cross(q.xyz, cross(q.xyz, v) + q.w * v); }
`;

// Estado do caco: x música e mão, y quanto está aberto, z clarão do encaixe, w palavra completa.
const BODY_VERTEX = /* glsl */ `
  #include <fog_pars_fragment>
  ${READ_SHARD}
  ${CLEAR}
  ${RAMP}
  uniform vec3 uGround;
  uniform float uWordFill;
  attribute vec4 meta;
  varying vec3 vFill;

  void main() {
    int shard = int(meta.x + 0.5);
    int kind = int(meta.y + 0.5);
    vec4 place = shardTexel(shard, 0);
    vec4 state = shardTexel(shard, 2);
    // Com a letra inteira, a parede da quebra empata em profundidade com a face e pontilharia a emenda.
    if (kind == ${BREAK} && state.y == 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vec4 seen = viewMatrix * vec4(turn(shardTexel(shard, 1), position * place.w) + place.xyz, 1.0);
    // Chapada e quase da cor do fundo. A quebra é mais clara: é por ela que se vê que a letra está partida.
    float fill = kind == ${BREAK} ? 0.3 + 0.25 * state.x
      : kind == ${FACE} ? mix(0.07, uWordFill * (0.8 + 0.4 * state.x), state.w)
      : kind == ${BACK} ? 0.07 : 0.0;
    vFill = mix(uGround, uStructure, fill * clearAt(-seen.z));
    gl_Position = projectionMatrix * seen;
  }
`;

const BODY_FRAGMENT = /* glsl */ `
  varying vec3 vFill;
  void main() {
    gl_FragColor = vec4(vFill, 1.0);
    #include <colorspace_fragment>
  }
`;

const EDGE_VERTEX = /* glsl */ `
  #include <fog_pars_fragment>
  ${READ_SHARD}
  ${CLEAR}
  ${LINE_VERTEX}
  uniform float uWidth;
  uniform float uWordWidth;
  attribute vec3 aFrom;
  attribute vec3 aTo;
  attribute vec4 aEdge;
  attribute vec4 aFlank;
  varying float vTone;
  varying float vAlpha;

  void main() {
    int shard = int(aEdge.x + 0.5);
    int kind = int(aEdge.z + 0.5);
    vec4 place = shardTexel(shard, 0);
    vec4 spin = shardTexel(shard, 1);
    vec4 state = shardTexel(shard, 2);
    vec3 a = turn(spin, aFrom * place.w) + place.xyz;
    vec3 b = turn(spin, aTo * place.w) + place.xyz;

    if (kind == ${CURVE}) {
      // Numa curva não há aresta: a linha é onde ela vira de costas, e muda de lugar com quem olha.
      vec3 look = cameraPosition - (a + b) * 0.5;
      if (dot(turn(spin, vec3(aFlank.xy, 0.0)), look) * dot(turn(spin, vec3(aFlank.zw, 0.0)), look) >= 0.0) {
        gl_Position = NOWHERE;
        return;
      }
    }

    // Em voo o caco esquenta. No encaixe, um clarão curto, e a letra fica na cor de forma.
    float shut = 1.0 - state.y * state.y;
    float hot = 0.95 * smoothstep(0.03, 0.35, shut) * step(1e-6, state.y);
    float music = state.x;
    // Quanto a borda da frente está de frente. Vista do avesso, ela é só mais uma linha atrás da letra.
    float front = kind == ${RIM} ? smoothstep(-0.02, 0.1, dot(turn(spin, vec3(0.0, 0.0, 1.0)), normalize(cameraPosition - a))) : 0.0;
    if (kind >= ${CUT}) {
      vTone = max(0.32 + 0.3 * music, hot);
      // Some quando os cacos dos dois lados se encaixam.
      float open = max(state.y, shardTexel(int(aEdge.y + 0.5), 2).y);
      vAlpha = max(smoothstep(0.02, 0.2, open), smoothstep(0.2, 0.75, state.z));
    } else {
      float whole = state.y == 0.0 ? 1.0 : 0.0;
      float rest = mix(0.14 + 0.34 * music, 0.42 + 0.5 * music, whole);
      // Na palavra, a frente é a coisa mais clara do mundo. O avesso fica na cor de forma.
      rest = mix(rest, mix(0.36 + 0.2 * music, 0.86 + 0.14 * music, front), state.w);
      vTone = max(rest, hot);
      vAlpha = 1.0;
    }
    vTone = min(1.0, vTone + state.z);

    float width = mix(uWidth, uWordWidth * (0.9 + 0.25 * music), front * state.w) * (1.0 + 0.5 * state.z);
    // Em cada ponta: 0 segue reta, 1 fecha uma quina, 2 é uma quina só enquanto o caco está solto.
    vec2 cap = min(vec2(mod(aEdge.w + 0.5, 3.0), (aEdge.w + 0.5) / 3.0), vec2(2.99));
    cap = vec2(int(cap.x) == 1 || int(cap.x) == 2 && state.y > 0.0, int(cap.y) == 1 || int(cap.y) == 2 && state.y > 0.0);
    vec3 p = (viewMatrix * vec4(a, 1.0)).xyz;
    vec3 q = (viewMatrix * vec4(b, 1.0)).xyz;
    vAlpha *= clearAt(-0.5 * (p.z + q.z));
    if (vAlpha < 0.004) {
      gl_Position = NOWHERE;
      return;
    }
    gl_Position = lineAt(p, q, position.x, position.y, width, cap);
  }
`;

const EDGE_FRAGMENT = /* glsl */ `
  ${RAMP}
  ${LINE_FRAGMENT}
  varying float vTone;
  varying float vAlpha;
  void main() {
    gl_FragColor = vec4(ramp(vTone), lineCover() * vAlpha);
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------
// O corte

/** Fatiar as nove letras não depende da semente: uma vez por fonte. */
const glyphs = new WeakMap<Font, Map<string, Sliced>>();
const glyphOf = (font: Font, char: string): Sliced => {
  let known = glyphs.get(font);
  if (!known) glyphs.set(font, (known = new Map()));
  let glyph = known.get(char);
  if (!glyph) known.set(char, (glyph = sliceGlyph(glyphContours(font, char))));
  return glyph;
};

interface Cut {
  font: Font;
  key: number;
  letters: Shattered[];
  geometry: ReturnType<typeof buildGeometry> | null;
}
/** O corte adiantado para o próximo mundo. */
let ready: Cut | null = null;

const keyOf = (rng: Rng): number => rng.fork('ruin').fork('cut').next();
/** Um passo do corte: uma letra ou, no fim, a geometria. Falso quando já não falta nada. */
const cutStep = (cut: Cut, rng: Rng): boolean => {
  const i = cut.letters.length;
  if (i < COUNT) cut.letters.push(shatter(glyphOf(cut.font, WORD[i]!), rng.fork('ruin').fork(`cut-${i}`)));
  else cut.geometry ??= buildGeometry(cut.letters);
  return cut.geometry === null;
};

/**
 * Adianta o corte do próximo mundo, enquanto a pessoa ainda desenha. `rng` é o mesmo que o mundo vai receber.
 * Cada chamada do que ela devolve faz um pedaço de poucos milissegundos e diz se ainda falta. Pode parar no meio:
 * o mundo termina sozinho, e com outra semente apenas não aproveita.
 */
export function prepareLetters(font: Font, rng: Rng): () => boolean {
  const cut: Cut = { font, key: keyOf(rng), letters: [], geometry: null };
  ready?.geometry?.body.dispose();
  ready?.geometry?.edges.dispose();
  ready = cut;
  return () => ready === cut && cutStep(cut, rng);
}

/** Usa o corte adiantado, se for deste mundo. Cada um serve uma vez só, porque o mundo o destrói ao sair. */
function takeCut(font: Font, rng: Rng): { letters: Shattered[]; geometry: ReturnType<typeof buildGeometry> } {
  const key = keyOf(rng);
  const cut: Cut = ready?.font === font && ready.key === key ? ready : { font, key, letters: [], geometry: null };
  if (cut === ready) ready = null;
  while (cutStep(cut, rng));
  return { letters: cut.letters, geometry: cut.geometry! };
}

/** Um caco: onde se encaixa na letra e onde descansa em ruína. */
interface Piece {
  letter: number;
  x: number;
  y: number;
  radius: number;
  share: number;
  afloat: boolean;
  // Repouso em ruína, em relação à letra e na escala 1.
  rx: number;
  ry: number;
  rz: number;
  pitch: number;
  yaw: number;
  roll: number;
  // Desvio do caminho e voltas inteiras durante o voo.
  arcX: number;
  arcY: number;
  arcZ: number;
  turns: number;
  axis: Vector3;
  phase: number;
  pace: number;
  lag: number;
  order: number;
  // Estado
  u: number;
  from: number;
  t: number;
  span: number;
  flash: number;
  landed: number;
}

interface Letter {
  first: number;
  end: number;
  /** Do ponto mais baixo até a linha de base. O `_` fica abaixo dela. */
  low: number;
  tall: number;
  home: Home;
  scale: number;
  restX: number;
  restZ: number;
  x: number;
  z: number;
  lift: number;
  vx: number;
  vz: number;
  vl: number;
  state: number;
  clock: number;
  hold: number;
  inWord: boolean;
  /** 0 boiando sozinha, 1 no lugar dela na palavra. */
  word: number;
  held: boolean;
  grip: number;
  fresh: boolean;
  offX: number;
  offY: number;
  dragX: number;
  dragZ: number;
  dragLift: number;
  /** Distância até a câmera quando foi pega. */
  grab: number;
  // Molas do tranco: altura, balanço lateral e para a frente.
  dip: number;
  vDip: number;
  roll: number;
  vRoll: number;
  pitch: number;
  vPitch: number;
  glow: number;
}

export const createLetters: CreateLetters = (ctx, font) => {
  const { scene, camera, renderer, gesture, world, reducedMotion } = ctx;
  const space = world.space;
  const matter = world.matter;
  if (!space || !matter) throw new Error('ruin: space e matter precisam existir antes das letras');
  const { layout } = space;
  const rng = ctx.rng.fork('ruin');
  /** Tudo que balança por conta própria é multiplicado por isto. */
  const lively = reducedMotion ? 0 : 1;

  const params = {
    assembleSeconds: 1.7,
    wholeSeconds: 40,
    wordSeconds: 18,
    wordHeight: 2.8,
    tapRadius: 22,
    scatter: 1,
    floatHeight: 1,
    glow: 1,
    lineWidth: 1.3,
    wordLineWidth: 2.4,
    wordFill: 0.55,
    dragSpeed: 8,
    currentPush: 1.6,
  };

  const { letters: broken, geometry } = takeCut(font, ctx.rng);

  const pieces: Piece[] = [];
  const letters: Letter[] = broken.map((letter, i) => {
    const own = rng.fork(`letter-${i}`);
    const area = letter.shards.reduce((sum, s) => sum + s.area, 0);
    const first = pieces.length;
    const tall = letter.maxY - letter.minY;
    const low = -letter.minY;
    // Os cacos de baixo tendem a boiar e os de cima, a subir.
    const ranks = letter.shards
      .map((s, k) => ({ k, rank: (s.y - letter.minY) / tall + own.range(-0.35, 0.35) }))
      .sort((a, b) => a.rank - b.rank);
    // Uma letra tem mais cacos na água, outra quase todos no ar: assim não se formam duas fileiras.
    const wetShare = own.range(0.2, 0.65);
    const afloat = new Set(ranks.slice(0, Math.max(1, Math.round(ranks.length * wetShare))).map((r) => r.k));
    const climb = own.range(0.55, 1.15);
    letter.shards.forEach((s, k) => {
      const wet = afloat.has(k);
      const up = s.y - letter.minY;
      pieces.push({
        letter: i,
        x: s.x,
        y: s.y,
        radius: s.radius,
        share: s.area / area,
        afloat: wet,
        rx: s.x * (wet ? 1.3 : 1.2) + own.range(-0.6, 0.6),
        ry: wet ? own.range(-0.15, 0.3) : own.range(0.9, 2.6) + up * climb,
        rz: own.range(-1.9, 2.3),
        pitch: wet ? own.range(-1.2, -0.45) : own.range(-0.45, 0.3),
        yaw: own.range(-0.65, 0.65) * (wet ? 1.4 : 1),
        roll: own.range(-0.45, 0.45),
        arcX: own.range(-1.6, 1.6) + Math.sign(s.x) * 0.9,
        arcY: wet ? own.range(1.6, 3.2) : own.range(0.4, 2.2),
        arcZ: own.range(1, 3.4),
        turns: own.pick([-1, 0, 1, 1]),
        axis: new Vector3(own.range(-1, 1), own.range(-1, 1), own.range(-0.6, 0.6)).normalize(),
        phase: own.range(0, Math.PI * 2),
        pace: own.range(0.25, 0.55),
        lag: own.range(0.04, 0.2),
        order: clamp((up / tall) * 0.6 + own.range(0, 0.4), 0, 1),
        u: 0,
        from: 0,
        t: 0,
        span: 1,
        flash: 0,
        landed: 9,
      });
    });
    return {
      first,
      end: pieces.length,
      low,
      tall,
      home: { x: 0, z: 0, scale: 1, height: 0 },
      scale: 1,
      restX: 0,
      restZ: 0,
      x: 0,
      z: 0,
      lift: 0,
      vx: 0,
      vz: 0,
      vl: 0,
      state: RUIN,
      clock: 0,
      hold: 0,
      inWord: false,
      word: 0,
      held: false,
      grip: 0,
      fresh: false,
      offX: 0,
      offY: 0,
      dragX: 0,
      dragZ: 0,
      dragLift: 0,
      grab: 0,
      dip: 0,
      vDip: 0,
      roll: 0,
      vRoll: 0,
      pitch: 0,
      vPitch: 0,
      glow: 0,
    };
  });

  const data = new Float32Array(pieces.length * TEXELS * 4);
  const shards = new DataTexture(data, TEXELS, pieces.length, RGBAFormat, FloatType);
  shards.needsUpdate = true;
  const uniforms = {
    ...UniformsUtils.clone(UniformsLib.fog),
    ...lineUniforms(),
    uShards: { value: shards },
    uGround: { value: space.horizonColor },
    uWidth: { value: params.lineWidth },
    uWordWidth: { value: params.wordLineWidth },
    uWordFill: { value: params.wordFill },
  };
  const root = new Group();
  root.name = 'ruin';
  const body = new Mesh(
    geometry.body,
    new ShaderMaterial({
      vertexShader: BODY_VERTEX,
      fragmentShader: BODY_FRAGMENT,
      fog: true,
      uniforms,
      // Atrás das próprias arestas, para a face não comer metade da espessura delas.
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2,
    }),
  );
  const edges = new Mesh(
    geometry.edges,
    new ShaderMaterial({
      vertexShader: EDGE_VERTEX,
      fragmentShader: EDGE_FRAGMENT,
      fog: true,
      uniforms,
      transparent: true,
      depthWrite: false,
    }),
  );
  keepWidth(edges, uniforms);
  // As posições vivem na textura, então o three.js não sabe onde as letras estão.
  body.frustumCulled = false;
  edges.frustumCulled = false;
  root.add(body, edges);
  scene.add(root);

  const listeners: (() => void)[] = [];
  let assembled = 0;
  /** Segundos desde que a palavra se completou, ou -1. */
  let wordClock = -1;
  let layoutMark = NaN;
  /** Segundos até as letras poderem mexer na água de novo. */
  let quiet = 0;

  const markOf = (): number => {
    let mark = camera.aspect;
    for (let i = 0; i < COUNT; i++) {
      const slot = layout[i]!;
      mark = mark * 1.0000019 + slot.x * (i + 1) + slot.z * 1.37 * (i + 2) + slot.scale * 3.1;
    }
    return mark;
  };
  const settle = (first: boolean) => {
    // O traço da pessoa se encaixa na tela em que o mundo nasceu. Vista de outro lado, a ruína fica onde está,
    // e só se arruma para uma tela nova quando a câmera volta.
    if (!first && !isFramed(camera, layout)) return;
    layoutMark = markOf();
    const homes = arrange(gesture.spots, layout, camera);
    homes.forEach((home, i) => {
      const letter = letters[i]!;
      // Quem já foi arrastado ou levado pela corrente mantém a distância até o ponto de origem.
      letter.restX = first ? home.x : home.x + letter.restX - letter.home.x;
      letter.restZ = first ? home.z : home.z + letter.restZ - letter.home.z;
      letter.home = home;
      if (first) [letter.x, letter.z] = [home.x, home.z];
    });
  };
  settle(true);

  // Reaproveitados a cada quadro.
  const point = new Vector3();
  const ray = new Vector3();
  const flow = new Vector2();
  const euler = new Euler();
  const letterTurn = new Quaternion();
  const ruinTurn = new Quaternion();
  const turn = new Quaternion();
  const extra = new Quaternion();
  const offset = new Vector3();
  const whole = new Vector3();
  const origin = new Vector3();

  const assemble = (letter: Letter, distance: number) => {
    if (letter.state === WHOLE) {
      if (!letter.inWord) letter.clock = 0;
      letter.vDip -= 1.2 * lively;
      for (let k = letter.first; k < letter.end; k++) pieces[k]!.flash = Math.max(pieces[k]!.flash, 0.5);
      return;
    }
    if (letter.state === JOINING) return;
    letter.state = JOINING;
    // A onda sai do dedo: as letras de longe começam um pouco depois.
    const wave = 0.25 * clamp(distance / Math.max(params.tapRadius, 1), 0, 1);
    for (let k = letter.first; k < letter.end; k++) {
      const piece = pieces[k]!;
      piece.from = piece.u;
      piece.span = params.assembleSeconds * (0.6 - 0.08 * Math.sin(piece.phase));
      piece.t = -wave - piece.order * (params.assembleSeconds - piece.span);
    }
  };

  const collapse = (letter: Letter) => {
    letter.state = BREAKING;
    letter.inWord = false;
    letter.vDip += 1.5 * lively;
    assembled--;
    for (let k = letter.first; k < letter.end; k++) {
      const piece = pieces[k]!;
      piece.from = piece.u;
      piece.t = -0.5 * (1 - piece.order);
      piece.span = piece.afloat ? 1.1 + piece.pace : 2 + piece.pace * 2;
    }
  };

  const complete = () => {
    wordClock = 0;
    for (let i = 0; i < COUNT; i++) letters[i]!.inWord = true;
    for (const fn of listeners) fn();
  };

  /** O mar guarda poucos anéis: se todas as letras mandassem os seus, apagariam o toque da pessoa. */
  const ripple = (letter: Letter, strength: number) => {
    if (quiet > 0) return;
    quiet = 0.2;
    matter.tap(point.set(letter.x, 0, letter.z), strength);
  };

  const finish = (letter: Letter) => {
    letter.state = WHOLE;
    letter.clock = 0;
    letter.hold = params.wholeSeconds + rng.range(-2, 5);
    assembled++;
    if (letter.lift < 2) ripple(letter, 0.4);
    if (assembled === COUNT) complete();
  };

  const moveLetter = (i: number, letter: Letter, dt: number) => {
    const slot = layout[i]!;
    if (!letter.held && !letter.inWord) {
      const drawing = world.drawing;
      if (drawing) {
        drawing.flowAt(letter.x, letter.z, flow.set(0, 0));
        const speed = flow.length();
        if (speed > 1.5) flow.multiplyScalar(1.5 / speed);
        letter.restX += flow.x * params.currentPush * dt;
        letter.restZ += flow.y * params.currentPush * dt;
      }
      letter.restX = clamp(letter.restX, BOUNDS.minX + MARGIN, BOUNDS.maxX - MARGIN);
      letter.restZ = clamp(letter.restZ, BOUNDS.minZ + MARGIN, BOUNDS.maxZ - MARGIN);
    }
    const x = letter.held ? letter.dragX : letter.inWord ? slot.x : letter.restX;
    const z = letter.held ? letter.dragZ : letter.inWord ? slot.z : letter.restZ;
    const lift = letter.held ? letter.dragLift : 0;
    // Mola sem repique: rápida na mão, pesada quando a letra volta sozinha.
    const pull = letter.held ? params.dragSpeed : letter.inWord ? 2.3 : 1.5;
    const fall = letter.held ? params.dragSpeed : 2.2;
    letter.vx += (pull * pull * (x - letter.x) - 2 * pull * letter.vx) * dt;
    letter.vz += (pull * pull * (z - letter.z) - 2 * pull * letter.vz) * dt;
    letter.vl += (fall * fall * (lift - letter.lift) - 2 * fall * letter.vl) * dt;
    letter.x += letter.vx * dt;
    letter.z += letter.vz * dt;
    letter.lift += letter.vl * dt;
    letter.grip += ((letter.held ? 1 : 0) - letter.grip) * Math.min(1, dt * 6);

    letter.vDip += (-70 * letter.dip - 7 * letter.vDip) * dt;
    letter.dip += letter.vDip * dt;
    letter.vRoll += (-60 * letter.roll - 6 * letter.vRoll) * dt;
    letter.roll += letter.vRoll * dt;
    letter.vPitch += (-60 * letter.pitch - 6 * letter.vPitch) * dt;
    letter.pitch += letter.vPitch * dt;
  };

  const landPiece = (letter: Letter, piece: Piece) => {
    piece.u = 1;
    piece.flash = 1;
    // Cada caco que chega empurra a letra, na proporção do tamanho dele.
    const push = Math.sqrt(piece.share) * lively;
    letter.vDip -= 4.2 * push;
    letter.vRoll -= clamp(piece.x * 0.55, -1.6, 1.6) * push;
    letter.vPitch -= 1.5 * push;
  };

  const advance = (letter: Letter, piece: Piece, dt: number) => {
    piece.flash *= Math.exp(-dt * 2.6);
    piece.landed += dt;
    if (letter.state === JOINING && piece.u < 1) {
      piece.t += dt;
      const p = clamp(piece.t / piece.span, 0, 1);
      if (p >= 1) return landPiece(letter, piece);
      // Recua um pouco, acelera e bate.
      const ease = reducedMotion ? smooth(p) : p * p * (1.85 * p - 0.85);
      piece.u = piece.from + (1 - piece.from) * ease;
    } else if (letter.state === BREAKING && piece.u !== 0) {
      piece.t += dt;
      const p = clamp(piece.t / piece.span, 0, 1);
      // Quem boia despenca; quem flutua se solta devagar.
      const ease = reducedMotion ? smooth(p) : piece.afloat ? p * p : 1 - (1 - p) ** 2 * (1 + 2 * p);
      piece.u = piece.from * (1 - ease);
      if (p >= 1) {
        piece.u = 0;
        piece.landed = 0;
      }
    }
  };

  const pick = (clientX: number, clientY: number): number => {
    const box = renderer.domElement.getBoundingClientRect();
    const perUnit = box.height / 2 / Math.tan((camera.fov * Math.PI) / 360);
    // De frente as letras estão espalhadas pela tela. De lado ou de cima elas se cobrem, e aí a da frente leva vantagem.
    const spread = isFramed(camera, layout);
    let best = -1;
    let bestScore = Infinity;
    for (let k = 0; k < pieces.length; k++) {
      const at = k * TEXELS * 4 + 12;
      point.set(data[at]!, data[at + 1]!, data[at + 2]!).applyMatrix4(camera.matrixWorldInverse);
      const depth = -point.z;
      if (depth < 1) continue;
      const radius = (data[at + 3]! * 0.75 * perUnit) / depth;
      point.applyMatrix4(camera.projectionMatrix);
      const x = box.left + ((point.x + 1) / 2) * box.width;
      const y = box.top + ((1 - point.y) / 2) * box.height;
      const distance = Math.hypot(clientX - x, clientY - y);
      if (distance - radius > FINGER) continue;
      // Dentro de vários cacos, ganha o de centro mais perto; fora de todos, o de borda mais perto.
      const score = (Math.max(0, distance - radius) * 10 + distance) * (spread ? 1 : depth);
      if (score < bestScore) {
        bestScore = score;
        best = pieces[k]!.letter;
      }
    }
    return best;
  };

  return {
    params,
    count: COUNT,
    get assembledCount() {
      return assembled;
    },
    onComplete: (fn) => void listeners.push(fn),

    tap(at) {
      // Um dedo sobre um caco que flutua acerta o mar bem atrás dele. Vale a letra na linha do dedo.
      const eye = camera.position;
      ray.copy(at).sub(eye);
      const reach = ray.length() || 1;
      ray.divideScalar(reach);
      // A mesma letra que o dedo pegaria: senão, tocar numa poderia montar só a vizinha.
      point.copy(at).project(camera);
      const box = renderer.domElement.getBoundingClientRect();
      const under = pick(box.left + ((point.x + 1) / 2) * box.width, box.top + ((1 - point.y) / 2) * box.height);
      let touched: Letter | null = letters[under] ?? null;
      let nearest = Infinity;
      if (!touched) letters.forEach((letter) => {
        const { scale } = letter;
        point.set(letter.x, letter.lift + letter.tall * scale * 0.6, letter.z).sub(eye);
        const along = clamp(point.dot(ray), 0, reach);
        if (point.addScaledVector(ray, -along).length() < 4.6 * scale && along < nearest) {
          nearest = along;
          touched = letter;
        }
      });
      const center: { x: number; z: number } = touched ?? at;
      const height = touched ? 0 : Math.max(0, at.y - 4);
      for (const letter of letters) {
        const distance = Math.hypot(letter.x - center.x, letter.z - center.z, height);
        if (distance <= params.tapRadius) assemble(letter, distance);
      }
    },

    pick,
    dragStart(i) {
      const letter = letters[i];
      if (!letter) return;
      letter.held = true;
      letter.fresh = true;
      letter.dragX = letter.x;
      letter.dragZ = letter.z;
      letter.dragLift = letter.lift;
      letter.grab = point.set(letter.x, letter.lift, letter.z).distanceTo(camera.position);
    },
    dragTo(i, at) {
      const letter = letters[i];
      if (!letter?.held) return;
      // Na tela, a letra mantém a distância que tinha do dedo quando foi pega.
      point.copy(at).project(camera);
      const { x, y } = point;
      if (letter.fresh) {
        letter.fresh = false;
        point.set(letter.x, letter.lift, letter.z).project(camera);
        letter.offX = point.x - x;
        letter.offY = point.y - y;
      }
      dragPoint(camera, x + letter.offX, y + letter.offY, letter.grab, MARGIN, point);
      letter.dragX = point.x;
      letter.dragZ = point.z;
      letter.dragLift = Math.min(40, point.y);
    },
    dragEnd(i) {
      const letter = letters[i];
      if (!letter?.held) return;
      letter.held = false;
      if (letter.inWord) return;
      letter.restX = letter.dragX;
      letter.restZ = letter.dragZ;
    },

    update({ dt, time, audio }) {
      if (markOf() !== layoutMark) settle(false);
      quiet -= dt;

      if (wordClock >= 0) {
        wordClock += dt;
        if (wordClock > RISE_SECONDS + params.wordSeconds) {
          wordClock = -1;
          for (let i = 0; i < COUNT; i++) {
            const letter = letters[i]!;
            letter.clock = letter.hold - TREMBLE_SECONDS - rng.range(0, 1.8);
            letter.restX = letter.home.x;
            letter.restZ = letter.home.z;
          }
        }
      }

      for (let i = 0; i < COUNT; i++) {
        const letter = letters[i]!;
        moveLetter(i, letter, dt);

        if (letter.state === WHOLE && wordClock < 0 && !letter.held) {
          letter.clock += dt;
          if (letter.clock >= letter.hold) collapse(letter);
        }
        const left = letter.state === WHOLE && wordClock < 0 ? letter.hold - letter.clock : Infinity;
        const tremble = clamp(1 - left / TREMBLE_SECONDS, 0, 1);

        if (letter.inWord && wordClock >= 0) {
          letter.word = Math.max(letter.word, smooth((wordClock - 0.35 - i * 0.055) / 2.5));
        } else if (!letter.inWord) letter.word = Math.max(0, letter.word - dt * 0.5);

        const scale = letter.home.scale + (layout[i]!.scale - letter.home.scale) * letter.word;
        letter.scale = scale;

        const band = audio.bands[i] ?? 0;
        letter.glow = Math.max(band, letter.glow * Math.exp(-dt * 3.5));
        const breath = 0.05 * Math.sin(time * 0.9 + i * 1.7) * lively;
        const glow = params.glow * (0.4 + breath + 0.65 * letter.glow + 0.2 * letter.grip);

        // Letra inteira: boia de pé, inclina com a onda e com o próprio movimento.
        const { x, z } = letter;
        const sea = matter.heightAt(x, z);
        const slopeX = (matter.heightAt(x + 2.5, z) - matter.heightAt(x - 2.5, z)) / 5;
        const slopeZ = (matter.heightAt(x, z + 2) - matter.heightAt(x, z - 2)) / 4;
        const loose = 1 - letter.word;
        const swim = sea + (letter.low - DRAFT) * scale;
        const hover = params.wordHeight * scale + 0.14 * Math.sin(time * 0.8 - i * 0.42) * lively;
        origin.set(x, swim * loose + hover * letter.word + letter.lift + letter.dip * 0.5 * scale, z);
        const sway = lively * clamp(1 - letter.word * 0.7, 0, 1);
        euler.set(
          clamp(slopeZ * 0.5, -0.2, 0.2) * loose + clamp(letter.vz * 0.02, -0.3, 0.3) * lively + letter.pitch,
          0.1 * Math.sin(time * 0.31 + i * 2.1) * sway * loose,
          clamp(slopeX * 0.6, -0.2, 0.2) * loose - clamp(letter.vx * 0.022, -0.35, 0.35) * lively + letter.roll +
            0.03 * Math.sin(time * 0.6 + i) * sway * loose,
        );
        letterTurn.setFromEuler(euler);

        let home = true;
        let landing = false;
        let middle = 0;
        let light = 0;
        let openness = 0;
        for (let k = letter.first; k < letter.end; k++) {
          const piece = pieces[k]!;
          const before = piece.u;
          advance(letter, piece, dt);
          if (piece.afloat && before > 0 && piece.u === 0) landing = true;
          const { u } = piece;
          if (u < 1) home = false;
          const at = k * TEXELS * 4;
          const seam = Math.max(piece.flash, tremble * (0.35 + 0.3 * Math.sin(time * 23 + piece.phase) * lively));

          if (u >= 1 && tremble === 0) {
            // Todos com os mesmos números, bit a bit: é o que fecha as frestas.
            data[at] = origin.x;
            data[at + 1] = origin.y;
            data[at + 2] = origin.z;
            turn.copy(letterTurn);
            offset.set(piece.x * scale, piece.y * scale, 0).applyQuaternion(turn);
            point.copy(origin).add(offset);
          } else {
            const wave = Math.sin(time * piece.pace + piece.phase) * lively;
            const drift = Math.cos(time * piece.pace * 0.7 + piece.phase * 2) * lively;
            const near = params.scatter * (1 - 0.35 * letter.grip) * scale;
            const trail = piece.lag * lively;
            const px = x + piece.rx * near + drift * 0.25 - clamp(letter.vx * trail, -5, 5);
            const pz = z + piece.rz * near - clamp(letter.vz * trail, -5, 5);
            let py = letter.lift;
            euler.set(piece.pitch, piece.yaw, piece.roll);
            if (piece.afloat) {
              const top = matter.heightAt(px, pz);
              const splash = Math.exp(-piece.landed * 2.4) * Math.sin(piece.landed * 6) * lively;
              py += top + piece.ry * scale - splash * 1.1;
              euler.x += clamp(slopeZ * 0.8, -0.4, 0.4) + wave * 0.07;
              euler.z += clamp(slopeX * 0.8, -0.4, 0.4) + drift * 0.06;
            } else {
              py += sea * 0.35 + (piece.ry * params.floatHeight * (0.65 + 0.6 * letter.home.height) + wave * 0.55 + letter.glow * 0.5 * lively) * scale;
              euler.x += wave * 0.14;
              euler.y += drift * 0.22;
              euler.z += wave * 0.1;
            }
            ruinTurn.setFromEuler(euler);
            whole.set(piece.x * scale, piece.y * scale, 0).applyQuaternion(letterTurn).add(origin);

            // O caminho depende só de `u`: dá para interromper em qualquer ponto sem salto.
            const bow = 4 * u * (1 - u) * (reducedMotion ? 0.3 : 1);
            point.set(
              px + (whole.x - px) * u + piece.arcX * bow * scale,
              py + (whole.y - py) * u + piece.arcY * bow * scale,
              pz + (whole.z - pz) * u + piece.arcZ * bow * scale,
            );
            const facing = u >= 1 ? 1 : 1 - (1 - u) ** 1.7;
            turn.slerpQuaternions(ruinTurn, letterTurn, clamp(facing, 0, 1));
            if (!reducedMotion && u > 0 && u < 1) {
              extra.setFromAxisAngle(piece.axis, piece.turns * Math.PI * 2 * smooth(facing));
              turn.multiply(extra);
            }
            if (tremble > 0 && lively) {
              point.x += Math.sin(time * 47 + piece.phase * 5) * 0.035 * tremble * scale;
              point.y += Math.sin(time * 53 + piece.phase * 3) * 0.035 * tremble * scale;
            }
            offset.set(piece.x * scale, piece.y * scale, 0).applyQuaternion(turn);
            data[at] = point.x - offset.x;
            data[at + 1] = point.y - offset.y;
            data[at + 2] = point.z - offset.z;
          }
          const open = clamp(1 - u, 0, 1);
          data[at + 3] = scale;
          data[at + 4] = turn.x;
          data[at + 5] = turn.y;
          data[at + 6] = turn.z;
          data[at + 7] = turn.w;
          data[at + 8] = Math.min(1, params.glow * (letter.glow + breath * letter.word) + 0.45 * letter.grip);
          data[at + 9] = letter.state === WHOLE && tremble === 0 ? 0 : Math.max(Math.sqrt(open), 1e-3);
          data[at + 10] = seam;
          data[at + 11] = letter.word * u;
          data[at + 12] = point.x;
          data[at + 13] = point.y;
          data[at + 14] = point.z;
          data[at + 15] = piece.radius * scale;
          middle += point.y * piece.share;
          light += piece.flash * piece.share;
          openness += open * piece.share;
        }
        if (landing) ripple(letter, 0.3);
        if (letter.state === JOINING && home) finish(letter);
        else if (letter.state === BREAKING && openness >= 1) letter.state = RUIN;
        matter.setGlow(i, x, middle, z, clamp(glow * (0.4 + 0.6 * openness) + light * 0.6, 0, 1));
      }
      uniforms.uWidth.value = params.lineWidth;
      uniforms.uWordWidth.value = params.wordLineWidth;
      uniforms.uWordFill.value = params.wordFill;
      shards.needsUpdate = true;
    },
    dispose: () => disposeTree(root),
  };
};
