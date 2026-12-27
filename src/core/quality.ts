export interface Quality {
  /** Recebe o tempo real do quadro, em segundos, e devolve o pixel ratio a usar. */
  sample(seconds: number): number;
  readonly ratio: number;
}

const WINDOW = 45;
const SLOW = 1 / 40;
const FAST = 1 / 57;

/** Reduz o pixel ratio quando os quadros caem e só volta a subir depois de folga longa. */
export function createQuality(max: number, min = 0.75): Quality {
  const top = Math.min(max, 2);
  const floor = Math.min(min, top);
  let ratio = top;
  let sum = 0;
  let count = 0;
  let calm = 0;

  return {
    get ratio() {
      return ratio;
    },
    sample(seconds) {
      if (seconds > 0.5) return ratio; // aba voltou do fundo
      sum += seconds;
      if (++count < WINDOW) return ratio;
      const mean = sum / count;
      sum = 0;
      count = 0;
      if (mean > SLOW) {
        calm = 0;
        ratio = Math.max(floor, ratio * 0.85);
      } else if (mean < FAST && ratio < top) {
        if (++calm >= 8) {
          calm = 0;
          ratio = Math.min(top, ratio * 1.1);
        }
      } else {
        calm = 0;
      }
      return ratio;
    },
  };
}
