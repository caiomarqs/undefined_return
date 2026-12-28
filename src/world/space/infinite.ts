// Espaço infinito: o fundo chapado, a luz e a câmera, que a pessoa conduz (#514).
import {
  Color,
  DirectionalLight,
  Fog,
  Group,
  HemisphereLight,
  MathUtils,
  type PerspectiveCamera,
  Vector2,
  Vector3,
} from 'three';
import { BOUNDS, type CreateSpace, WORD } from '../../core/contract';
import { disposeTree } from '../../core/dispose';

/** O mesmo azul do shell: ao nascer, o mundo se desenha sobre a tela que já estava ali. */
const BACKGROUND = 0x023e7d;

const { clamp, lerp, smoothstep } = MathUtils;

// ---------------------------------------------------------------------------
// Enquadramento inicial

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
  /** Folga para o movimento da câmera, em relação à da tela larga. */
  room: number;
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
  room: 1,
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
  room: 0.6,
  rows: [
    { from: 0, to: 9, base: 0.465 },
    { from: 9, to: 16, base: 0.655 },
  ],
};

/** Áreas do shell, em px: textos nos quatro cantos e o player embaixo, no centro. */
export const SHELL = { side: 46, corner: 224, player: { width: 280, height: 136 } } as const;
const EDGE = 12;

/**
 * Quanto a câmera pode sair do repouso sem cortar nenhuma letra, em relação à distância até elas.
 * O movimento próprio usa só uma parte. O resto é folga, e fixa: assim a palavra tem sempre o mesmo lugar.
 */
const ROOM = { x: 0.02, y: 0.008, z: 0.012, roll: 0.0045 } as const;
const ROOM_ASIDE = { x: 0.032, y: 0.012 } as const;

export interface Framing {
  fov: number;
  base: Vector3;
  target: Vector3;
  distance: number;
  /** Quanto a câmera anda, em unidades do mundo, para cada amplitude relativa. */
  step: number;
}

const rad = Math.PI / 180;

/** Põe a câmera de frente, deslocada dentro da folga. Tudo de -1 a 1; em 0, é a posição inicial. */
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
    f.base.x + f.step * (ROOM.x * x + ROOM_ASIDE.x * swayX),
    f.base.y + f.step * (ROOM.y * y + ROOM_ASIDE.y * swayY),
    f.base.z + f.step * ROOM.z * z,
  );
  camera.lookAt(f.target);
  camera.rotateZ(ROOM.roll * roll);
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
 * em que cada linha cabe, mesmo com a câmera nos extremos da folga.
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
  out.step = out.distance * c.room;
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

// ---------------------------------------------------------------------------
// Câmera navegável

/** Quase a pino: a 90 graus a câmera não saberia para que lado é o alto da tela. */
const STEEPEST = 86 * rad;
/** Altura mínima da câmera: sobre o mar liso e sobre a onda que estiver debaixo dela. */
const LOWEST = 3.2;
const CLEARANCE = 1.8;
const FARTHEST = 300;
/** Até onde o ponto de interesse desliza, de perto. */
const SLIDE = { x: 62, minZ: -62, maxZ: 22 } as const;
/** Radianos por altura de tela arrastada. */
const TURN = { x: 2.8, y: 1.9 } as const;
const RECENTER_SECONDS = 1.3;
const ZOOM_STEP = 0.16;
/** Em logaritmo da distância por segundo: do mais longe ao mais perto em cerca de um segundo. */
const ZOOM_SPEED = 4;
/** O movimento próprio, em radianos e em fração da distância. */
const DRIFT = { yaw: 0.013, pitch: 0.004, distance: 0.007 } as const;

const CENTER_Z = (BOUNDS.minZ + BOUNDS.maxZ) / 2;

/** Vai de -1 a 1 sem repetir tão cedo. */
const wander = (time: number, slow: number, fast: number, phase: number): number =>
  0.65 * Math.sin((time * 2 * Math.PI) / slow + phase) + 0.35 * Math.sin((time * 2 * Math.PI) / fast + phase * 2.3);

/** Máximo sem quina: `a` cede a `b` aos poucos, numa faixa de `soft` unidades. */
const softMax = (a: number, b: number, soft: number): number => {
  const k = clamp(0.5 + (a - b) / (2 * soft), 0, 1);
  return lerp(b, a, k) + soft * k * (1 - k);
};

