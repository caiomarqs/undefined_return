import { PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import { MAX_DT } from './contract';
import { createQuality } from './quality';

export interface Stage {
  readonly scene: Scene;
  readonly camera: PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  render(): void;
  /** Laço com o tempo do mundo, já limitado a MAX_DT. */
  start(tick: (dt: number) => void): void;
  stop(): void;
  onResize(fn: (w: number, h: number) => void): void;
}

export const BACKGROUND = 0x023e7d;

/** Renderer, cena e câmera vivem o tempo todo. Só o mundo dentro deles é trocado. */
export function createStage(canvas: HTMLCanvasElement, options: { adaptive: boolean }): Stage {
  const renderer = new WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
  renderer.setClearColor(BACKGROUND, 1);
  const scene = new Scene();
  const camera = new PerspectiveCamera(50, 1, 0.1, 1200);
  const quality = createQuality(window.devicePixelRatio || 1);
  const listeners: ((w: number, h: number) => void)[] = [];

  const resize = () => {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setPixelRatio(quality.ratio);
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    for (const fn of listeners) fn(w, h);
  };
  window.addEventListener('resize', resize);
  resize();

  return {
    scene,
    camera,
    renderer,
    render: () => renderer.render(scene, camera),
    start(tick) {
      let last = 0;
      renderer.setAnimationLoop((now: number) => {
        const elapsed = last === 0 ? 1 / 60 : (now - last) / 1000;
        last = now;
        // Mudar o pixel ratio apaga a tela. Só pode ser antes de desenhar, senão o quadro sai vazio e pisca.
        if (options.adaptive) {
          const ratio = quality.sample(elapsed);
          if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
        }
        tick(Math.min(elapsed, MAX_DT));
        renderer.render(scene, camera);
      });
    },
    stop: () => renderer.setAnimationLoop(null),
    onResize: (fn) => void listeners.push(fn),
  };
}
