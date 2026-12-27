import type { Audio, Levels } from '../core/contract';

export const SIM_MODES = ['sim', 'silent', 'loud', 'bass', 'mid', 'high'] as const;
export type SimMode = (typeof SIM_MODES)[number];

/** Música de mentira, a 120 bpm e sem acaso, para ajustar uma peça sem depender do som. */
export function createSimAudio(mode: SimMode = 'sim', tracks: readonly string[] = ['simulated']): Audio {
  const levels: Levels = {
    playing: mode !== 'silent',
    bass: 0,
    mid: 0,
    high: 0,
    level: 0,
    beat: 0,
    bands: new Float32Array(16),
  };
  const listeners: (() => void)[] = [];
  const emit = () => listeners.forEach((fn) => fn());
  let time = 0;
  let index = 0;

  const update = (dt: number) => {
    time += dt;
    const beat = Math.exp(-((time * 2) % 1) * 7);
    const only = mode === 'bass' || mode === 'mid' || mode === 'high';
    const gain = !levels.playing ? 0 : 1;
    const full = mode === 'loud';
    levels.beat = gain * (mode === 'mid' || mode === 'high' ? 0 : beat);
    levels.bass = gain * (only && mode !== 'bass' ? 0 : full ? 1 : 0.2 + 0.75 * beat);
    levels.mid = gain * (only && mode !== 'mid' ? 0 : full ? 1 : 0.5 + 0.4 * Math.sin(time * 1.3));
    levels.high =
      gain * (only && mode !== 'high' ? 0 : full ? 1 : 0.4 + 0.35 * Math.sin(time * 7.1) * Math.sin(time * 2.3));
    levels.level = (levels.bass + levels.mid + levels.high) / 3;
    for (let i = 0; i < 16; i++) {
      const base = i < 5 ? levels.bass : i < 11 ? levels.mid : levels.high;
      levels.bands[i] = Math.min(1, Math.max(0, base * (0.65 + 0.35 * Math.sin(time * (1.1 + i * 0.37) + i))));
    }
  };

  return {
    levels,
    get current() {
      return tracks[index] ?? '';
    },
    get playing() {
      return levels.playing;
    },
    start: async () => {
      levels.playing = mode !== 'silent';
      emit();
    },
    toggle: () => {
      levels.playing = !levels.playing;
      emit();
    },
    step: (n) => {
      index = (index + n + tracks.length) % tracks.length;
      emit();
    },
    update,
    onChange: (fn) => void listeners.push(fn),
  };
}