/** O ponto de vista. Yaw 0 é de frente para a palavra. */
interface View {
  yaw: number;
  pitch: number;
  /** Logaritmo da distância: cada passo de aproximação tem o mesmo efeito, de longe ou de perto. */
  reach: number;
  /** Para onde olha de longe, e quanto desliza de perto. */
  x: number;
  y: number;
  z: number;
  slideX: number;
  slideZ: number;
}

const copyView = (to: View, from: View): View => Object.assign(to, from);
const newView = (): View => ({ yaw: 0, pitch: 0, reach: 0, x: 0, y: 0, z: 0, slideX: 0, slideZ: 0 });
const VIEW_KEYS = ['yaw', 'pitch', 'reach', 'x', 'y', 'z', 'slideX', 'slideZ'] as const;

export const createSpace: CreateSpace = ({ scene, camera, renderer, rng: worldRng, world, reducedMotion }) => {
  const rng = worldRng.fork('infinite');
  const before = { fov: camera.fov, fog: scene.fog };

  const params = {
    orbitSpeed: 1,
    zoomSpeed: 1,
    /** Segundos que o giro leva para parar depois de solto. */
    inertia: 0.35,
    cameraDrift: 1,
    keyLight: 2.6,
    skyLight: 2.6,
    fogNear: 130,
    fogFar: 520,
  };

  const horizonColor = new Color(BACKGROUND);
  /** Atrás da palavra e a um lado dela, que muda com a semente. */
  const moonDirection = new Vector3(rng.range(0.15, 0.4) * (rng.chance(0.5) ? 1 : -1), rng.range(0.16, 0.24), -1).normalize();
  const layout = Array.from({ length: WORD.length }, () => ({ x: 0, z: 0, scale: 1 }));
  const framing: Framing = { fov: 50, base: new Vector3(), target: new Vector3(), distance: 1, step: 1 };
  const walk = [rng.range(0, 6), rng.range(0, 6), rng.range(0, 6)] as const;

  const root = new Group();
  const fog = new Fog(BACKGROUND, params.fogNear, params.fogFar);
  scene.fog = fog;
  const keyLight = new DirectionalLight(0xb5daff);
  const skyLight = new HemisphereLight(0xa9d2ff, 0x3f86d6);
  // Alta e à frente: a face que se lê fica clara, e a direção ainda vem do lado de `moonDirection`.
  keyLight.position.set(moonDirection.x * 100, 70, 60);
  root.add(keyLight, skyLight);
  scene.add(root);

  const home = newView();
  const view = newView();
  /** De onde saiu a volta ao enquadramento, e quanto dela já passou. 1 = parado. */
  const from = newView();
  let returning = 1;
  let reachGoal = 0;
  /** Falso enquanto ninguém navegou: aí o `resize` pode reenquadrar à vontade. */
  let navigated = false;
  let nearest = 1;
  let farthest = 1;
  let letterHeight = LETTER_HEIGHT;
  /** Meio das linhas da palavra em z. De perto, olha-se para a linha do lado em que a câmera está. */
  const row = { middle: 0, half: 0 };
  let now = 0;

  const size = renderer.getSize(new Vector2());
  const focus = new Vector3();
  const moved = { x: 0, y: 0 };
  const speed = { x: 0, y: 0 };
  const fingers = new Set<number>();

  /** 1 entre as letras, 0 da distância de leitura para trás. */
  const closeness = () => 1 - smoothstep(Math.exp(view.reach), nearest * 1.3, Math.max(nearest * 2.6, 60));

  const place = () => {
    const alive = reducedMotion ? 0 : clamp(params.cameraDrift, 0, 3);
    const near = closeness();
    const yaw = view.yaw + alive * DRIFT.yaw * wander(now, 47, 19, walk[0]);
    const pitch = Math.min(STEEPEST, view.pitch + alive * DRIFT.pitch * wander(now, 37, 23, walk[1]));
    const distance = Math.exp(view.reach) * (1 + alive * DRIFT.distance * wander(now, 61, 29, walk[2]));

    // De cima e de longe, olha para o meio do mundo; de perto, para a altura das letras e para onde a pessoa deslizou.
    const over = smoothstep(view.pitch, Math.max(home.pitch, 0.2), 1.3);
    const away = smoothstep(view.reach, home.reach, Math.log(farthest));
    const wide = Math.max(over, away) * (1 - near);
    focus.set(
      view.x + view.slideX * near,
      lerp(lerp(view.y, letterHeight * 0.75, near), 0, wide),
      lerp(lerp(view.z, row.middle + row.half * Math.cos(yaw), near), CENTER_Z, wide * 0.8) + view.slideZ * near,
    );

    const flat = Math.cos(pitch) * distance;
    const x = focus.x + Math.sin(yaw) * flat;
    const z = focus.z + Math.cos(yaw) * flat;
    let y = focus.y + Math.sin(pitch) * distance;
    // Por cima da palavra, nunca por dentro de uma letra.
    let roof = LOWEST;
    for (let i = 0; i < layout.length; i++) {
      const slot = layout[i]!;
      const gap = Math.hypot(x - slot.x, z - slot.z) / slot.scale;
      roof = Math.max(roof, slot.scale * 12 * (1 - smoothstep(gap, 4, 11)));
    }
    y = softMax(y, roof, 1);
    y = Math.max(y, (world.matter?.heightAt(x, z) ?? 0) + CLEARANCE);
    camera.position.set(x, y, z);
    camera.lookAt(focus);
    camera.updateMatrixWorld();

    // A neblina é da distância às coisas, não da câmera: ao afastar, o mundo não pode se apagar.
    const pulled = Math.max(0, distance - Math.exp(home.reach));
    fog.near = params.fogNear + pulled;
    fog.far = params.fogFar + pulled;
  };

  /** Mais baixo que isto, a câmera entraria no mar. */
  const shallowest = () => Math.asin(clamp((LOWEST - lerp(view.y, letterHeight * 0.75, closeness())) / Math.exp(view.reach), -1, 1));

  const turn = (dx: number, dy: number) => {
    const near = closeness();
    const gain = params.orbitSpeed * lerp(1, 0.55, near);
    view.yaw -= dx * TURN.x * gain;
    view.pitch = clamp(view.pitch + dy * TURN.y * gain, shallowest(), STEEPEST);
    // De perto, girar em volta de um ponto só esconderia o resto da palavra: ele corre junto com o dedo.
    const slide = dx * params.orbitSpeed * 1.6 * Math.exp(view.reach) * near;
    view.slideX = clamp(view.x + view.slideX - Math.cos(view.yaw) * slide, -SLIDE.x, SLIDE.x) - view.x;
    view.slideZ = clamp(view.z + view.slideZ + Math.sin(view.yaw) * slide, SLIDE.minZ, SLIDE.maxZ) - view.z;
  };

  const takeOver = () => {
    navigated = true;
    returning = 1;
  };

  const reframe = () => {
    frameWord(camera, size.x, size.y, 1, 1, layout, framing);
    const pitch = Math.atan2(framing.base.y - framing.target.y, framing.base.z - framing.target.z);
    copyView(home, newView());
    home.pitch = pitch;
    home.reach = Math.log(framing.base.distanceTo(framing.target));
    [home.x, home.y, home.z] = [framing.target.x, framing.target.y, framing.target.z];
    letterHeight = 0;
    let [back, front] = [Infinity, -Infinity];
    for (const slot of layout) {
      letterHeight += (LETTER_HEIGHT * slot.scale) / layout.length;
      back = Math.min(back, slot.z);
      front = Math.max(front, slot.z);
    }
    row.middle = (back + front) / 2;
    row.half = (front - back) / 2;

    const side = Math.tan((framing.fov / 2) * rad) * Math.min(1, size.x / size.y);
    nearest = clamp(5 / side, 8, 18);
    farthest = clamp((BOUNDS.maxX * 1.15) / side, Math.exp(home.reach) * 1.2, FARTHEST);
    if (navigated && returning === 1) {
      // O ponto de vista é da pessoa: girar o celular não a tira do lugar.
      view.reach = reachGoal = clamp(view.reach, Math.log(nearest), Math.log(farthest));
      view.pitch = Math.max(view.pitch, shallowest());
    } else {
      copyView(view, home);
      reachGoal = home.reach;
      navigated = false;
      returning = 1;
    }
  };

  // Só para saber se há dedo na tela: enquanto há, a câmera obedece a ele e não desliza sozinha.
  const onDown = (event: PointerEvent) => void fingers.add(event.pointerId);
  const onUp = (event: PointerEvent) => void fingers.delete(event.pointerId);
  const onBlur = () => fingers.clear();
  window.addEventListener('pointerdown', onDown, true);
  window.addEventListener('pointerup', onUp, true);
  window.addEventListener('pointercancel', onUp, true);
  window.addEventListener('blur', onBlur);

  const paint = () => {
    keyLight.intensity = params.keyLight;
    skyLight.intensity = params.skyLight;
  };

  reframe();
  place();
  paint();

  return {
    params,
    horizonColor,
    moonDirection,
    layout,
    orbit(dx, dy) {
      takeOver();
      reachGoal = clamp(reachGoal, Math.log(nearest), Math.log(farthest));
      turn(dx, dy);
      moved.x += dx;
      moved.y += dy;
      // Na hora, sem esperar o quadro: quem arrasta sente qualquer atraso.
      place();
    },
    zoom(amount) {
      takeOver();
      reachGoal = clamp(reachGoal - amount * ZOOM_STEP * params.zoomSpeed, Math.log(nearest), Math.log(farthest));
      if (!reducedMotion) return;
      view.reach = reachGoal;
      view.pitch = Math.max(view.pitch, shallowest());
      place();
    },
    recenter() {
      speed.x = speed.y = moved.x = moved.y = 0;
      if (!navigated) return;
      // Pelo lado mais curto, mesmo depois de várias voltas.
      view.yaw = Math.atan2(Math.sin(view.yaw), Math.cos(view.yaw));
      copyView(from, view);
      returning = 0;
      if (!reducedMotion) return;
      copyView(view, home);
      reachGoal = home.reach;
      returning = 1;
      navigated = false;
      place();
    },
    resize(w, h) {
      size.set(w, h);
      reframe();
      place();
    },
    update({ dt, time }) {
      now = time;
      if (returning < 1) {
        returning = Math.min(1, returning + dt / RECENTER_SECONDS);
        const k = MathUtils.smootherstep(returning, 0, 1);
        for (let i = 0; i < VIEW_KEYS.length; i++) {
          const key = VIEW_KEYS[i]!;
          view[key] = lerp(from[key], home[key], k);
        }
        reachGoal = view.reach;
        if (returning === 1) navigated = false;
      } else if (!reducedMotion && dt > 0) {
        if (moved.x !== 0 || moved.y !== 0) {
          const k = 1 - Math.exp(-dt / 0.04);
          speed.x += (clamp(moved.x / dt, -4, 4) - speed.x) * k;
          speed.y += (clamp(moved.y / dt, -4, 4) - speed.y) * k;
        } else {
          if (fingers.size === 0 && Math.hypot(speed.x, speed.y) > 1e-3) turn(speed.x * dt, speed.y * dt);
          // Dedo parado na tela: em um instante não sobra embalo para quando ele soltar.
          const calm = Math.exp(-dt / (fingers.size > 0 ? 0.05 : Math.max(0.01, params.inertia)));
          speed.x *= calm;
          speed.y *= calm;
        }
        if (reachGoal !== view.reach) {
          // Com teto de velocidade: um giro forte da roda não pode teletransportar.
          view.reach += clamp((reachGoal - view.reach) * (1 - Math.exp(-dt / 0.13)), -ZOOM_SPEED * dt, ZOOM_SPEED * dt);
          if (Math.abs(reachGoal - view.reach) < 1e-4) view.reach = reachGoal;
          view.pitch = Math.max(view.pitch, shallowest());
        }
      }
      moved.x = moved.y = 0;
      paint();
      place();
    },
    dispose() {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('blur', onBlur);
      if (scene.fog === fog) scene.fog = before.fog;
      disposeTree(root);
      keyLight.dispose();
      skyLight.dispose();
      camera.fov = before.fov;
      camera.updateProjectionMatrix();
    },
  };
};
