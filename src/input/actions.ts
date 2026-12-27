// Versão vazia: distingue as três ações sem nenhum cuidado. A peça de verdade é a tarefa #515.
import { Vector3 } from 'three';
import type { CreateActions, Draggable } from '../core/contract';

export const createActions: CreateActions = ({ element, world, onAction }) => {
  const point = new Vector3();
  let start: { x: number; y: number; held: Draggable | null; index: number } | null = null;
  let moving = false;

  const down = (event: PointerEvent) => {
    const letter = world.letters.pick(event.clientX, event.clientY);
    const object = letter < 0 ? world.objects.pick(event.clientX, event.clientY) : -1;
    start = {
      x: event.clientX,
      y: event.clientY,
      held: letter >= 0 ? world.letters : object >= 0 ? world.objects : null,
      index: Math.max(letter, object),
    };
    moving = false;
  };
  const move = (event: PointerEvent) => {
    if (!start) return;
    world.matter.raycast(event.clientX, event.clientY, point);
    if (!moving && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 8) {
      moving = true;
      if (start.held) start.held.dragStart(start.index);
      else world.drawing.begin(point);
    }
    if (!moving) return;
    if (start.held) start.held.dragTo(start.index, point);
    else world.drawing.extend(point);
  };
  const up = (event: PointerEvent) => {
    if (!start) return;
    const { held, index } = start;
    start = null;
    if (moving) {
      if (held) held.dragEnd(index);
      else world.drawing.end();
      onAction(held ? 'drag' : 'draw');
      return;
    }
    world.matter.raycast(event.clientX, event.clientY, point);
    world.matter.tap(point, 1);
    world.letters.tap(point);
    world.law.burst(point, 1);
    if (held === world.objects) world.objects.tap(index);
    onAction('tap');
  };
  element.addEventListener('pointerdown', down);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);

  return {
    dispose() {
      element.removeEventListener('pointerdown', down);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    },
  };
};
