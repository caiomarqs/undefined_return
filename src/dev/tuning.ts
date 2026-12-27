import { Pane } from 'tweakpane';
import type { Params, World } from '../core/contract';
import { PIECES } from '../core/world';

/** Painel com os `params` de cada peça. Devolve a função que o fecha. */
export function attachTuning(world: World): () => void {
  const pane = new Pane({ title: 'tuning' });
  pane.element.style.cssText = 'position:fixed;top:8px;right:48px;width:300px;max-height:90vh;overflow:auto;z-index:99';
  const all: Record<string, Params> = {};

  for (const key of PIECES) {
    const params = world[key].params;
    if (!params) continue;
    all[key] = params;
    const folder = pane.addFolder({ title: key });
    for (const [name, value] of Object.entries(params)) {
      const top = typeof value === 'number' && value !== 0 ? Math.abs(value) * 3 : 1;
      folder.addBinding(params, name, typeof value === 'number' ? { min: value < 0 ? -top : 0, max: top } : {});
    }
  }
  const button = pane.addButton({ title: 'copy values' });
  button.on('click', () => {
    void navigator.clipboard.writeText(JSON.stringify(all, null, 2));
    button.title = 'copied';
    setTimeout(() => (button.title = 'copy values'), 1200);
  });
  return () => pane.dispose();
}
