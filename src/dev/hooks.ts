import type { Audio, Gesture, World } from '../core/contract';
import type { Stage } from '../core/stage';
import { attachTuning } from './tuning';

export interface SiteHooks {
  stage: Stage;
  audio: Audio;
  enter(gesture: Gesture, seed?: number): Promise<void>;
  again(): void;
  world(): World | null;
}

declare global {
  interface Window {
    /** Só em desenvolvimento, para o console e os testes. */
    __site?: SiteHooks;
  }
}

/** `?tune` abre o painel de ajustes no site inteiro. */
export function exposeSite(hooks: SiteHooks): void {
  window.__site = hooks;
  if (!new URLSearchParams(location.search).has('tune')) return;
  let shown: World | null = null;
  let close = () => {};
  setInterval(() => {
    const world = hooks.world();
    if (world === shown) return;
    close();
    shown = world;
    close = world ? attachTuning(world) : () => {};
  }, 300);
}
