// O que as peças perguntam à câmera, que gira livre em volta do mundo. Ninguém guarda a resposta.
import { type PerspectiveCamera, Vector3 } from 'three';
import { BOUNDS, type Space } from '../core/contract';

const look = new Vector3();
const up = new Vector3();
const ray = new Vector3();
const at = new Vector3();

const clamp = (n: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, n));

/**
 * A câmera está no enquadramento em que o mundo nasce? As contas que espalham coisas pela tela só valem ali.
 * De qualquer outro ponto de vista, o que já está no mundo fica onde está.
 */
export function isFramed(camera: PerspectiveCamera, layout: Space['layout']): boolean {
  camera.updateMatrixWorld();
  camera.getWorldDirection(look);
  if (look.z > -0.2 || Math.abs(look.x) > 0.03 || Math.abs(camera.position.x) > 0.05 * camera.position.z) return false;
  // O horizonte fora da tela é a vista de cima.
  if (-look.y / -look.z > Math.tan((camera.fov * Math.PI) / 360)) return false;
  let widest = 0;
  for (const slot of layout) widest = Math.max(widest, Math.abs(at.set(slot.x, 0, slot.z).project(camera).x));
  return widest > 0.55 && widest < 1;
}

/** Meio da palavra e até onde, para lá dele, uma coisa arrastada vai antes de começar a subir. */
const MIDDLE_Z = -8;
const BEYOND = 42;

/**
 * Onde a coisa na mão deve ficar, para um ponto da tela (-1 a 1): sobre o mar e, perto do horizonte, para cima,
 * num plano de frente para quem olha. `grab` é a distância dela até a câmera quando foi pega. `out.y` é a altura.
 */
export function dragPoint(camera: PerspectiveCamera, x: number, y: number, grab: number, margin: number, out: Vector3): Vector3 {
  const eye = camera.position;
  camera.getWorldDirection(look);
  // Olhando para baixo, "para longe" é para o alto da tela.
  up.setFromMatrixColumn(camera.matrixWorld, 1).multiplyScalar(-look.y);
  look.add(up).setY(0).normalize();
  ray.set(x, y, 0.5).unproject(camera).sub(eye).normalize();
  const ahead = ray.dot(look);
  const toSea = ray.y < -1e-5 ? -eye.y / ray.y : Infinity;
  // De perto, um dedo de arrasto não pode lançar a coisa para o outro lado do mundo.
  const wall = Math.max(grab, Math.min(BEYOND - eye.x * look.x + (MIDDLE_Z - eye.z) * look.z, grab * 2 + 12));
  let reach = ahead * toSea > wall || toSea === Infinity ? wall / Math.max(ahead, 0.05) : toSea;
  reach = Math.max(reach, Math.min(18, grab));
  out.copy(eye).addScaledVector(ray, reach);
  out.x = clamp(out.x, BOUNDS.minX + margin, BOUNDS.maxX - margin);
  out.y = Math.max(0, out.y);
  out.z = clamp(out.z, BOUNDS.minZ + margin, BOUNDS.maxZ - margin);
  return out;
}
