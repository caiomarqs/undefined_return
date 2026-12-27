// A lei deste mundo (#555): o que deveria cair, sobe. A chuva sai do mar e acelera rumo ao céu.
// O JS só escreve onde e quando cada gota nasce; a subida inteira é calculada no vertex shader.
import {
  DoubleSide,
  DynamicDrawUsage,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  Mesh,
  ShaderMaterial,
  UniformsLib,
  UniformsUtils,
} from 'three';
import { BOUNDS, type CreateLaw } from '../../core/contract';
import { disposeTree } from '../../core/dispose';
import { CLEAR, keepWidth, LINE_FRAGMENT, LINE_VERTEX, lineQuad, lineUniforms, RAMP } from '../lines';

/** Segundos de vida, iguais para todas: assim a vaga mais antiga é sempre a primeira a ficar livre. */
export const DROP_LIFE = 3.4;
export const DROPS = 1500;
const SPLASH_LIFE = 1.7;
const SPLASH = 40;
/** Toques que cabem no ar ao mesmo tempo. */
export const SPLASHES = 12;
const TOTAL = DROPS + SPLASH * SPLASHES;

/** Chove no mundo inteiro, mais no meio dele, e um tanto em volta de quem olha, que pode estar entre as letras. */
const WORLD = { x: (BOUNDS.minX + BOUNDS.maxX) / 2, z: (BOUNDS.minZ + BOUNDS.maxZ) / 2, reach: 170 } as const;
const AROUND = { share: 0.4, reach: 75 } as const;

const MOTION = /* glsl */ `
  attribute vec4 aFrom; // x, y, z e hora em que nasceu
  attribute vec4 aMove; // velocidade inicial e aceleração
  attribute vec4 aLook; // claridade, força, vida e raio do anel
  uniform float uTime;
  uniform float uLight;

  vec3 placeAt(float t) {
    // Para os lados a água freia; para cima, só acelera.
    float side = (1.0 - exp(-2.2 * t)) / 2.2;
    return aFrom.xyz + vec3(aMove.x * side, (aMove.y + 0.5 * aMove.w * t) * t, aMove.z * side);
  }
`;

const DROP_VERTEX = /* glsl */ `
  #include <fog_pars_fragment>
  ${MOTION}
  ${CLEAR}
  ${LINE_VERTEX}
  uniform float uTrail;
  uniform float uWidth;
  varying float vUp;
  varying float vTone;
  varying float vAlpha;

  void main() {
    gl_Position = NOWHERE;
    float age = uTime - aFrom.w;
    float life = aLook.z;
    if (age <= 0.0 || age >= life) return;
    // O rastro é onde a gota estava há pouco. Ao nascer, ele ainda está preso na água.
    vec3 head = (viewMatrix * vec4(placeAt(age), 1.0)).xyz;
    // Respingo vive menos e tem o rastro mais curto.
    float trail = uTrail * min(1.0, 1.4 * life / ${DROP_LIFE.toFixed(1)});
    vec3 tail = (viewMatrix * vec4(placeAt(max(0.0, age - trail)), 1.0)).xyz;
    float away = length(head);
    vUp = position.x;
    vTone = aLook.x + 0.3 * (uLight - 1.0);
    // Longe, a linha teria a mesma espessura e a chuva fecharia: ela se apaga. Colada na lente, também.
    vAlpha = min(1.0, aLook.y * uLight) * exp(-away * away / 26000.0) * clearAt(away) * smoothstep(2.0, 7.0, -head.z)
      * smoothstep(0.0, 0.03, age / life) * (1.0 - smoothstep(0.6, 1.0, age / life));
    if (vAlpha > 0.01) gl_Position = lineAt(tail, head, position.x, position.y, uWidth, vec2(0.0, 1.0));
  }
`;

const DROP_FRAGMENT = /* glsl */ `
  ${RAMP}
  ${LINE_FRAGMENT}
  varying float vUp;
  varying float vTone;
  varying float vAlpha;
  void main() {
    // Um traço reto e, no último quinto, a ponta.
    float tip = smoothstep(0.78, 0.82, vUp);
    gl_FragColor = vec4(ramp(min(1.0, vTone * (0.4 + 0.6 * vUp) + 0.45 * tip)), lineCover() * vAlpha * mix(0.3 + 0.5 * vUp, 1.0, tip));
    #include <colorspace_fragment>
  }
`;

