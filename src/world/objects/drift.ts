// Três objetos inteiros num mar de coisas quebradas (#555). No futuro, serão os projetos do autor.
// No mar, boiam. Soltos no ar, obedecem à lei do mundo: caem para cima, viram de ponta-cabeça
// e boiam no céu, como se ele fosse a água. Ficam ali, e podem ser trazidos de volta.
import {
  BoxGeometry,
  type BufferGeometry,
  Euler,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LatheGeometry,
  Mesh,
  OctahedronGeometry,
  Quaternion,
  ShaderMaterial,
  SphereGeometry,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector3,
} from 'three';
import { BOUNDS, type CreateObjects, type Levels } from '../../core/contract';
import { disposeTree } from '../../core/dispose';
import { CLEAR, keepWidth, LINE_FRAGMENT, LINE_VERTEX, lineQuad, lineUniforms, RAMP } from '../lines';
import { dragPoint, isFramed } from '../view';

const COUNT = 3;
/** Quantos já nascem no céu: a lei aparece antes de qualquer toque. */
const BORN_ALOFT = 1;
/** Folga do dedo, em pixels. */
const FINGER = 26;
const NEAR_Z = BOUNDS.maxZ - 2;
/** Textos do shell nos cantos (margem de 1.5rem) e o player embaixo, no centro. Em pixels. */
const SHELL = { side: 46, player: { width: 280, height: 136 } } as const;
const BORDER = 12;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const smooth = (n: number): number => {
  const t = clamp(n, 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Formas

type Point = readonly [number, number, number];

/** O que cada linha é, para o shader. */
const EDGE = 0;
/** Construção: diz que a forma é curva, sem competir com o contorno. */
const GUIDE = 1;
/** A volta que acende com a música: a única marca, e o sinal de que está fechado e inteiro. */
const SEAM = 2;
/** Onde uma face curva vira de costas para quem olha. */
const TURN = 3;
/** Contorno da esfera, que é um círculo sempre de frente. As pontas são ângulos. */
const LIMB = 4;

/** As linhas de uma forma, na escala 1. */
class Drawing {
  readonly from: number[] = [];
  readonly to: number[] = [];
  readonly kind: number[] = [];
  readonly sides: number[] = [];

  line(kind: number, a: Point, b: Point, sideA: Point = [0, 0, 0], sideB: Point = [0, 0, 0]): this {
    this.from.push(...a);
    this.to.push(...b);
    this.kind.push(kind);
    this.sides.push(...sideA, ...sideB);
    return this;
  }
  loop(kind: number, points: readonly Point[]): this {
    points.forEach((a, k) => this.line(kind, a, points[(k + 1) % points.length]!));
    return this;
  }
  /** Volta em torno do eixo y. */
  round(kind: number, radius: number, y: number): this {
    return this.loop(kind, around(radius, y));
  }
  build(): InstancedBufferGeometry {
    const quad = lineQuad();
    const geometry = new InstancedBufferGeometry();
    geometry.index = quad.index;
    geometry.setAttribute('position', quad.getAttribute('position'));
    geometry.setAttribute('aFrom', new InstancedBufferAttribute(new Float32Array(this.from), 3));
    geometry.setAttribute('aTo', new InstancedBufferAttribute(new Float32Array(this.to), 3));
    geometry.setAttribute('aKind', new InstancedBufferAttribute(new Float32Array(this.kind), 1));
    const sides = new Float32Array(this.sides);
    const [a, b] = [new Float32Array(sides.length / 2), new Float32Array(sides.length / 2)];
    for (let i = 0; i < sides.length; i++) (i % 6 < 3 ? a : b)[Math.floor(i / 6) * 3 + (i % 3)] = sides[i]!;
    geometry.setAttribute('aSideA', new InstancedBufferAttribute(a, 3));
    geometry.setAttribute('aSideB', new InstancedBufferAttribute(b, 3));
    geometry.instanceCount = this.kind.length;
    return geometry;
  }
}

/** Lados de tudo que é redondo. As linhas e a malha usam os mesmos pontos. */
const ROUND = 72;
const TAU = Math.PI * 2;
const around = (radius: number, y: number): Point[] =>
  Array.from({ length: ROUND }, (_, k) => {
    const angle = (k / ROUND) * TAU;
    return [radius * Math.sin(angle), y, radius * Math.cos(angle)] as const;
  });

/** Possíveis contornos de uma lateral redonda, de `a` (raio, altura) a `b`: a cada quadro, só os da vez aparecem. */
const flanks = (drawing: Drawing, a: readonly [number, number], b: readonly [number, number]): Drawing => {
  const [low, high] = [around(a[0], a[1]), around(b[0], b[1])];
  const [out, rise] = [b[1] - a[1], a[0] - b[0]];
  const side = (k: number): Point => {
    const angle = ((k + 0.5) / ROUND) * TAU;
    return [out * Math.sin(angle), rise, out * Math.cos(angle)];
  };
  low.forEach((point, k) => drawing.line(TURN, point, high[k]!, side(k - 1), side(k)));
  return drawing;
};

interface Shape {
  body(): BufferGeometry;
  lines(): Drawing;
  /** Quanto o centro fica acima da água, em raios. */
  float: number;
  /** Inclinação de repouso. */
  lean: readonly [number, number];
}

const CUBE = 0.7;
const GEM = [0.86, 1.2] as const;
const BALL = 0.88;
const RING = { in: 0.7, out: 1, half: 0.15 } as const;
const CONE = { base: 0.84, low: -0.72, top: 1.12, seam: -0.34 } as const;
/** Altura da volta acesa nas formas inteiriças. */
const SEAM_Y = 0.3;

const square = (half: number, y: number): Point[] => [[-half, y, half], [half, y, half], [half, y, -half], [-half, y, -half]];
const diamond = (reach: number, y: number): Point[] => [[0, y, reach], [reach, y, 0], [0, y, -reach], [-reach, y, 0]];

const SHAPES = {
  cube: {
    body: () => new BoxGeometry(CUBE * 2, CUBE * 2, CUBE * 2),
    lines: () => {
      const drawing = new Drawing().loop(EDGE, square(CUBE, -CUBE)).loop(EDGE, square(CUBE, CUBE)).loop(SEAM, square(CUBE, SEAM_Y));
      square(CUBE, -CUBE).forEach(([x, y, z]) => drawing.line(EDGE, [x, y, z], [x, CUBE, z]));
      return drawing;
    },
    float: 0.3,
    lean: [0.16, -0.2],
  },
  sphere: {
    // Um fio menor que as linhas, porque as facetas da malha cortam caminho por dentro delas.
    body: () => new SphereGeometry(BALL * 0.998, 48, 32),
    lines: () => {
      const drawing = new Drawing().round(SEAM, Math.sqrt(BALL ** 2 - SEAM_Y ** 2), SEAM_Y);
      for (const tilt of [0, 1, 2, 3]) {
        const [sin, cos] = [Math.sin((tilt * Math.PI) / 4), Math.cos((tilt * Math.PI) / 4)];
        drawing.loop(GUIDE, around(BALL, 0).map(([x, , z]): Point => [x * cos, z, x * sin]));
      }
      drawing.round(GUIDE, BALL, 0);
      for (let k = 0; k < ROUND; k++) drawing.line(LIMB, [(k / ROUND) * TAU, 0, 0], [((k + 1) / ROUND) * TAU, 0, 0]);
      return drawing;
    },
    float: 0.35,
    lean: [0.2, 0.28],
  },
  ring: {
    body: () => {
      const { in: lo, out: hi, half } = RING;
      return new LatheGeometry([[lo, -half], [hi, -half], [hi, half], [lo, half], [lo, -half]].map(([x, y]) => new Vector2(x, y)), ROUND);
    },
    lines: () => {
      const { in: lo, out: hi, half } = RING;
      const drawing = new Drawing().round(SEAM, hi, 0);
      for (const radius of [lo, hi]) for (const y of [-half, half]) drawing.round(EDGE, radius, y);
      flanks(drawing, [hi, -half], [hi, half]);
      flanks(drawing, [lo, half], [lo, -half]);
      const rims = [around(lo, -half), around(hi, -half), around(hi, half), around(lo, half)];
      for (let k = 0; k < ROUND; k += ROUND / 8) drawing.loop(GUIDE, rims.map((rim) => rim[k]!));
      return drawing;
    },
    float: 0.5,
    lean: [0.05, 0.16],
  },
  cone: {
    body: () => new LatheGeometry([[0, CONE.low], [CONE.base, CONE.low], [0, CONE.top]].map(([x, y]) => new Vector2(x, y)), ROUND),
    lines: () => {
      const { base, low, top, seam } = CONE;
      const drawing = new Drawing().round(EDGE, base, low).round(SEAM, (base * (top - seam)) / (top - low), seam);
      const rim = around(base, low);
      for (let k = 0; k < ROUND; k += ROUND / 6) drawing.line(GUIDE, rim[k]!, [0, top, 0]);
      return flanks(drawing, [base, low], [0, top]);
    },
    float: 0.45,
    lean: [0.1, -0.14],
  },
  octahedron: {
    body: () => new OctahedronGeometry(1).scale(GEM[0], GEM[1], GEM[0]),
    lines: () => {
      const [w, h] = GEM;
      const drawing = new Drawing().loop(EDGE, diamond(w, 0)).loop(SEAM, diamond(w * (1 - SEAM_Y / h), SEAM_Y));
      for (const corner of diamond(w, 0)) drawing.line(EDGE, corner, [0, h, 0]).line(EDGE, corner, [0, -h, 0]);
      return drawing;
    },
    float: 0.45,
    lean: [0.12, 0.1],
  },
} as const satisfies Record<string, Shape>;
export type ShapeName = keyof typeof SHAPES;
export const SHAPE_NAMES = Object.keys(SHAPES) as ShapeName[];

interface Built {
  body: BufferGeometry;
  lines: InstancedBufferGeometry;
}
/** Uma forma é igual em todos os mundos. O `dispose` de um só esvazia a placa de vídeo, e o próximo a enche de novo. */
const built = new Map<ShapeName, Built>();
const shapeOf = (name: ShapeName): Built => {
  const known = built.get(name) ?? build(name);
  built.set(name, known);
  return known;
};

/** O anel fica de pé, para se ver o mundo através dele. */
const build = (name: ShapeName): Built => {
  const shape: Shape = SHAPES[name];
  const drawing = shape.lines();
  const body = shape.body();
  body.deleteAttribute('normal');
  body.deleteAttribute('uv');
  if (name === 'ring') {
    body.rotateX(Math.PI / 2);
    for (const list of [drawing.from, drawing.to, drawing.sides]) {
      for (let i = 0; i < list.length; i += 3) [list[i + 1], list[i + 2]] = [-list[i + 2]!, list[i + 1]!];
    }
  }
  return { body, lines: drawing.build() };
};

// ---------------------------------------------------------------------------
// Material

const BODY_VERTEX = /* glsl */ `
  #include <fog_pars_fragment>
  ${CLEAR}
  uniform vec3 uGround;
  uniform vec3 uStructure;
  varying vec3 vFill;
  void main() {
    vec4 seen = modelViewMatrix * vec4(position, 1.0);
    vFill = mix(uGround, uStructure, 0.16 * clearAt(-seen.z));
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

const LINES_VERTEX = /* glsl */ `
  #include <fog_pars_fragment>
  ${CLEAR}
  ${LINE_VERTEX}
  uniform float uWidth;
  uniform float uSeam;
  uniform float uTouch;
  attribute vec3 aFrom;
  attribute vec3 aTo;
  attribute float aKind;
  attribute vec3 aSideA;
  attribute vec3 aSideB;
  varying float vTone;
  varying float vAlpha;

  void main() {
    int kind = int(aKind + 0.5);
    vec3 a = aFrom;
    vec3 b = aTo;
    // Quem olha, no espaço da forma.
    mat3 turned = mat3(modelMatrix);
    vec3 eye = transpose(turned) * (cameraPosition - modelMatrix[3].xyz) / dot(turned[0], turned[0]);
    if (kind == ${TURN}) {
      if (dot(aSideA, eye - a) * dot(aSideB, eye - a) >= 0.0) {
        gl_Position = NOWHERE;
        return;
      }
    } else if (kind == ${LIMB}) {
      float away = length(eye);
      vec3 look = eye / away;
      vec3 side = normalize(cross(look, abs(look.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0)));
      vec3 up = cross(side, look);
      const float R = ${BALL.toFixed(3)};
      float radius = R * sqrt(max(0.0, 1.0 - R * R / (away * away)));
      vec3 middle = look * R * R / away;
      a = middle + (side * cos(aFrom.x) + up * sin(aFrom.x)) * radius;
      b = middle + (side * cos(aTo.x) + up * sin(aTo.x)) * radius;
    }
    vec3 p = (modelViewMatrix * vec4(a, 1.0)).xyz;
    vec3 q = (modelViewMatrix * vec4(b, 1.0)).xyz;
    vTone = kind == ${GUIDE} ? 0.12 : kind == ${SEAM} ? uSeam : 0.66;
    vTone = min(1.0, vTone + uTouch * (kind == ${GUIDE} ? 0.35 : 0.5));
    vAlpha = clearAt(-p.z);
    float width = uWidth * (kind == ${GUIDE} ? 0.7 : 1.0);
    gl_Position = vAlpha > 0.004 ? lineAt(p, q, position.x, position.y, width, vec2(kind == ${EDGE} ? 1.0 : 0.0)) : NOWHERE;
  }
`;

const LINES_FRAGMENT = /* glsl */ `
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

interface Thing {
  name: ShapeName;
  body: Mesh<BufferGeometry, ShaderMaterial>;
  lines: Mesh<BufferGeometry, ShaderMaterial>;
  shape: Shape;
  radius: number;
  toRadius: number;
  /** Onde o céu o segura quando nasce ou é solto: em fração da altura do horizonte na tela e, daí em diante, no mundo. */
  roof: number;
  ceiling: number;
  aloft: boolean;
  /** Foi levado pela pessoa: o lugar dele é escolha dela. */
  moved: boolean;
  held: boolean;
  fresh: boolean;
  /** Distância até a câmera quando foi pego. */
  grab: number;
  offX: number;
  offY: number;
  restX: number;
  restZ: number;
  toX: number;
  toZ: number;
  toLift: number;
  x: number;
  z: number;
  lift: number;
  vx: number;
  vz: number;
  vl: number;
  /** 0 de pé no mar, 1 de ponta-cabeça no céu. */
  flip: number;
  yaw: number;
  spin: number;
  dip: number;
  vDip: number;
  tiltX: number;
  tiltZ: number;
  touch: number;
  phase: number;
}

const SILENCE: Levels = { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) };

export const createObjects: CreateObjects = ({ scene, camera, renderer, rng: root, world, reducedMotion }) => {
  const { space, matter, letters } = world;
  if (!space || !matter || !letters) throw new Error('drift: space, matter e letters precisam existir antes dos objetos');
  const { layout } = space;
  const rng = root.fork('drift');
  const lively = reducedMotion ? 0 : 1;

  const params = {
    size: 1,
    dragSpeed: 7,
    riseSpeed: 7,
    tapSpin: 5,
    idleSpin: 0.12,
    seamLight: 1,
    lineWidth: 1.5,
    currentPush: 1.6,
  };

  const shared = {
    ...UniformsUtils.clone(UniformsLib.fog),
    ...lineUniforms(),
    uGround: { value: space.horizonColor },
    uWidth: { value: params.lineWidth },
  };
  const skin = new ShaderMaterial({
    fog: true,
    vertexShader: BODY_VERTEX,
    fragmentShader: BODY_FRAGMENT,
    uniforms: shared,
    // Atrás das próprias linhas, para a face não comer metade da espessura delas.
    polygonOffset: true,
    polygonOffsetFactor: 2,
    polygonOffsetUnits: 2,
  });
  const group = new Group();
  group.name = 'drift';
  const names = [...SHAPE_NAMES];
  const things: Thing[] = Array.from({ length: COUNT }, (_, i) => {
    const name = names.splice(Math.floor(rng.next() * names.length), 1)[0]!;
    const phase = rng.range(0, Math.PI * 2);
    const geometry = shapeOf(name);
    const body = new Mesh(geometry.body, skin);
    const lines = new Mesh(
      geometry.lines,
      new ShaderMaterial({
        fog: true,
        transparent: true,
        depthWrite: false,
        vertexShader: LINES_VERTEX,
        fragmentShader: LINES_FRAGMENT,
        uniforms: { ...shared, uSeam: { value: 0 }, uTouch: { value: 0 } },
      }),
    );
    body.name = name;
    lines.name = 'lines';
    lines.frustumCulled = false;
    keepWidth(lines, shared);
    body.add(lines);
    group.add(body);
    return {
      name, body, lines, shape: SHAPES[name], phase,
      radius: 2, toRadius: 2, roof: rng.range(0.36, 0.6), ceiling: 0, aloft: i >= COUNT - BORN_ALOFT, moved: false, held: false, fresh: false, grab: 0,
      offX: 0, offY: 0, restX: 0, restZ: 0, toX: 0, toZ: 0, toLift: 0, x: 0, z: 0, lift: 0, vx: 0, vz: 0, vl: 0,
      flip: 0, yaw: rng.range(-0.7, 0.7), spin: 0, dip: 0, vDip: 0, tiltX: 0, tiltZ: 0, touch: 0,
    };
  });
  scene.add(group);

  // Reaproveitados a cada quadro.
  const size = new Vector2();
  const point = new Vector3();
  const ray = new Vector3();
  const pixel = { x: 0, y: 0, r: 0 };
  const flow = new Vector2();
  const euler = new Euler();
  const turn = new Quaternion();
  const lean = new Quaternion();

  /** Pixels por unidade do mundo, a uma unidade da câmera. */
  const focal = (): number => size.y / 2 / Math.tan((camera.fov * Math.PI) / 360);
  /** Centro e raio na tela, em pixels. */
  const seen = (x: number, y: number, z: number, radius: number) => {
    point.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
    const depth = Math.max(0.1, -point.z);
    point.applyMatrix4(camera.projectionMatrix);
    pixel.x = ((point.x + 1) / 2) * size.x;
    pixel.y = ((1 - point.y) / 2) * size.y;
    pixel.r = (radius * focal()) / depth;
    return pixel;
  };
  const aim = (px: number, py: number) =>
    ray.set((px / size.x) * 2 - 1, 1 - (py / size.y) * 2, 0.5).unproject(camera).sub(camera.position).normalize();
  /** Linha do horizonte no meio da tela, em pixels. */
  const horizon = (): number => {
    camera.getWorldDirection(ray);
    return clamp(size.y / 2 - (-ray.y / Math.max(Math.hypot(ray.x, ray.z), 0.05)) * focal(), size.y * 0.1, size.y * 0.8);
  };
  const roofY = (thing: Thing, r: number): number =>
    Math.max(BORDER + r * 1.3 + size.y * 0.02, horizon() * thing.roof);
  /** Longe das bordas e dos textos, para dar para pegar de novo. */
  const besideText = (px: number, r: number): number => {
    const side = Math.min(size.x / 2, SHELL.side + r);
    return clamp(px, side, size.x - side);
  };
  const lowest = (px: number, r: number): number => {
    const overPlayer = Math.abs(px - size.x / 2) < SHELL.player.width / 2 + r;
    return size.y - r - (overPlayer ? SHELL.player.height : BORDER);
  };

  // -------------------------------------------------------------------------
  // Onde nascem

  /** O maior pedaço do objeto, contado do centro, com o tranco e o balanço. */
  const REACH = 1.2;
  /** Quanto a câmera anda para cada lado, em relação à distância até as letras. */
  const SWAY = { x: 0.055, y: 0.021 };

  /**
   * Livre dos textos, da palavra montada e das ruínas, para um disco na tela. `slack` encolhe as folgas,
   * `swell` é quanto a onda pode erguê-lo e `wave`, quanto o ergue agora.
   */
  const isFree = (px: number, py: number, r: number, depth: number, slack: number, swell: number, wave: number): boolean => {
    let middle = 0;
    for (const slot of layout) middle += Math.hypot(camera.position.y, camera.position.z - slot.z) / layout.length;
    // O que está em outra profundidade desliza em relação às letras quando a câmera anda.
    const slide = Math.abs(middle / depth - 1) * focal() * slack;
    const [mx, my] = [slide * SWAY.x + 4, slide * SWAY.y + 4];
    if (px !== besideText(px, r + mx)) return false;
    if (py < r + BORDER + my || py > lowest(px, r + mx) - my - swell) return false;
    for (const slot of layout) {
      const s = slot.scale;
      const top = seen(slot.x, 10.4 * s, slot.z, 3.1 * s);
      const [x, y0, w] = [top.x, top.y, top.r];
      // Erguida, a palavra deixa um vão até o mar. O `_` é a letra que desce mais nele.
      const y1 = seen(slot.x, 1.4 * s, slot.z + 0.6 * s, 0).y;
      const dx = Math.max(0, Math.abs(px - x) - w - mx);
      const dy = Math.max(0, y0 - py - my, py - y1 - my) - swell;
      if (Math.hypot(dx, Math.max(0, dy)) < r) return false;
    }
    // `pick` já dá 26 px de folga: testar 8 px para dentro deixa uns 15 px livres em volta do disco.
    const box = renderer.domElement.getBoundingClientRect();
    for (let ring = r - 8; ring > -18; ring -= 36) {
      const at = Math.max(0, ring);
      const steps = Math.max(1, Math.ceil((at * 2 * Math.PI) / 24));
      for (let k = 0; k < steps; k++) {
        const angle = (k / steps) * Math.PI * 2;
        if (letters.pick(box.left + px + Math.cos(angle) * at, box.top + py - wave + Math.sin(angle) * at) >= 0) return false;
      }
    }
    return true;
  };

  interface Spot {
    x: number;
    z: number;
    lift: number;
    radius: number;
    px: number;
    py: number;
    r: number;
  }

  /** Raio no mundo: perto cresce menos e longe diminui menos do que a perspectiva mandaria. */
  const radiusAt = (depth: number): number => {
    let scale = 0;
    let middle = 0;
    for (const slot of layout) {
      scale += slot.scale / layout.length;
      middle += Math.hypot(camera.position.y, camera.position.z - slot.z) / layout.length;
    }
    return 2.9 * scale * (depth / middle) ** 0.5;
  };

  /** Sorteia lugares na tela, que é onde a pessoa vê, e fica com os livres. */
  const search = (aloft: boolean, thing: Thing, taken: readonly Spot[], slack: number, seeds: ReturnType<typeof rng.fork>, swell: number): Spot | null => {
    // Só a parte do mar que está dentro dos limites do mundo.
    const top = seen(0, 0, BOUNDS.minZ + 6, 0).y;
    const bottom = Math.min(size.y, seen(0, 0, NEAR_Z, 0).y);
    let best: Spot | null = null;
    let bestScore = -Infinity;
    for (let n = 0; n < 240; n++) {
      const px = seeds.next() * size.x;
      const down = seeds.next();
      const wish = seeds.next();
      let [x, z, depth, py, lift] = [0, 0, 0, 0, 0];
      if (aloft) {
        z = -10 - 40 * down;
        depth = Math.hypot(camera.position.z - z, 8);
        py = roofY(thing, (radiusAt(depth) * slack * REACH * focal()) / depth);
        aim(px, py);
        const t = (z - camera.position.z) / Math.min(ray.z, -1e-3);
        x = camera.position.x + ray.x * t;
        lift = camera.position.y + ray.y * t;
      } else {
        py = top + (bottom - top) * down;
        aim(px, py);
        if (ray.y > -1e-3) continue;
        const t = -camera.position.y / ray.y;
        x = camera.position.x + ray.x * t;
        z = camera.position.z + ray.z * t;
        depth = t;
        if (z < BOUNDS.minZ + 6 || z > NEAR_Z || Math.abs(x) > BOUNDS.maxX - 4) continue;
      }
      const radius = radiusAt(depth) * slack;
      const at = seen(x, lift + (aloft ? 0 : thing.shape.float * radius), z, radius * REACH);
      const spot: Spot = { x, z, lift, radius, px: at.x, py: at.y, r: at.r };
      let apart = Math.min(size.x, size.y) * 0.8;
      for (const other of taken) apart = Math.min(apart, Math.hypot(spot.px - other.px, spot.py - other.py) - spot.r - other.r);
      if (apart < 60 * slack) continue;
      // Longe um do outro, com um tanto de acaso: três objetos em fila pareceriam vitrine.
      const score = apart * (0.55 + 0.45 * wish);
      const wave = aloft ? 0 : (matter.heightAt(x, z) * focal()) / depth;
      if (score <= bestScore || !isFree(spot.px, spot.py, spot.r, depth, slack, aloft ? 0 : (0.9 * swell * focal()) / depth, wave)) continue;
      best = spot;
      bestScore = score;
    }
    return best;
  };

  /** Dá um lugar a quem ainda não foi levado pela pessoa. `only` limita aos que uma letra cobriu. */
  const settle = (first: boolean, only: (thing: Thing) => boolean) => {
    // Os lugares são escolhidos na tela em que o mundo nasceu. Vistos de outro lado, eles ficam onde estão.
    if (!first && !isFramed(camera, layout)) return;
    renderer.getSize(size);
    camera.updateMatrixWorld();
    // Sequência própria e sempre do começo: a mesma tela dá sempre os mesmos lugares.
    const seeds = root.fork('drift-place');
    let swell = 0;
    for (let k = 0; k < 40; k++) swell = Math.max(swell, Math.abs(matter.heightAt((k % 8) * 20 - 70, Math.floor(k / 8) * 12 - 24)));
    const taken: Spot[] = [];
    for (const thing of things) {
      if (thing.moved || only(thing)) continue;
      const at = seen(thing.restX, thing.aloft ? thing.lift : thing.shape.float * thing.radius, thing.restZ, thing.radius * REACH);
      taken.push({ x: thing.restX, z: thing.restZ, lift: thing.lift, radius: thing.radius, px: at.x, py: at.y, r: at.r });
    }
    for (const thing of things) {
      if (thing.moved || !only(thing)) continue;
      let spot: Spot | null = null;
      // Se o traço ocupou o mar todo, primeiro aperta as folgas e o tamanho; depois, o objeto já nasce no céu.
      for (let slack = 1; slack > 0.6 && !spot; slack *= 0.86) spot = search(thing.aloft, thing, taken, slack, seeds, swell);
      for (let slack = 1; slack > 0.3 && !spot; slack *= 0.86) {
        spot = search(true, thing, taken, slack, seeds, swell);
        if (spot) thing.aloft = true;
      }
      if (!spot) {
        // Tela minúscula, sem lugar livre: no céu, lado a lado.
        const z = -20;
        const depth = camera.position.z - z;
        const radius = radiusAt(depth) * 0.4;
        const px = size.x * (0.25 + 0.25 * things.indexOf(thing));
        aim(px, roofY(thing, (radius * focal()) / depth));
        const t = -depth / Math.min(ray.z, -1e-3);
        spot = { x: camera.position.x + ray.x * t, z, lift: camera.position.y + ray.y * t, radius, px, py: 0, r: 0 };
        thing.aloft = true;
      }
      taken.push(spot);
      thing.toRadius = spot.radius;
      thing.restX = spot.x;
      thing.restZ = spot.z;
      if (thing.aloft) thing.ceiling = spot.lift;
      if (!first) continue;
      thing.radius = spot.radius;
      thing.x = spot.x;
      thing.z = spot.z;
      thing.lift = spot.lift;
      thing.flip = thing.aloft ? 1 : 0;
    }
  };

  // Antes do primeiro quadro as letras ainda não têm posição. Um quadro de duração zero as põe no lugar.
  letters.update({ dt: 0, time: 0, audio: SILENCE });
  settle(true, () => true);

  const markOf = (): number => {
    let mark = camera.aspect;
    for (let i = 0; i < layout.length; i++) mark = mark * 1.0000019 + layout[i]!.x * (i + 1) + layout[i]!.z * 1.37 + layout[i]!.scale;
    return mark;
  };
  let mark = markOf();
  /** Segundos até se arrumar na tela nova, e até conferir de novo, com as letras já paradas. */
  let soon = Infinity;
  let later = Infinity;
  const covered = (thing: Thing): boolean => {
    const at = seen(thing.restX, thing.shape.float * thing.radius, thing.restZ, 0);
    const box = renderer.domElement.getBoundingClientRect();
    return !thing.aloft && letters.pick(box.left + at.x, box.top + at.y) >= 0;
  };

  /** Até onde sobe quem é solto agora: à vista de quem o soltou, e dali não sai mais. */
  const ceilingFor = (thing: Thing): number => {
    const { position: eye } = camera;
    camera.getWorldDirection(ray);
    const flat = Math.hypot(ray.x, ray.z);
    const { x: lookX, z: lookZ } = ray;
    const least = thing.lift + thing.radius * 0.5;
    // De cima não há horizonte em que se apoiar.
    if (-ray.y / Math.max(flat, 1e-3) > Math.tan((camera.fov * Math.PI) / 360)) return clamp(least + thing.radius * 3, 0, 45);
    const at = seen(thing.toX, thing.toLift, thing.toZ, thing.radius);
    aim(besideText(at.x, at.r), roofY(thing, at.r));
    const ahead = (thing.toX - eye.x) * lookX + (thing.toZ - eye.z) * lookZ;
    const reach = ahead / Math.max(ray.x * lookX + ray.z * lookZ, 0.05 * flat);
    return Math.max(least, Math.min(80, eye.y + ray.y * reach));
  };

  /** Solto acima disto, sobe. Abaixo, a água o segura. */
  const grasp = (thing: Thing): number => thing.radius * 1.4;

  const move = (thing: Thing, dt: number) => {
    if (thing.held) {
      const k = params.dragSpeed;
      thing.vx += (k * k * (thing.toX - thing.x) - 2 * k * thing.vx) * dt;
      thing.vz += (k * k * (thing.toZ - thing.z) - 2 * k * thing.vz) * dt;
      thing.vl += (k * k * (thing.toLift - thing.lift) - 2 * k * thing.vl) * dt;
    } else {
      if (thing.aloft) {
        // Acelera para cima como a chuva e freia ao chegar.
        const top = (thing.ceiling - thing.lift) * 1.1;
        thing.vl = top < thing.vl ? thing.vl + (top - thing.vl) * Math.min(1, dt * 4) : Math.min(top, thing.vl + params.riseSpeed * dt);
      } else {
        const drawing = world.drawing;
        if (drawing) {
          drawing.flowAt(thing.x, thing.z, flow.set(0, 0));
          const speed = flow.length();
          if (speed > 1.5) flow.multiplyScalar(1.5 / speed);
          if (speed > 0) {
            thing.restX = clamp(thing.restX + flow.x * params.currentPush * dt, BOUNDS.minX + 4, BOUNDS.maxX - 4);
            thing.restZ = clamp(thing.restZ + flow.y * params.currentPush * dt, BOUNDS.minZ + 6, NEAR_Z);
          }
        }
        thing.vl += (-16 * thing.lift - 5.6 * thing.vl) * dt;
      }
      const k = 1.6;
      thing.vx += (k * k * (thing.restX - thing.x) - 2 * k * thing.vx) * dt;
      thing.vz += (k * k * (thing.restZ - thing.z) - 2 * k * thing.vz) * dt;
    }
    thing.x += thing.vx * dt;
    thing.z += thing.vz * dt;
    thing.lift += thing.vl * dt;
  };

  return {
    params,

    pick(clientX, clientY) {
      renderer.getSize(size);
      const box = renderer.domElement.getBoundingClientRect();
      let best = -1;
      let nearest = FINGER;
      for (let i = 0; i < COUNT; i++) {
        const { body, radius } = things[i]!;
        const at = seen(body.position.x, body.position.y, body.position.z, radius * params.size);
        const away = Math.hypot(clientX - box.left - at.x, clientY - box.top - at.y) - at.r;
        if (away <= nearest) [best, nearest] = [i, away];
      }
      return best;
    },

    tap(i) {
      const thing = things[i];
      if (!thing) return;
      thing.spin += params.tapSpin * (thing.spin < 0 ? -1 : 1) * (reducedMotion ? 0.3 : 1);
      thing.vDip -= 3 * thing.radius * lively;
      thing.touch = 1;
    },

    dragStart(i) {
      const thing = things[i];
      if (!thing) return;
      thing.held = thing.fresh = thing.moved = true;
      thing.touch = Math.max(thing.touch, 0.6);
      [thing.toX, thing.toZ, thing.toLift] = [thing.x, thing.z, thing.lift];
      thing.grab = point.set(thing.x, thing.lift, thing.z).distanceTo(camera.position);
    },

    dragTo(i, at) {
      const thing = things[i];
      if (!thing?.held) return;
      renderer.getSize(size);
      const finger = seen(at.x, at.y, at.z, 0);
      const { x, y } = finger;
      const now = seen(thing.x, thing.lift, thing.z, thing.radius * params.size);
      if (thing.fresh) {
        thing.fresh = false;
        // Mantém a distância que tinha do dedo quando foi pego.
        thing.offX = now.x - x;
        thing.offY = now.y - y;
      }
      const px = besideText(x + thing.offX, now.r);
      const py = clamp(y + thing.offY, BORDER + now.r, lowest(px, now.r));
      dragPoint(camera, (px / size.x) * 2 - 1, 1 - (py / size.y) * 2, thing.grab, 2, point);
      [thing.toX, thing.toLift, thing.toZ] = [point.x, point.y, point.z];
    },

    dragEnd(i) {
      const thing = things[i];
      if (!thing?.held) return;
      thing.held = false;
      thing.restX = thing.toX;
      thing.restZ = thing.toZ;
      renderer.getSize(size);
      thing.aloft = thing.toLift > grasp(thing);
      if (thing.aloft) thing.ceiling = ceilingFor(thing);
    },

    update({ dt, time, audio }) {
      renderer.getSize(size);
      const now = markOf();
      // Tela nova com a câmera longe do começo: ficam onde estão, e se arrumam quando ela volta.
      if (now !== mark && isFramed(camera, layout)) {
        mark = now;
        soon = 0.3;
        later = 6;
      }
      soon -= dt;
      later -= dt;
      if (soon <= 0) {
        soon = Infinity;
        settle(false, () => true);
      }
      if (later <= 0) {
        later = Infinity;
        if (isFramed(camera, layout) && things.some(covered)) settle(false, covered);
      }
      shared.uWidth.value = params.lineWidth;

      for (let i = 0; i < COUNT; i++) {
        const thing = things[i]!;
        const before = thing.lift;
        move(thing, dt);
        thing.radius += (thing.toRadius - thing.radius) * (1 - Math.exp(-dt * 1.5));
        const radius = thing.radius * params.size;

        const up = smooth(thing.lift / (radius * 6));
        thing.flip += ((thing.aloft ? up : 0) - thing.flip) * (1 - Math.exp(-dt * 1.3));

        thing.vDip += (-40 * thing.dip - 4.5 * thing.vDip) * dt;
        thing.dip += thing.vDip * dt;
        thing.spin *= Math.exp(-dt * 0.9);
        thing.yaw += (thing.spin + params.idleSpin * lively * (i % 2 ? -1 : 1)) * dt;
        thing.touch *= Math.exp(-dt * 1.8);

        const { x, z } = thing;
        const sea = matter.heightAt(x, z);
        const reach = Math.max(1, radius);
        const slopeX = (matter.heightAt(x + reach, z) - matter.heightAt(x - reach, z)) / (2 * reach);
        const slopeZ = (matter.heightAt(x, z + reach) - matter.heightAt(x, z - reach)) / (2 * reach);
        // Chegou à água de volta: ela responde.
        if (!thing.aloft && before > radius * 0.5 && thing.lift <= radius * 0.5) matter.tap(point.set(x, sea, z), 0.7);
        const follow = 1 - Math.exp(-dt * 5);
        thing.tiltX += (clamp(slopeZ * 0.9, -0.5, 0.5) - thing.tiltX) * follow;
        thing.tiltZ += (clamp(-slopeX * 0.9, -0.5, 0.5) - thing.tiltZ) * follow;

        // No céu ele boia no espelho das ondas: a mesma água, de cabeça para baixo.
        const wave = sea * (1 - up) - sea * 0.6 * up * lively;
        thing.body.position.set(x, wave + thing.shape.float * radius * (1 - thing.flip) + thing.lift + thing.dip, z);
        thing.body.scale.setScalar(radius);

        const [leanX, leanZ] = thing.shape.lean;
        const rock = 0.05 * lively * Math.sin(time * 0.7 + thing.phase);
        euler.set(
          thing.tiltX + rock + clamp(thing.vz * 0.03, -0.5, 0.5) * lively + Math.PI * thing.flip,
          0,
          thing.tiltZ - rock * 0.8 - clamp(thing.vx * 0.03, -0.5, 0.5) * lively,
        );
        turn.setFromEuler(euler);
        euler.set(leanX, thing.yaw, leanZ, 'YXZ');
        lean.setFromEuler(euler);
        euler.order = 'XYZ';
        thing.body.quaternion.multiplyQuaternions(turn, lean);

        const { uniforms } = thing.lines.material;
        uniforms.uTouch!.value = thing.touch;
        uniforms.uSeam!.value = params.seamLight * (0.3 + 0.55 * audio.level + 0.6 * thing.touch);
      }
    },
    dispose: () => disposeTree(group),
  };
};
