// Versão vazia. A peça de verdade é a tarefa #513.
import type { CreateGestureScreen, GesturePoint, ReadGesture } from '../core/contract';
import { copy } from '../copy/en';

export const readGesture: ReadGesture = (points) => {
  const first = points[0] ?? { x: 0.5, y: 0.5, t: 0 };
  const last = points[points.length - 1] ?? first;
  return {
    points: [...points],
    length: Math.min(1, Math.hypot(last.x - first.x, last.y - first.y)),
    energy: 0.4,
    spots: Array.from({ length: 16 }, (_, i) => ({
      x: first.x + ((last.x - first.x) * i) / 15,
      y: first.y + ((last.y - first.y) * i) / 15,
    })),
  };
};

export const createGestureScreen: CreateGestureScreen = ({ element, onComplete }) => {
  element.style.cssText =
    'position:fixed;inset:0;display:grid;place-content:center;text-align:center;background:#023E7D;color:#61a8fb;touch-action:none';
  element.textContent = `${copy.gesture.title} — ${copy.gesture.hint}`;
  let points: GesturePoint[] = [];
  let from = 0;

  const add = (event: PointerEvent) => {
    points.push({
      x: event.clientX / window.innerWidth,
      y: event.clientY / window.innerHeight,
      t: (event.timeStamp - from) / 1000,
    });
  };
  const down = (event: PointerEvent) => {
    points = [];
    from = event.timeStamp;
    add(event);
  };
  const move = (event: PointerEvent) => {
    if (points.length) add(event);
  };
  const up = () => {
    if (!points.length) return;
    const gesture = readGesture(points, { width: window.innerWidth, height: window.innerHeight });
    points = [];
    element.hidden = true;
    element.style.display = 'none';
    onComplete(gesture);
  };
  element.addEventListener('pointerdown', down);
  element.addEventListener('pointermove', move);
  element.addEventListener('pointerup', up);

  return {
    reset() {
      element.hidden = false;
      element.style.display = 'grid';
    },
    dispose() {
      element.removeEventListener('pointerdown', down);
      element.removeEventListener('pointermove', move);
      element.removeEventListener('pointerup', up);
    },
  };
};
