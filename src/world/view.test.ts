import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { BOUNDS, type Space } from '../core/contract';
import { dragPoint, isFramed } from './view';

const layout: Space['layout'] = Array.from({ length: 16 }, (_, i) => ({ x: (i - 7.5) * 4, z: -10, scale: 0.6 }));
const camera = (eye: readonly [number, number, number], to: readonly [number, number, number]) => {
  const made = new PerspectiveCamera(50, 1.6, 0.1, 1200);
  made.position.set(...eye);
  made.lookAt(...to);
  made.updateMatrixWorld();
  return made;
};
const front = () => camera([0, 14, 40], [0, 4, -10]);

describe('isFramed', () => {
  it('vale para a tela em que o mundo nasce e para mais nenhuma', () => {
    expect(isFramed(front(), layout)).toBe(true);
    for (const eye of [[60, 14, -10], [0, 14, -60], [0, 80, -9], [0, 5, 8], [0, 60, 200]] as const) {
      expect(isFramed(camera(eye, [0, 0, -10]), layout), eye.join()).toBe(false);
    }
  });
});

describe('dragPoint', () => {
  const out = new Vector3();
  it('de qualquer lado, a coisa fica sob o dedo e dentro do mundo', () => {
    for (const eye of [[0, 14, 40], [60, 20, -10], [-10, 20, -70], [0, 80, -9], [12, 6, 10]] as const) {
      const from = camera(eye, [0, 0, -10]);
      const grab = from.position.distanceTo(new Vector3(0, 0, -10));
      for (const [x, y] of [[0, 0], [0.2, -0.2], [-0.25, 0.1]] as const) {
        dragPoint(from, x, y, grab, 4, out);
        expect(out.y).toBeGreaterThanOrEqual(0);
        expect(Math.abs(out.x)).toBeLessThanOrEqual(BOUNDS.maxX - 4);
        expect(out.z).toBeGreaterThanOrEqual(BOUNDS.minZ + 4);
        expect(out.z).toBeLessThanOrEqual(BOUNDS.maxZ - 4);
        out.project(from);
        expect(Math.hypot(out.x - x, out.y - y), `${eye.join()} em ${x}, ${y}`).toBeLessThan(0.02);
      }
    }
  });

  it('subir o dedo sem parar leva do mar ao céu, sem salto', () => {
    const from = front();
    let before: Vector3 | null = null;
    for (let y = -0.6; y <= 0.9; y += 0.01) {
      dragPoint(from, 0, y, 50, 4, out);
      if (before) expect(out.distanceTo(before)).toBeLessThan(6);
      before = out.clone();
    }
    expect(out.y).toBeGreaterThan(15);
  });
});
