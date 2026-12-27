// A lei deste mundo (#555): o que deveria cair, sobe. A chuva sai do mar e acelera rumo ao céu.
// O JS só escreve onde e quando cada gota nasce; a subida inteira é calculada no vertex shader.
import {
  Color,
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  PlaneGeometry,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
  Vector2,
  Vector3,
} from 'three';
import type { CreateLaw } from '../../core/contract';
import { disposeTree } from '../../core/dispose';

/** Segundos de vida, iguais para todas: assim a vaga mais antiga é sempre a primeira a ficar livre. */
export const DROP_LIFE = 3.4;
export const DROPS = 1800;
const SPLASH_LIFE = 1.7;
const SPLASH = 40;
/** Toques que cabem no ar ao mesmo tempo. */
export const SPLASHES = 12;
const TOTAL = DROPS + SPLASH * SPLASHES;

/** Faixa de distância da câmera em que chove. */
const NEAR = 20;
const FAR = 250;

const MOTION = /* glsl */ `
  attribute vec4 aFrom; // x, y, z e hora em que nasceu
  attribute vec4 aMove; // velocidade inicial e aceleração
  attribute vec4 aLook; // largura, brilho, vida e raio do anel
  uniform float uTime;
  uniform float uLight;

  vec3 placeAt(float t) {
    // Para os lados a água freia; para cima, só acelera.
    float side = (1.0 - exp(-2.2 * t)) / 2.2;
    return aFrom.xyz + vec3(aMove.x * side, (aMove.y + 0.5 * aMove.w * t) * t, aMove.z * side);
  }
`;

const HAZE = /* glsl */ `
  float clearAt(float depth) {
    float clear = exp(-depth * depth / 32000.0);
    #ifdef USE_FOG
      clear *= 1.0 - smoothstep(fogNear, fogFar, depth);
    #endif
    return clear;
  }
`;

const DROP_VERTEX = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  ${MOTION}
  ${HAZE}
  uniform float uPixel;
  uniform float uTrail;
  varying vec2 vUv;
  varying float vLight;
  varying float vRatio;

  void main() {
    float age = uTime - aFrom.w;
    float life = aLook.z;
    if (age <= 0.0 || age >= life) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    // O rastro é onde a gota estava há pouco. Ao nascer, ele ainda está preso na água.
    vec3 head = (viewMatrix * vec4(placeAt(age), 1.0)).xyz;
    float depth = max(-head.z, 0.1);
    // Respingo vive menos e tem o rastro mais curto; ao longe ele cresce, para ainda ser um traço.
    float trail = uTrail * (1.0 + depth / 160.0) * min(1.0, 1.4 * life / ${DROP_LIFE.toFixed(1)});
    vec3 tail = (viewMatrix * vec4(placeAt(max(0.0, age - trail)), 1.0)).xyz;
    vec2 along = head.xy / depth - tail.xy / max(-tail.z, 0.1);
    float reach = length(along);
    along = reach > 1e-6 ? along / reach : vec2(0.0, 1.0);

    // Mais fina que um pixel, a gota apaga em vez de tremer.
    float thin = uPixel * depth;
    float width = max(aLook.x, thin);
    float cover = min(1.0, aLook.x / thin);

    vec3 at = mix(tail, head, position.y + 0.5);
    at.xy += vec2(along.y, -along.x) * position.x * 2.0 * width;
    at.xy += along * (position.y + 0.5) * width;
    vUv = vec2(position.x * 2.0, position.y + 0.5);
    vRatio = length(head - tail) / width + 1.0;
    vLight = aLook.y * uLight * mix(0.35, 1.0, cover) * clearAt(depth)
      * smoothstep(0.0, 0.05, age / life) * (1.0 - smoothstep(0.55, 1.0, age / life));
    gl_Position = projectionMatrix * vec4(at, 1.0);
  }
`;

const DROP_FRAGMENT = /* glsl */ `
  uniform vec3 uDeep;
  uniform vec3 uAccent;
  uniform vec3 uBright;
  varying vec2 vUv;
  varying float vLight;
  varying float vRatio;
  void main() {
    // Lágrima: cabeça redonda e cheia em cima, rastro que afina e some embaixo.
    float down = (1.0 - vUv.y) * vRatio;
    float wide = down < 1.0 ? sqrt(max(0.0, down * (2.0 - down))) : mix(0.3, 1.0, vUv.y * vUv.y);
    float edge = 1.0 - smoothstep(0.45, 1.0, abs(vUv.x) / max(wide, 0.05));
    float body = pow(vUv.y, 1.7);
    float head = exp(-down * 0.13) * min(1.0, vRatio * 0.12);
    vec3 color = mix(uDeep, mix(uAccent, uBright, head), min(1.0, 0.35 * body + head));
    gl_FragColor = vec4(color, min(1.0, edge * (0.55 * body + 0.6 * head) * vLight));
    #include <colorspace_fragment>
  }
