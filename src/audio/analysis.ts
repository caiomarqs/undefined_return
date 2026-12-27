// Transforma o espectro em números de 0 a 1. Não sabe de onde vem o som, para poder ser testado sozinho.
import type { Levels } from '../core/contract';

/** Janela de 85 ms a 48 kHz: menor que isso, o grave não se separa em faixas. */
export const FFT_SIZE = 4096;

const BANDS = 16;
const LOW = 40;
const HIGH = 12_000;
const SILENT = -120;
/** Leva a leitura do AnalyserNode (janela de Blackman) para dB do som original. */
const WINDOW_DB = 8.2;

/** Tudo em dB. `up` e `down` são segundos para subir e para descer. */
interface Channel {
  from: number;
  to: number;
  /** Distância mínima entre o máximo e o mínimo: impede que um som parado vire tremor. */
  minRange: number;
  maxRange: number;
  /** Abaixo do volume geral por mais que isto, a banda conta como vazia. */
  quiet: number;
  /** dB por segundo com que o máximo e o mínimo voltam a se aproximar do som. */
  forget: number;
  up: number;
  down: number;
  /** Acima de 1, abre espaço entre o meio e o pico. Sem isso, música cheia fica sempre perto de 1. */
  curve: number;
}

const bassChannel = { minRange: 8, maxRange: 24, quiet: 36, forget: 2.5, up: 0.02, down: 0.16, curve: 1.8 };
const midChannel = { minRange: 9, maxRange: 22, quiet: 38, forget: 2, up: 0.03, down: 0.18, curve: 1.4 };
const highChannel = { minRange: 10, maxRange: 28, quiet: 48, forget: 2, up: 0.015, down: 0.12, curve: 1.2 };

const channels: Channel[] = [
  { from: 40, to: 190, ...bassChannel },
  { from: 260, to: 2600, ...midChannel },
  { from: 4000, to: 12_000, ...highChannel },
  // O volume geral esquece devagar, para um trecho calmo da música parecer mais calmo.
  { from: 20, to: 16_000, minRange: 12, maxRange: 26, quiet: 99, forget: 0.8, up: 0.06, down: 0.35, curve: 1.8 },
];
for (let i = 0; i < BANDS; i++) {
  const from = LOW * (HIGH / LOW) ** (i / BANDS);
  const to = LOW * (HIGH / LOW) ** ((i + 1) / BANDS);
  const like = to < 230 ? bassChannel : to < 3500 ? midChannel : highChannel;
  channels.push({ from, to, ...like, quiet: like.quiet + 4 });
}
const LEVEL = 3;
const FIRST_BAND = 4;
export const CHANNELS = channels.length;

const clamp = (x: number) => Math.min(1, Math.max(0, x));
/** Quanto andar até o alvo neste quadro, igual a 30 ou a 120 quadros por segundo. */
const ease = (dt: number, seconds: number) => 1 - Math.exp(-dt / seconds);

export function createLevels(): Levels {
  return { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(BANDS) };
}

/** Soma a potência de cada faixa, em dB, a partir do `getFloatFrequencyData`. */
export function createMeter(sampleRate: number, fftSize = FFT_SIZE): (spectrum: Float32Array, out: Float32Array) => void {
  const bin = sampleRate / fftSize;
  return (spectrum, out) => {
    for (let c = 0; c < CHANNELS; c++) {
      const from = channels[c]!.from / bin;
      const to = channels[c]!.to / bin;
      const last = Math.min(spectrum.length - 1, Math.ceil(to));
      let power = 0;
      for (let k = Math.floor(from); k <= last; k++) {
        // As faixas graves são mais finas que um passo do espectro: cada passo entra só com a parte que cabe.
        const share = Math.min(to, k + 0.5) - Math.max(from, k - 0.5);
        if (share > 0) power += share * 10 ** (spectrum[k]! / 10);
      }
      out[c] = power > 0 ? Math.max(SILENT, 10 * Math.log10(power) + WINDOW_DB) : SILENT;
    }
  };
}

export interface Follower {
  /** Um quadro de som, em dB por faixa. */
  follow(power: Float32Array, dt: number): void;
  /** Um quadro sem som: desce até um movimento leve. */
  rest(dt: number): void;
  /** Faixa nova: esquece os máximos e mínimos da anterior. */
  reset(): void;
}

export function createFollower(levels: Levels): Follower {
  const top = new Float32Array(CHANNELS).fill(SILENT);
  const bottom = new Float32Array(CHANNELS).fill(SILENT);
  const value = new Float32Array(CHANNELS);
  const before = new Float32Array(CHANNELS);
  let time = 0;
  let strongest = 0;
  let sinceBeat = 1;

  const publish = () => {
    levels.bass = value[0]!;
    levels.mid = value[1]!;
    levels.high = value[2]!;
    levels.level = value[LEVEL]!;
    for (let i = 0; i < BANDS; i++) levels.bands[i] = value[FIRST_BAND + i]!;
  };

  return {
    follow(power, dt) {
      const loudest = Math.max(power[LEVEL]!, top[LEVEL]! - channels[LEVEL]!.forget * dt);
      const audible = clamp((loudest + 60) / 10);
      let rise = 0;

      for (let c = 0; c < CHANNELS; c++) {
        const { minRange, maxRange, quiet, forget, up, down, curve } = channels[c]!;
        const now = power[c]!;
        const max = Math.max(now, top[c]! - forget * dt);
        const min = Math.max(max - maxRange, Math.min(now, bottom[c]! + forget * dt));
        top[c] = max;
        bottom[c] = min;
        const present = audible * clamp((max - loudest + quiet) / 6);
        const height = clamp((now - Math.min(min, max - minRange)) / Math.max(minRange, max - min));
        const target = present * height ** curve;
        if (c >= FIRST_BAND) {
          // Batida é tudo subindo ao mesmo tempo, com peso maior no grave.
          const heard = present * height;
          const weight = c < FIRST_BAND + 5 ? 2 : 1;
          rise += weight * Math.max(0, heard - before[c]!);
          before[c] = before[c]! + (heard - before[c]!) * ease(dt, 0.05);
        }
        value[c] = value[c]! + (target - value[c]!) * ease(dt, target > value[c]! ? up : down);
      }

      sinceBeat += dt;
      strongest *= Math.exp(-dt / 4);
      levels.beat *= Math.exp(-dt / 0.11);
      if (rise > strongest) strongest = rise;
      if (rise > 2.5 && rise > strongest * 0.55 && sinceBeat > 0.28) {
        levels.beat = 1;
        sinceBeat = 0;
      }
      publish();
    },

    rest(dt) {
      time += dt;
      const k = ease(dt, 0.7);
      for (let c = 0; c < CHANNELS; c++) {
        const target = 0.08 + 0.05 * Math.sin(time * (0.5 + 0.06 * c) + c * 1.7);
        value[c] = value[c]! + (target - value[c]!) * k;
      }
      levels.beat *= Math.exp(-dt / 0.11);
      publish();
    },

    reset() {
      top.fill(SILENT);
      bottom.fill(SILENT);
      before.fill(0);
      strongest = 0;
    },
  };
}
