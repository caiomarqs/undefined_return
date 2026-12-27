// Três objetos inteiros num mar de coisas quebradas (#555). No futuro, serão os projetos do autor.
// No mar, boiam. Soltos no ar, obedecem à lei do mundo: caem para cima, viram de ponta-cabeça
// e boiam no céu, como se ele fosse a água. Continuam à vista e podem ser trazidos de volta.
import {
  BufferAttribute,
  BufferGeometry,
  Color,
  Euler,
  Group,
  LatheGeometry,
  Matrix3,
  Matrix4,
  Mesh,
  PlaneGeometry,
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

const COUNT = 3;
/** Quantos já nascem no céu: a lei aparece antes de qualquer toque. */
const BORN_ALOFT = 1;
/** Folga do dedo, em pixels. */
const FINGER = 26;
/** Daqui para trás, arrastar para cima levanta o objeto em vez de afastá-lo mais. */
const FAR_Z = -58;
const NEAR_Z = BOUNDS.maxZ - 2;
/** Textos do shell nos cantos (margem de 1.5rem) e o player embaixo, no centro. Em pixels. */
const SHELL = { side: 46, player: { width: 280, height: 136 } } as const;
const EDGE = 12;

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));
const smooth = (n: number): number => {
  const t = clamp(n, 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------
// Formas

/** Sólido convexo com as quinas lapidadas: faces planas, e a luz corre só pela aresta. */
export function cutSolid(points: readonly Vector3[], faces: readonly (readonly number[])[], bevel: number): BufferGeometry {
  const position: number[] = [];
  const normal: number[] = [];
  const normals = faces.map((face) => {
    const [a, b, c] = [points[face[0]!]!, points[face[1]!]!, points[face[2]!]!];
    return b.clone().sub(a).cross(c.clone().sub(a)).normalize();
  });
  const inner = faces.map((face) => {
    const middle = face.reduce((sum, i) => sum.add(points[i]!), new Vector3()).divideScalar(face.length);
    return new Map(face.map((i) => [i, points[i]!.clone().lerp(middle, bevel)]));
  });
  const fan = (loop: readonly (readonly [number, number])[]) => {
    for (let i = 1; i < loop.length - 1; i++) {
      for (const [face, corner] of [loop[0]!, loop[i]!, loop[i + 1]!]) {
        position.push(...inner[face]!.get(corner)!.toArray());
        normal.push(...normals[face]!.toArray());
      }
    }
  };
  faces.forEach((face, f) => {
    fan(face.map((i) => [f, i] as const));
    face.forEach((a, k) => {
      const b = face[(k + 1) % face.length]!;
      const g = faces.findIndex((other) => other.some((i, n) => i === b && other[(n + 1) % other.length] === a));
      if (g > f) fan([[f, a], [g, a], [g, b], [f, b]]);
    });
  });
  points.forEach((point, corner) => {
    const axis = point.clone().normalize();
    const side = new Vector3(axis.y, axis.z, axis.x).cross(axis).normalize();
    const up = axis.clone().cross(side);
    const angle = (f: number) => Math.atan2(normals[f]!.dot(up), normals[f]!.dot(side));
    const around = faces.flatMap((face, f) => (face.includes(corner) ? [f] : []));
    fan(around.sort((a, b) => angle(a) - angle(b)).map((f) => [f, corner] as const));
  });
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(position), 3));
  geometry.setAttribute('normal', new BufferAttribute(new Float32Array(normal), 3));
  return geometry;
}

/** Contorno com os cantos arredondados, para girar no torno. */
function rounded(corners: readonly (readonly [number, number, number])[], closed: boolean): Vector2[] {
  const out: Vector2[] = [];
  corners.forEach(([x, y, radius], i) => {
    const at = new Vector2(x, y);
    if (radius === 0) return void out.push(at);
    const before = corners[(i + corners.length - 1) % corners.length]!;
    const after = corners[(i + 1) % corners.length]!;
    const a = at.clone().add(new Vector2(before[0] - x, before[1] - y).setLength(radius));
    const b = at.clone().add(new Vector2(after[0] - x, after[1] - y).setLength(radius));
    for (let k = 0; k <= 8; k++) {
      const t = k / 8;
      out.push(a.clone().lerp(at, t).lerp(at.clone().lerp(b, t), t));
    }
  });
  if (closed) out.push(out[0]!.clone());
  return out;
}