`;

const RING_VERTEX = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  ${MOTION}
  ${HAZE}
  varying vec2 vUv;
  varying float vLight;
  varying float vAge;
  void main() {
    vAge = (uTime - aFrom.w) / 1.1;
    if (vAge <= 0.0 || vAge >= 1.0 || aLook.w <= 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      return;
    }
    vUv = position.xy * 2.0;
    float size = aLook.w * (0.25 + 1.1 * sqrt(vAge));
    vec4 at = viewMatrix * vec4(aFrom.xyz + vec3(vUv.x, 0.0, vUv.y) * size, 1.0);
    vLight = aLook.y * uLight * clearAt(-at.z);
    // A onda anda debaixo do anel: puxado para a câmera, ele não some dentro dela e fica no mesmo lugar da tela.
    at.xyz *= 1.0 - 2.0 / max(-at.z, 8.0);
    gl_Position = projectionMatrix * at;
  }
`;

const RING_FRAGMENT = /* glsl */ `
  uniform vec3 uDeep;
  uniform vec3 uAccent;
  varying vec2 vUv;
  varying float vLight;
  varying float vAge;
  void main() {
    float r = length(vUv);
    float soft = max(fwidth(r) * 1.2, 0.09);
    float ring = 1.0 - smoothstep(0.0, soft, abs(r - 0.78));
    // O clarão do instante em que a gota se solta.
    float flash = exp(-r * r * 5.0) * pow(1.0 - vAge, 5.0) * 1.3;
    float light = (ring * 0.5 * (1.0 - vAge) * (1.0 - vAge) + flash) * vLight;
    gl_FragColor = vec4(mix(uDeep, uAccent, min(1.0, 0.35 + flash)), min(1.0, light));
    #include <colorspace_fragment>
  }
`;

