import { createAudio } from './audio/audio';
import { copy } from './copy/en';
import type { Actions, Factories, Frame, Gesture, World } from './core/contract';
import { loadFont } from './core/font';
import { createRandom } from './core/random';
import { createStage } from './core/stage';
import { buildWorld, disposeWorld, updateWorld } from './core/world';
import { createActions } from './input/actions';
import { createGestureScreen } from './input/gesture';
import { createShell } from './shell/shell';
import { createDrawing } from './world/drawing/current';
import { createLaw } from './world/law/reverse-fall';
import { createLetters } from './world/letters/ruin';
import { createMatter } from './world/matter/water';
import { createObjects } from './world/objects/drift';
import { createSpace } from './world/space/infinite';

const TRACKS = ['céu..mp3', 'lights..mp3', 'miss_you.mp3', 'wind..mp3'];
const seaInRuins: Factories = { createSpace, createMatter, createLetters, createLaw, createObjects, createDrawing };

const canvas = document.querySelector<HTMLCanvasElement>('#world')!;
const screen = document.querySelector<HTMLElement>('#gesture')!;
const stage = createStage(canvas, { adaptive: true });
const font = loadFont();
const audio = createAudio({ tracks: TRACKS });
const shell = createShell({ audio, onAgain: again });

let world: World | null = null;
let actions: Actions | null = null;
let turn = 0;
const frame: Frame = { dt: 0, time: 0, audio: audio.levels };

const newSeed = (): number => crypto.getRandomValues(new Uint32Array(1))[0]!;

const hourNow = (): number => {
  const now = new Date();
  return now.getHours() + now.getMinutes() / 60;
};

function leave(): void {
  turn++;
  actions?.dispose();
  actions = null;
  if (world) disposeWorld(world);
  world = null;
}

async function enter(gesture: Gesture, seed = newSeed()): Promise<void> {
  leave();
  const mine = turn;
  const loaded = await font;
  if (mine !== turn) return; // outro mundo foi chamado enquanto a fonte chegava
  frame.time = 0;
  world = buildWorld(
    {
      scene: stage.scene,
      camera: stage.camera,
      renderer: stage.renderer,
      rng: createRandom(seed),
      gesture,
      world: {},
      hour: hourNow(),
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    },
    loaded,
    seaInRuins,
  );
  // Temporário: compara os três desenhos do mar no preview (?sea=0, 1 ou 2). Sai quando um for escolhido.
  const sea = new URLSearchParams(location.search).get('sea');
  if (sea && /^[0-2]$/.test(sea) && world.matter.params) world.matter.params.pattern = Number(sea);
  actions = createActions({ element: canvas, world, onAction: () => {} });
  shell.setPhrase(copy.shell.phrase);
  shell.setHint(copy.world.hintTap);
  shell.setLive(true);
}

const gestureScreen = createGestureScreen({
  element: screen,
  onComplete(gesture) {
    // Precisa sair direto do evento da pessoa, senão o navegador bloqueia o som.
    audio.start().catch((error: unknown) => console.warn('audio', error));
    void enter(gesture);
  },
});

function again(): void {
  leave();
  shell.setLive(false);
  shell.setHint('');
  gestureScreen.reset();
}

stage.onResize((w, h) => world?.space.resize(w, h));
stage.start((dt) => {
  frame.dt = dt;
  frame.time += dt;
  audio.update(dt);
  if (world) updateWorld(world, frame);
});

if (import.meta.env.DEV) {
  void import('./dev/hooks').then(({ exposeSite }) =>
    exposeSite({ stage, audio, enter, again, world: () => world }),
  );
}