interface Shape {
  build(): BufferGeometry;
  /** Altura do filete embutido, no eixo da forma. */
  seam: number;
  /** Quanto o centro fica acima da água, em raios. */
  float: number;
  /** Faces planas, em pares opostos: `|n · p| = 1`. Vazio nas formas curvas. */
  planes: readonly (readonly [number, number, number])[];
  /** Inclinação de repouso. */
  lean: readonly [number, number];
}

const CUBE = 0.7;
const GEM = [0.86, 1.2] as const;
const SHAPES = {
  cube: {
    build: () => {
      const s = [-CUBE, CUBE];
      const points = s.flatMap((x) => s.flatMap((y) => s.map((z) => new Vector3(x, y, z))));
      return cutSolid(points, [[4, 6, 7, 5], [0, 1, 3, 2], [2, 3, 7, 6], [0, 4, 5, 1], [1, 5, 7, 3], [0, 2, 6, 4]], 0.09);
    },
    seam: 0.3,
    float: 0.3,
    planes: [[1 / CUBE, 0, 0], [0, 1 / CUBE, 0], [0, 0, 1 / CUBE]],
    lean: [0.16, -0.2],
  },
  sphere: { build: () => new SphereGeometry(0.88, 56, 36), seam: 0.3, float: 0.35, planes: [], lean: [0.2, 0.28] },
  ring: {
    build: () => {
      // Começa no meio do lado de dentro, para a emenda da normal cair num trecho reto.
      const [lo, hi, half] = [0.7, 1, 0.15];
      const profile = rounded([[lo, 0, 0], [lo, -half, 0.08], [hi, -half, 0.08], [hi, half, 0.08], [lo, half, 0.08]], true);
      return new LatheGeometry(profile, 72);
    },
    seam: 0,
    float: 0.5,
    planes: [],
    lean: [0.05, 0.16],
  },
  cone: {
    build: () => new LatheGeometry(rounded([[0, -0.72, 0], [0.84, -0.72, 0.1], [0, 1.12, 0.16], [0, 1.02, 0]], false), 64),
    seam: -0.34,
    float: 0.45,
    planes: [],
    lean: [0.1, -0.14],
  },
  octahedron: {
    build: () => {
      const [w, h] = GEM;
      const points = [[w, 0, 0], [-w, 0, 0], [0, h, 0], [0, -h, 0], [0, 0, w], [0, 0, -w]].map((p) => new Vector3(...p));
      return cutSolid(points, [[2, 4, 0], [2, 0, 5], [2, 5, 1], [2, 1, 4], [3, 0, 4], [3, 5, 0], [3, 1, 5], [3, 4, 1]], 0.09);
    },
    seam: 0.3,
    float: 0.45,
    planes: [[1, 1, 1], [1, 1, -1], [1, -1, 1], [1, -1, -1]].map(([x, y, z]) => [x! / GEM[0], y! / GEM[1], z! / GEM[0]] as const),
    lean: [0.12, 0.1],
  },
} as const satisfies Record<string, Shape>;
export type ShapeName = keyof typeof SHAPES;
export const SHAPE_NAMES = Object.keys(SHAPES) as ShapeName[];

function shapeGeometry(name: ShapeName): BufferGeometry {
  const geometry: BufferGeometry = SHAPES[name].build();
  const position = geometry.getAttribute('position');
  const seam = new Float32Array(position.count);
  for (let i = 0; i < seam.length; i++) seam[i] = position.getY(i) - SHAPES[name].seam;
  geometry.setAttribute('seam', new BufferAttribute(seam, 1));
  // O anel fica de pé, para se ver o céu através dele.
  if (name === 'ring') geometry.rotateX(Math.PI / 2);
  return geometry;
}

const planesOf = (name: ShapeName): Vector3[] => {
  const { planes }: Shape = SHAPES[name];
  return Array.from({ length: 4 }, (_, i) => new Vector3(...(planes[i] ?? [0, 0, 0])));
};

// ---------------------------------------------------------------------------
// Material

