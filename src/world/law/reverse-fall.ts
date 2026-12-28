// A lei deste mundo (#555): o que deveria cair, sobe. Quem obedece são os objetos, que leem `gravity`.
// Ela não desenha nada e não responde ao toque: o mundo fica só com mar, letras, objetos e traço.
import type { CreateLaw } from '../../core/contract';

export const createLaw: CreateLaw = () => ({
  gravity: 1,
  burst() {},
  update() {},
  dispose() {},
});
