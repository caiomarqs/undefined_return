// Uma peça sozinha, cercada pelas vazias. Opções na URL em docs/contrato.md.
import type { Factories, Frame, GesturePoint, World } from '../core/contract';
import { loadFont } from '../core/font';
import { createRandom } from '../core/random';
import { createStage, type Stage } from '../core/stage';
import { buildWorld, disposeWorld, updateWorld } from '../core/world';
import { createActions } from '../input/actions';
import { readGesture } from '../input/gesture';
import { createSimAudio, SIM_MODES } from './sim-audio';
import { stubs } from './stubs';
import { attachTuning } from './tuning';

const pieces: Record<string, () => Promise<Partial<Factories>>> = {
  infinite: () => import('../world/space/infinite'),
  water: () => import('../world/matter/water'),
  ruin: () => import('../world/letters/ruin'),
  'reverse-fall': () => import('../world/law/reverse-fall'),
  drift: () => import('../world/objects/drift'),
  current: () => import('../world/drawing/current'),
};

export interface PieceHooks {
  stage: Stage;
  world: World;
  /** Avança o mundo sem desenhar, em passos de 1/60, e desenha uma vez no fim. */
  advance(seconds: number): void;
  /** Destrói e cria de novo, para conferir o `dispose`. */
  rebuild(seed?: number): World;
}

declare global {
  interface Window {
    __piece?: PieceHooks;
  }
}

const query = new URLSearchParams(location.search);
const number = (name: string, fallback: number) => Number(query.get(name) ?? fallback);

const names = (query.get('piece') ?? '').split(',').filter(Boolean);
const chosen = names.includes('all') ? Object.keys(pieces) : names;
const factories: Factories = { ...stubs };
for (const name of chosen) {
  const load = pieces[name];
  if (!load) throw new Error(`Peça desconhecida: ${name}. Use ${Object.keys(pieces).join(', ')} ou all`);
  Object.assign(factories, await load());
}

const freeze = query.has('t');
const mode = SIM_MODES.find((m) => m === query.get('audio')) ?? 'sim';
const audio = createSimAudio(mode);
const stage = createStage(document.querySelector<HTMLCanvasElement>('#world')!, { adaptive: false });
const font = await loadFont();
const frame: Frame = { dt: 1 / 60, time: 0, audio: audio.levels };

/** Um S deitado na tela, com a energia pedida na URL. */
const stroke: GesturePoint[] = Array.from({ length: 40 }, (_, i) => {
  const k = i / 39;
  return { x: 0.15 + 0.7 * k, y: 0.55 + 0.18 * Math.sin(k * Math.PI * 2), t: k * 1.2 };
});

const create = (seed: number): World => {
  const gesture = readGesture(stroke, { width: innerWidth, height: innerHeight });
  if (query.has('energy')) gesture.energy = number('energy', 0.4);
  return buildWorld(
    {
      scene: stage.scene,
      camera: stage.camera,
      renderer: stage.renderer,
      rng: createRandom(seed),
      gesture,
      world: {},
      hour: number('hour', 21),
      reducedMotion: query.has('still') || matchMedia('(prefers-reduced-motion: reduce)').matches,
    },
    font,
    factories,
  );
};

const step = (dt: number) => {
  frame.dt = dt;
  frame.time += dt;
  audio.update(dt);
  updateWorld(hooks.world, frame);
};

const hooks: PieceHooks = {
  stage,
  world: create(number('seed', 1)),
  advance(seconds) {
    for (let i = Math.round(seconds * 60); i > 0; i--) step(1 / 60);
    stage.render();
  },
  rebuild(seed = 1) {
    actions.dispose();
    disposeWorld(hooks.world);
    frame.time = 0;
    hooks.world = create(seed);
    actions = act();
    return hooks.world;
  },
};
const act = () => createActions({ element: stage.renderer.domElement, world: hooks.world, onAction: () => {} });
let actions = act();
stage.onResize((w, h) => hooks.world.space.resize(w, h));
window.__piece = hooks;

if (freeze) hooks.advance(number('t', 0));
else stage.start(step);
if (query.has('tune')) attachTuning(hooks.world);
document.documentElement.dataset.ready = 'true';