const CLEAR = /* glsl */ `
  float clearAir() {
    #ifdef USE_FOG
      return 1.0 - smoothstep(fogNear, fogFar, vFogDepth);
    #else
      return 1.0;
    #endif
  }
`;

const BODY_VERTEX = /* glsl */ `
  #include <fog_pars_vertex>
  attribute float seam;
  uniform float uSea;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying float vSeam;
  varying float vHeight;
  varying vec3 vLocal;
  void main() {
    vSeam = seam;
    vLocal = position;
    vNormal = mat3(modelMatrix) * normal;
    vec4 world = modelMatrix * vec4(position, 1.0);
    vWorld = world.xyz;
    vHeight = (world.y - uSea) / length(modelMatrix[1].xyz);
    vec4 mvPosition = viewMatrix * world;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const BODY_FRAGMENT = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uHorizon;
  uniform vec3 uMoon;
  uniform vec3 uDeep;
  uniform vec3 uLetter;
  uniform vec3 uAccent;
  uniform vec3 uBright;
  uniform float uSeam;
  uniform mat3 uTurn;
  uniform vec3 uPlanes[4];
  uniform float uTouch;
  varying vec3 vWorld;
  varying vec3 vNormal;
  varying float vSeam;
  varying float vHeight;
  varying vec3 vLocal;
  ${CLEAR}

  // Toda luz vira uma cor da mesma escada de azuis. Misturar com branco daria cinza.
  vec3 tone(float light) {
    vec3 c = mix(uDeep, uLetter * 0.55, smoothstep(0.0, 0.3, light));
    c = mix(c, uAccent, smoothstep(0.22, 0.62, light));
    return mix(c, uBright, smoothstep(0.55, 1.0, light));
  }

  // O mundo em volta, como a pedra o vê: céu, linha do horizonte, mar, lua e o rastro dela na água.
  float around(vec3 dir) {
    float sky = mix(0.5, 0.1, smoothstep(0.0, 0.55, dir.y));
    float sea = mix(0.3, 0.02, smoothstep(0.0, 0.4, -dir.y));
    float light = mix(sea, sky, smoothstep(-0.015, 0.015, dir.y));
    vec2 side = normalize(uMoon.xz);
    float path = max(dot(normalize(dir.xz + 1e-4), side), 0.0);
    light += 0.75 * pow(path, 60.0) * smoothstep(0.02, -0.05, dir.y) * smoothstep(-0.75, -0.1, dir.y);
    float moon = max(dot(dir, uMoon), 0.0);
    return light + 1.4 * smoothstep(0.98, 0.993, moon) + 0.5 * pow(moon, 24.0);
  }

  // Segue a luz por dentro da pedra até ela sair. É o que faz as faces de trás aparecerem através das da frente.
  vec3 through(vec3 inner, vec3 n) {
    if (uPlanes[0] == vec3(0.0)) {
      vec3 far = normalize(n - 2.0 * dot(n, inner) * inner);
      vec3 leaving = refract(inner, -far, 1.42);
      return dot(leaving, leaving) < 0.01 ? reflect(inner, -far) : leaving;
    }
    vec3 at = vLocal;
    vec3 dir = inner * uTurn;
    for (int bounce = 0; bounce < 3; bounce++) {
      float reach = 1e3;
      vec3 face = vec3(0.0, 1.0, 0.0);
      for (int i = 0; i < 4; i++) {
        float speed = dot(uPlanes[i], dir);
        if (abs(speed) < 1e-4) continue;
        float t = (1.0 - sign(speed) * dot(uPlanes[i], at)) / abs(speed);
        if (t > 0.0 && t < reach) {
          reach = t;
          face = uPlanes[i] * sign(speed);
        }
      }
      face = normalize(face);
      vec3 leaving = refract(dir, -face, 1.42);
      if (dot(leaving, leaving) > 0.01) return uTurn * leaving;
      at += dir * reach;
      dir = reflect(dir, face);
    }
    return uTurn * dir;
  }

  void main() {
    vec3 n = normalize(vNormal);
    vec3 eye = normalize(cameraPosition - vWorld);
    float facing = max(dot(n, eye), 0.0);
    float thin = 1.0 - facing;

    // Vidro: a luz entra, atravessa e sai do outro lado, e o mundo aparece de cabeça para baixo lá dentro.
    vec3 inner = refract(-eye, n, 1.0 / 1.42);
    float glass = around(through(inner, n));

    // Leite: a pedra guarda a luz da lua por dentro, e por isso é clara mesmo contra o mar escuro.
    float front = max(dot(n, normalize(vec3(uMoon.x * -0.9, 0.62, 0.75))) * 0.6 + 0.4, 0.0);
    float moon = max(dot(n, normalize(uMoon + vec3(0.0, 0.35, 0.0))), 0.0);
    float milk = 0.45 + 0.4 * front * front + 0.3 * moon;
    float light = mix(milk, glass, 0.55 * facing + 0.08);
    // A lua focada na barriga da pedra, do lado oposto ao dela.
    float focus = max(dot(normalize(inner), normalize(vec3(uMoon.x, -0.3, uMoon.z))), 0.0);
    light += (0.16 * pow(focus, 6.0) + 0.3 * pow(focus, 40.0)) * facing;
    light += 0.35 * thin * thin * thin;

    // Verniz: reflexo nítido por cima, mais forte de raspão.
    float shine = min(0.05 + 0.95 * pow(thin, 4.0), 0.85);
    light = mix(light, around(reflect(-eye, n)) + 0.15, shine);
    vec3 halfway = normalize(eye + normalize(vec3(uMoon.x * -0.9, 0.9, 0.75)));
    light += 0.9 * pow(max(dot(n, halfway), 0.0), 260.0);
    // Molhada perto da água.
    light *= mix(0.85, 1.0, smoothstep(0.0, 0.3, vHeight));

    // Filete embutido: a única marca, e o sinal de que está fechado e inteiro.
    float px = fwidth(vSeam);
    float line = 1.0 - smoothstep(0.024, 0.024 + max(px, 0.012), abs(vSeam));
    float groove = 1.0 - smoothstep(0.045, 0.06 + px, abs(vSeam));
    light *= 1.0 - 0.6 * groove;
    vec3 color = tone(light + uTouch * (0.3 + 0.4 * thin));
    color = mix(color, tone(0.3 + 0.7 * uSeam), line);

    color = mix(uHorizon, color, clearAir());
    gl_FragColor = vec4(color, 1.0);
    #include <colorspace_fragment>
  }
`;