export const createLaw: CreateLaw = ({ scene, camera, renderer, rng: root, world, reducedMotion }) => {
  const rng = root.fork('reverse-fall');
  const splashRng = root.fork('reverse-fall-splash');
  const { matter } = world;

  const params = {
    /** Gotas no ar ao mesmo tempo, numa tela larga e sem música. */
    drops: 880,
    beatDrops: 1.3,
    riseSpeed: 1,
    dropLength: 1,
    dropWidth: 1,
    brightness: 0.95,
    highShine: 0.7,
    splashSize: 1,
  };

  const quad = new PlaneGeometry(1, 1);
  const from = new InstancedBufferAttribute(new Float32Array(TOTAL * 4), 4).setUsage(DynamicDrawUsage);
  const move = new InstancedBufferAttribute(new Float32Array(TOTAL * 4), 4).setUsage(DynamicDrawUsage);
  const look = new InstancedBufferAttribute(new Float32Array(TOTAL * 4), 4).setUsage(DynamicDrawUsage);
  for (let i = 0; i < TOTAL; i++) from.array[i * 4 + 3] = -1e3;
  const geometry = new InstancedBufferGeometry();
  geometry.index = quad.index;
  geometry.setAttribute('position', quad.getAttribute('position'));
  geometry.setAttribute('aFrom', from);
  geometry.setAttribute('aMove', move);
  geometry.setAttribute('aLook', look);
  geometry.instanceCount = TOTAL;

  const uniforms = {
    ...UniformsUtils.clone(UniformsLib.fog),
    uTime: { value: 0 },
    uLight: { value: 1 },
    uPixel: { value: 0.001 },
    uTrail: { value: 0.2 },
    uDeep: { value: new Color(0x3597ff) },
    uAccent: { value: new Color(0x85c0ff) },
    uBright: { value: new Color(0xcfe6ff) },
  };
  const material = (vertexShader: string, fragmentShader: string) =>
    new ShaderMaterial({
      uniforms,
      vertexShader,
      fragmentShader,
      fog: true,
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
    });
  const rings = new Mesh(geometry, material(RING_VERTEX, RING_FRAGMENT));
  const drops = new Mesh(geometry, material(DROP_VERTEX, DROP_FRAGMENT));
  const group = new Group();
  group.name = 'reverse-fall';
  // Depois da sombra que as letras montadas jogam no fundo: a gota da frente não escurece com ela.
  rings.renderOrder = 1;
  drops.renderOrder = 2;
  rings.frustumCulled = drops.frustumCulled = false;
  group.add(rings, drops);
  scene.add(group);

  const born = from.array as Float32Array;
  const moves = move.array as Float32Array;
  const looks = look.array as Float32Array;
  const size = new Vector2();
  const forward = new Vector3();
  let clock = 0;
  let next = 0;
  let owed = 0;
  let splash = 0;
  let beat = 0;
  let high = 0;

  const touch = () => {
    from.needsUpdate = move.needsUpdate = look.needsUpdate = true;
  };

  /** Nasce no mar que a câmera vê. Devolve falso se a vaga ainda está com uma gota no ar. */
  const release = (birth: number): boolean => {
    const at = next * 4;
    if (clock - born[at + 3]! < DROP_LIFE) return false;
    // Sorteia tudo antes de usar: cada gota gasta sempre a mesma quantidade de números.
    const u = rng.next();
    const across = rng.range(-1, 1);
    const force = rng.next();
    const weight = rng.next();
    const distance = NEAR + (FAR - NEAR) * u ** 1.35;
    const half = distance * Math.tan((camera.fov * Math.PI) / 360) * camera.aspect * 1.12 + 3;
    camera.getWorldDirection(forward);
    const flat = Math.hypot(forward.x, forward.z) || 1;
    const x = camera.position.x + (forward.x * distance - forward.z * across * half) / flat;
    const z = camera.position.z + (forward.z * distance + forward.x * across * half) / flat;
    born[at] = x;
    born[at + 1] = matter?.heightAt(x, z) ?? 0;
    born[at + 2] = z;
    born[at + 3] = birth;
    moves[at] = moves[at + 2] = 0;
    moves[at + 1] = 1.6 + 1.6 * force;
    moves[at + 3] = 6 + 5 * force;
    looks[at] = (0.03 + 0.045 * weight * weight) * params.dropWidth;
    looks[at + 1] = 0.45 + 0.55 * weight;
    looks[at + 2] = DROP_LIFE;
    looks[at + 3] = 0.75 + 0.75 * weight;
    next = (next + 1) % DROPS;
    return true;
  };

  return {
    params,
    gravity: 1,

    burst(point, strength) {
      if (strength <= 0) return;
      const power = Math.min(1.5, strength);
      const onSea = point.y < (matter?.heightAt(point.x, point.z) ?? 0) + 3;
      // Longe da câmera o respingo cresce, para o toque no céu ou no horizonte também responder.
      const scale = Math.max(1, camera.position.distanceTo(point) / 75) * params.splashSize;
      for (let k = 0; k < SPLASH; k++) {
        const at = (DROPS + splash * SPLASH + k) * 4;
        const angle = splashRng.range(0, Math.PI * 2);
        const out = splashRng.next();
        const force = splashRng.next();
        const late = splashRng.next();
        // As do meio sobem mais: o conjunto abre como uma coroa e se estica numa coluna.
        const spread = (0.8 + 5.5 * out * out) * power * scale;
        born[at] = point.x + Math.cos(angle) * 0.35 * scale;
        born[at + 1] = point.y;
        born[at + 2] = point.z + Math.sin(angle) * 0.35 * scale;
        born[at + 3] = clock + 0.4 * late * late;
        moves[at] = Math.cos(angle) * spread;
        moves[at + 1] = (1.5 + 7 * (1 - out) * force) * power * scale;
        moves[at + 2] = Math.sin(angle) * spread * 0.7;
        moves[at + 3] = (8 + 16 * (1 - out * 0.7) * (0.4 + 0.6 * force)) * power * scale;
        looks[at] = (0.05 + 0.08 * late * late) * scale;
        looks[at + 1] = 1.15;
        looks[at + 2] = SPLASH_LIFE * (0.55 + 0.45 * force);
        looks[at + 3] = onSea && k === 0 ? 3.2 * scale : 0;
      }
      splash = (splash + 1) % SPLASHES;
      touch();
    },

    update({ dt, audio }) {
      const pace = Math.max(0, params.riseSpeed) * (reducedMotion ? 0.5 : 1);
      const step = dt * pace;
      clock += step;

      // Sobe rápido e desce devagar: a batida vira uma leva de gotas, sem degrau.
      const hit = reducedMotion ? 0 : Math.min(1, Math.max(0, audio.beat));
      beat += (hit - beat) * (1 - Math.exp(-dt / (hit > beat ? 0.06 : 0.3)));
      high += (Math.min(1, Math.max(0, audio.high)) - high) * (1 - Math.exp(-dt / 0.18));

      // Em pé cabe menos chuva: conta por largura de tela, não por mundo.
      const share = Math.min(1.15, 0.3 + 0.45 * camera.aspect) * (reducedMotion ? 0.6 : 1);
      owed += ((params.drops * share * (1 + params.beatDrops * beat)) / DROP_LIFE) * step;
      const count = Math.floor(owed);
      owed -= count;
      let fresh = false;
      for (let i = 0; i < count; i++) {
        if (!release(clock - (step * i) / count)) break;
        fresh = true;
      }
      if (fresh) touch();

      uniforms.uTime.value = clock;
      uniforms.uLight.value = params.brightness * (1 + params.highShine * high);
      uniforms.uTrail.value = 0.2 * params.dropLength;
      renderer.getSize(size);
      uniforms.uPixel.value = (1.15 * Math.tan((camera.fov * Math.PI) / 360)) / Math.max(1, size.y);
    },
    dispose: () => disposeTree(group),
  };
};
