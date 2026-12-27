// Fonte da verdade do encaixe entre as peças. O porquê está em docs/contrato.md.
// Precisa mudar algo aqui? Comentar na #551 e parar.
import type { Scene, PerspectiveCamera, WebGLRenderer, Color, Vector2, Vector3 } from 'three';
import type { Font } from 'three/addons/loaders/FontLoader.js';

/** Tudo de 0 a 1. */
export interface Levels {
  playing: boolean;
  bass: number;
  mid: number;
  high: number;
  level: number;
  beat: number;
  /** 16 bandas em escala logarítmica, uma por letra. */
  bands: Float32Array;
}

/** `dt` em segundos, no máximo 0.05. */
export interface Frame {
  dt: number;
  time: number;
  audio: Levels;
}

export interface Rng {
  next(): number;
  range(a: number, b: number): number;
  pick<T>(list: readonly T[]): T;
  chance(p: number): boolean;
  /** Sequência própria, que não depende de quantos números já saíram daqui. */
  fork(name: string): Rng;
}

export interface GesturePoint {
  x: number;
  y: number;
  /** Segundos desde o início do traço. */
  t: number;
}

export interface Gesture {
  /** 0 a 1 em relação à tela, com y para baixo. */
  points: GesturePoint[];
  length: number;
  energy: number;
  /** 16, um por letra. */
  spots: { x: number; y: number }[];
}

/** Preenchido nesta ordem. Na criação, uma peça só usa as anteriores. */
export interface World {
  space: Space;
  matter: Matter;
  letters: Letters;
  law: Law;
  objects: Objects;
  drawing: Drawing;
}

export interface Ctx {
  scene: Scene;
  camera: PerspectiveCamera;
  renderer: WebGLRenderer;
  rng: Rng;
  gesture: Gesture;
  world: Partial<World>;
  /** Hora de quem visita, 0 a 24, com fração. */
  hour: number;
  reducedMotion: boolean;
}

export type Params = Record<string, number | string | boolean>;

export interface Piece {
  update(frame: Frame): void;
  dispose(): void;
  /** Aparecem no painel de ajustes, que altera o próprio objeto. Ler no `update`. */
  params?: Params;
}

export interface Draggable {
  /** Índice, ou -1. */
  pick(clientX: number, clientY: number): number;
  dragStart(i: number): void;
  dragTo(i: number, point: Vector3): void;
  dragEnd(i: number): void;
}

export interface Space extends Piece {
  horizonColor: Color;
  moonDirection: Vector3;
  /** 16 posições. O `resize` altera os itens no lugar, sem trocar o array. */
  layout: { x: number; z: number; scale: number }[];
  resize(w: number, h: number): void;
  /** Gira em volta do mundo. Frações da altura da tela que o dedo andou; a peça cuida da inércia. */
  orbit(dx: number, dy: number): void;
  /** Aproxima (positivo) ou afasta (negativo). 1 é um passo confortável da roda do mouse. */
  zoom(amount: number): void;
  /** Volta devagar ao enquadramento em que a palavra se lê de frente. */
  recenter(): void;
}

export interface Matter extends Piece {
  heightAt(x: number, z: number): number;
  /** Sempre devolve um ponto: no mar, ou no céu a no máximo 110 unidades da câmera. */
  raycast(clientX: number, clientY: number, out: Vector3): Vector3;
  tap(point: Vector3, strength: number): void;
  setGlow(i: number, x: number, y: number, z: number, intensity: number): void;
}

export interface Letters extends Piece, Draggable {
  readonly count: number;
  readonly assembledCount: number;
  tap(point: Vector3): void;
  onComplete(fn: () => void): void;
}

export interface Law extends Piece {
  /** 1 = sobe. */
  gravity: 1 | -1;
  burst(point: Vector3, strength: number): void;
}

export interface Objects extends Piece, Draggable {
  tap(i: number): void;
}

export interface Drawing extends Piece {
  begin(point: Vector3): void;
  extend(point: Vector3): void;
  end(): void;
  flowAt(x: number, z: number, out: Vector2): Vector2;
}

/** Some sozinha depois do `onComplete`. O `reset` traz a tela de volta. */
export interface GestureScreen {
  reset(): void;
  dispose(): void;
}

export type ActionKind = 'tap' | 'drag' | 'draw' | 'move';

export interface Actions {
  dispose(): void;
}

export interface Audio {
  /** Chamado dentro de um evento da pessoa, por regra dos navegadores. */
  start(): Promise<void>;
  toggle(): void;
  step(n: 1 | -1): void;
  update(dt: number): void;
  readonly levels: Levels;
  readonly current: string;
  readonly playing: boolean;
  onChange(fn: () => void): void;
}

export interface Shell {
  /** `true` quando há um mundo por trás dos textos. */
  setLive(on: boolean): void;
  setHint(text: string): void;
  setPhrase(text: string): void;
}

// Criadores

export type CreateSpace = (ctx: Ctx) => Space;
export type CreateMatter = (ctx: Ctx) => Matter;
export type CreateLetters = (ctx: Ctx, font: Font) => Letters;
export type CreateLaw = (ctx: Ctx) => Law;
export type CreateObjects = (ctx: Ctx) => Objects;
export type CreateDrawing = (ctx: Ctx) => Drawing;

export interface Factories {
  createSpace: CreateSpace;
  createMatter: CreateMatter;
  createLetters: CreateLetters;
  createLaw: CreateLaw;
  createObjects: CreateObjects;
  createDrawing: CreateDrawing;
}

export type CreateRandom = (seed: number) => Rng;
export type ReadGesture = (
  points: readonly GesturePoint[],
  viewport: { width: number; height: number },
) => Gesture;
export type CreateGestureScreen = (options: {
  element: HTMLElement;
  onComplete: (gesture: Gesture) => void;
}) => GestureScreen;
export type CreateActions = (options: {
  element: HTMLElement;
  world: World;
  onAction: (kind: ActionKind) => void;
}) => Actions;
export type CreateAudio = (options: { tracks: readonly string[] }) => Audio;
export type CreateShell = (options: { audio: Audio; onAgain: () => void }) => Shell;

// Medidas do mundo: Y para cima, mar em y = 0, câmera em z positivo.

export const WORD = 'UNDEFINED_RETURN';
export const BOUNDS = { minX: -82, maxX: 82, minZ: -90, maxZ: 30 } as const;
export const SKY_REACH = 110;
export const MAX_DT = 0.05;