const REFLECTION_VERTEX = /* glsl */ `
  #include <fog_pars_vertex>
  uniform float uRadius;
  varying vec2 vUv;
  void main() {
    vUv = vec2(position.x * 2.0, 0.5 - position.y);
    // Pendurado na linha da água, de frente para a câmera.
    vec4 mvPosition = modelViewMatrix * vec4(0.0, 0.0, 0.0, 1.0);
    mvPosition.xy += vec2(vUv.x * uRadius * 1.25, (0.12 - vUv.y * 2.6) * uRadius);
    // Deitado sobre o mar sem sair do lugar na tela, e puxado para a câmera o bastante para as ondas não o cortarem.
    vec3 ray = transpose(mat3(viewMatrix)) * mvPosition.xyz;
    float down = min(ray.y, -0.01);
    float t = (modelMatrix[3].y - cameraPosition.y) / down;
    mvPosition.xyz *= min(t, 1.2) * (1.0 - 8.0 / max(-mvPosition.z, 20.0));
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const REFLECTION_FRAGMENT = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uLetter;
  uniform vec3 uAccent;
  uniform float uLift;
  uniform float uTime;
  uniform float uSeed;
  varying vec2 vUv;
  ${CLEAR}
  void main() {
    // Faixas deitadas que se alargam para perto da câmera, como o reflexo das letras.
    float v = vUv.y;
    float wave = sin(v * 26.0 - uTime * 1.7 + uSeed) + 0.7 * sin(v * 43.0 + uTime * 2.3 + vUv.x * 3.0 + uSeed * 2.0);
    float shift = 0.2 * v * sin(v * 17.0 - uTime * 1.3 + uSeed);
    float width = 0.85 - 0.35 * v;
    float across = 1.0 - smoothstep(width * 0.2, width, abs(vUv.x + shift));
    float bars = mix(1.0, smoothstep(-0.3, 1.1, wave), smoothstep(0.0, 0.25, v));
    float fall = smoothstep(0.0, 0.06, v) * pow(1.0 - v, 1.4);
    float light = across * bars * fall * uLift * clearAir();
    gl_FragColor = vec4(mix(uLetter, uAccent, light * (1.0 - v)), light);
    #include <colorspace_fragment>
  }
`;

