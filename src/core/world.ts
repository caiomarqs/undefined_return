import type { Font } from 'three/addons/loaders/FontLoader.js';
import type { Ctx, Factories, Frame, Piece, World } from './contract';

export const PIECES = ['space', 'matter', 'letters', 'law', 'objects', 'drawing'] as const;

export function buildWorld(ctx: Ctx, font: Font, make: Factories): World {
  const world = ctx.world;
  try {
    const space = (world.space = make.createSpace(ctx));
    const matter = (world.matter = make.createMatter(ctx));
    const letters = (world.letters = make.createLetters(ctx, font));
    const law = (world.law = make.createLaw(ctx));
    const objects = (world.objects = make.createObjects(ctx));
    const drawing = (world.drawing = make.createDrawing(ctx));
    return Object.assign(world, { space, matter, letters, law, objects, drawing });
  } catch (error) {
    disposeWorld(world);
    throw error;
  }
}

export function updateWorld(world: World, frame: Frame): void {
  for (let i = 0; i < PIECES.length; i++) world[PIECES[i]!].update(frame);
}

/** Desmonta na ordem inversa, para nenhuma peça usar outra já destruída. */
export function disposeWorld(world: Partial<World>): void {
  for (let i = PIECES.length - 1; i >= 0; i--) {
    const key = PIECES[i]!;
    const piece: Piece | undefined = world[key];
    piece?.dispose();
    delete world[key];
  }
}
