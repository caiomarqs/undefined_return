import { type Font, FontLoader } from 'three/addons/loaders/FontLoader.js';

export const loadFont = (): Promise<Font> =>
  new FontLoader().loadAsync(`${import.meta.env.BASE_URL}fonts/InterExtraBold.json`);