// ---------------------------------------------------------------------------

interface Thing {
  name: ShapeName;
  body: Mesh<BufferGeometry, ShaderMaterial>;
  reflection: Mesh<BufferGeometry, ShaderMaterial>;
  shape: Shape;
  radius: number;
  toRadius: number;
  /** Onde o céu o segura, em fração da altura do horizonte na tela. */
  roof: number;
  aloft: boolean;
  /** Foi levado pela pessoa: o lugar dele é escolha dela. */
  moved: boolean;
  held: boolean;
  fresh: boolean;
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
    reflection: 1,
    currentPush: 1.6,
  };

  const shared = {
    uHorizon: { value: space.horizonColor },
    uMoon: { value: space.moonDirection },
    uDeep: { value: new Color(0x011c3f) },
    uLetter: { value: new Color(0x3597ff) },
    uAccent: { value: new Color(0x85c0ff) },
    uBright: { value: new Color(0xcfe6ff) },
    uTime: { value: 0 },
  };
  const group = new Group();
  group.name = 'drift';
  const names = [...SHAPE_NAMES];
  const things: Thing[] = Array.from({ length: COUNT }, (_, i) => {
    const name = names.splice(Math.floor(rng.next() * names.length), 1)[0]!;
    const phase = rng.range(0, Math.PI * 2);
    const body = new Mesh(
      shapeGeometry(name),
      new ShaderMaterial({
        fog: true,
        vertexShader: BODY_VERTEX,
        fragmentShader: BODY_FRAGMENT,
        uniforms: { ...UniformsUtils.clone(UniformsLib.fog), ...shared, uSeam: { value: 0 }, uTouch: { value: 0 }, uSea: { value: 0 }, uTurn: { value: new Matrix3() }, uPlanes: { value: planesOf(name) } },
      }),
    );
    const reflection = new Mesh(
      new PlaneGeometry(1, 1),
      new ShaderMaterial({
        fog: true,
        transparent: true,
        depthWrite: false,
        vertexShader: REFLECTION_VERTEX,
        fragmentShader: REFLECTION_FRAGMENT,
        uniforms: {
          ...UniformsUtils.clone(UniformsLib.fog),
          ...shared,
          uRadius: { value: 1 },
          uLift: { value: 0 },
          uSeed: { value: phase },
        },
      }),
    );
    body.name = name;
    reflection.name = 'reflection';
    reflection.frustumCulled = false;
    group.add(body, reflection);
    return {
      name, body, reflection, shape: SHAPES[name], phase,
      radius: 2, toRadius: 2, roof: rng.range(0.36, 0.6), aloft: i >= COUNT - BORN_ALOFT, moved: false, held: false, fresh: false,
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
  const spun = new Matrix4();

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
    Math.max(EDGE + r * 1.3 + size.y * 0.02, horizon() * thing.roof);
  /** Longe das bordas e dos textos, para dar para pegar de novo. */
  const besideText = (px: number, r: number): number => {
    const side = Math.min(size.x / 2, SHELL.side + r);
    return clamp(px, side, size.x - side);
  };
  const lowest = (px: number, r: number): number => {
    const overPlayer = Math.abs(px - size.x / 2) < SHELL.player.width / 2 + r;
    return size.y - r - (overPlayer ? SHELL.player.height : EDGE);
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
    if (py < r + EDGE + my || py > lowest(px, r + mx) - my - swell) return false;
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
      // Um objeto na frente da lua esconderia a coisa mais bonita do céu.
      if (aloft) {
        const moon = seen(
          camera.position.x + space.moonDirection.x * 1e3,
          camera.position.y + space.moonDirection.y * 1e3,
          camera.position.z + space.moonDirection.z * 1e3,
          32,
        );
        if (Math.hypot(moon.x - spot.px, moon.y - spot.py) < moon.r * 1.6 + spot.r) continue;
      }
      best = spot;
      bestScore = score;
    }
    return best;
  };

  /** Dá um lugar a quem ainda não foi levado pela pessoa. `only` limita aos que uma letra cobriu. */
  const settle = (first: boolean, only: (thing: Thing) => boolean) => {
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

  /** Solto acima disto, sobe. Abaixo, a água o segura. */
  const grasp = (thing: Thing): number => thing.radius * 1.4;

  const move = (thing: Thing, dt: number) => {
    if (thing.held) {
      const k = params.dragSpeed;
      thing.vx += (k * k * (thing.toX - thing.x) - 2 * k * thing.vx) * dt;
      thing.vz += (k * k * (thing.toZ - thing.z) - 2 * k * thing.vz) * dt;
      thing.vl += (k * k * (thing.toLift - thing.lift) - 2 * k * thing.vl) * dt;
    } else {
      const at = seen(thing.restX, thing.lift, thing.restZ, thing.radius);
      if (thing.aloft) {
        // A tela muda de largura e a câmera passeia: no céu, ele nunca sai de vista.
        aim(besideText(at.x, at.r), roofY(thing, at.r));
        const t = (thing.restZ - camera.position.z) / Math.min(ray.z, -1e-3);
        const roof = camera.position.y + ray.y * t;
        const beside = besideText(at.x, at.r);
        if (beside !== at.x) thing.restX = camera.position.x + ray.x * t;
        // Acelera para cima como a chuva e freia ao chegar.
        const top = (roof - thing.lift) * 1.1;
        thing.vl = top < thing.vl ? thing.vl + (top - thing.vl) * Math.min(1, dt * 4) : Math.min(top, thing.vl + params.riseSpeed * dt);
      } else {
        const drawing = world.drawing;
        if (drawing) {
          drawing.flowAt(thing.x, thing.z, flow.set(0, 0));
          const speed = flow.length();
          if (speed > 1.5) flow.multiplyScalar(1.5 / speed);
          if (speed > 0) {
            thing.restX += flow.x * params.currentPush * dt;
            thing.restZ = clamp(thing.restZ + flow.y * params.currentPush * dt, BOUNDS.minZ + 6, NEAR_Z);
          }
        }
        const beside = besideText(at.x, at.r);
        if (beside !== at.x) thing.restX += ((beside - at.x) / focal()) * camera.position.distanceTo(point.set(thing.restX, 0, thing.restZ)) * Math.min(1, dt * 3);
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
      aim(px, clamp(y + thing.offY, EDGE + now.r, lowest(px, now.r)));
      const { position: eye } = camera;
      const toSea = ray.y < -1e-4 ? -eye.y / ray.y : 1e6;
      thing.toZ = clamp(ray.z < 0 ? eye.z + ray.z * toSea : NEAR_Z, FAR_Z, NEAR_Z);
      const t = (thing.toZ - eye.z) / Math.min(ray.z, -1e-3);
      thing.toX = clamp(eye.x + ray.x * t, BOUNDS.minX, BOUNDS.maxX);
      thing.toLift = Math.max(0, eye.y + ray.y * t);
    },

    dragEnd(i) {
      const thing = things[i];
      if (!thing?.held) return;
      thing.held = false;
      thing.restX = thing.toX;
      thing.restZ = thing.toZ;
      thing.aloft = thing.toLift > grasp(thing);
    },

    update({ dt, time, audio }) {
      renderer.getSize(size);
      const now = markOf();
      if (now !== mark) {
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
        if (things.some(covered)) settle(false, covered);
      }
      if (!reducedMotion) shared.uTime.value = time;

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

        const { uniforms } = thing.body.material;
        uniforms.uTouch!.value = 0.35 * thing.touch;
        uniforms.uSeam!.value = params.seamLight * (0.35 + 0.45 * audio.level + 0.7 * thing.touch);
        uniforms.uSea!.value = sea;
        (uniforms.uTurn!.value as Matrix3).setFromMatrix4(spun.makeRotationFromQuaternion(thing.body.quaternion));
        const mirror = thing.reflection.material.uniforms;
        thing.reflection.position.set(x, sea, z);
        mirror.uRadius!.value = radius;
        mirror.uLift!.value = params.reflection * (1 - smooth(thing.lift / (radius * 5)));
        thing.reflection.visible = mirror.uLift!.value > 0.01;
      }
    },
    dispose: () => disposeTree(group),
  };
};