const RING_VERTEX = /* glsl */ `
  #include <fog_pars_fragment>
  ${MOTION}
  ${CLEAR}
  varying vec2 vPlace;
  varying float vTone;
  varying float vAlpha;
  void main() {
    float age = (uTime - aFrom.w) / 1.1;
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    if (age <= 0.0 || age >= 1.0 || aLook.w <= 0.0) return;
    vPlace = vec2(position.x * 2.0 - 1.0, position.y) * 1.25;
    float size = aLook.w * (0.2 + 0.85 * sqrt(age));
    vec4 at = viewMatrix * vec4(aFrom.xyz + vec3(vPlace.x, 0.0, vPlace.y) * size, 1.0);
    float away = length(at.xyz);
    vTone = aLook.x * (1.0 - 0.5 * age);
    vAlpha = min(1.0, aLook.y * uLight) * (1.0 - age) * exp(-away * away / 26000.0) * clearAt(away);
    if (vAlpha < 0.01) return;
    // A onda anda debaixo do anel: puxado para a câmera, ele não some dentro dela e fica no mesmo lugar da tela.
    at.xyz *= 1.0 - 2.0 / max(-at.z, 8.0);
    gl_Position = projectionMatrix * at;
  }
`;

const RING_FRAGMENT = /* glsl */ `
  ${RAMP}
  uniform float uWidth;
  uniform float uRatio;
  varying vec2 vPlace;
  varying float vTone;
  varying float vAlpha;
  void main() {
    float r = length(vPlace);
    float px = fwidth(r);
    float cover = clamp(max(1.0, uWidth * uRatio) * 0.5 + 0.5 - abs(r - 1.0) / px, 0.0, 1.0);
    // Com poucos pixels de raio seria um borrão, e não um anel.
    cover *= smoothstep(0.7, 0.35, px);
    if (cover * vAlpha < 0.004) discard;
    gl_FragColor = vec4(ramp(vTone), cover * vAlpha);
    #include <colorspace_fragment>
  }
`;

export const createLaw: CreateLaw = ({ scene, camera, rng: root, world, reducedMotion }) => {
  const rng = root.fork('reverse-fall');
  const splashRng = root.fork('reverse-fall-splash');
  const { matter } = world;

  const params = {
    /** Gotas no ar ao mesmo tempo, sem música. */
    drops: 600,
    beatDrops: 1.3,
    riseSpeed: 1,
    dropLength: 1,
    lineWidth: 1,
    brightness: 1,
    highShine: 0.7,
    splashSize: 1,
  };

  const quad = lineQuad();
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
    uWidth: { value: params.lineWidth },
    uTrail: { value: 0.2 },
    ...lineUniforms(),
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
  // Por último: a chuva passa na frente das outras linhas.
  rings.renderOrder = 1;
  drops.renderOrder = 2;
  rings.frustumCulled = drops.frustumCulled = false;
  keepWidth(rings, uniforms);
  keepWidth(drops, uniforms);
  group.add(rings, drops);
  scene.add(group);

  const born = from.array as Float32Array;
  const moves = move.array as Float32Array;
  const looks = look.array as Float32Array;
  let clock = 0;
  let next = 0;
  let owed = 0;
  let splash = 0;
  let beat = 0;
  let high = 0;

  const touch = () => {
    from.needsUpdate = move.needsUpdate = look.needsUpdate = true;
  };

  /** Nasce na superfície do mar. Devolve falso se a vaga ainda está com uma gota no ar. */
  const release = (birth: number): boolean => {
    const at = next * 4;
    if (clock - born[at + 3]! < DROP_LIFE) return false;
    // Sorteia tudo antes de usar: cada gota gasta sempre a mesma quantidade de números.
    const near = rng.next() < AROUND.share;
    const far = rng.next();
    const angle = rng.range(0, Math.PI * 2);
    const force = rng.next();
    const weight = rng.next();
    const eye = camera.position;
    let reach = AROUND.reach * Math.sqrt(far);
    let x = eye.x + Math.cos(angle) * reach;
    let z = eye.z + Math.sin(angle) * reach;
    // De muito longe, em volta da câmera já não há mundo.
    if (!near || Math.hypot(x - WORLD.x, z - WORLD.z) > WORLD.reach) {
      reach = WORLD.reach * far ** 0.7;
      x = WORLD.x + Math.cos(angle) * reach;
      z = WORLD.z + Math.sin(angle) * reach;
    }
    born[at] = x;
    born[at + 1] = matter?.heightAt(x, z) ?? 0;
    born[at + 2] = z;
    born[at + 3] = birth;
    moves[at] = moves[at + 2] = 0;
    moves[at + 1] = 1.6 + 1.6 * force;
    moves[at + 3] = 6 + 5 * force;
    looks[at] = 0.25 + 0.3 * weight;
    looks[at + 1] = 0.45 + 0.5 * weight;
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
        // Resposta a um toque: na cor de ação.
        looks[at] = 0.8 + 0.2 * late;
        looks[at + 1] = 1;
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

      const share = reducedMotion ? 0.6 : 1;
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
      uniforms.uWidth.value = params.lineWidth;
    },
    dispose: () => disposeTree(group),
  };
};
