import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CHANNELS, createFollower, createLevels, createMeter, FFT_SIZE } from './analysis';

const RATE = 48_000;
const FPS = 60;
type Sound = (t: number) => number;

/** O mesmo que o AnalyserNode faz: janela de Blackman, FFT dividida pelo tamanho, e dB. */
function spectrumAt(sound: Sound, end: number, out: Float32Array): void {
  const n = FFT_SIZE;
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const w = 0.42 - 0.5 * Math.cos((2 * Math.PI * i) / n) + 0.08 * Math.cos((4 * Math.PI * i) / n);
    const t = end + (i - n) / RATE;
    re[i] = t < 0 ? 0 : sound(t) * w;
  }
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) [re[i], re[j]] = [re[j]!, re[i]!];
  }
  for (let size = 2; size <= n; size *= 2) {
    const half = size / 2;
    for (let k = 0; k < half; k++) {
      const c = Math.cos((-2 * Math.PI * k) / size);
      const s = Math.sin((-2 * Math.PI * k) / size);
      for (let a = k; a < n; a += size) {
        const b = a + half;
        const x = re[b]! * c - im[b]! * s;
        const y = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - x;
        im[b] = im[a]! - y;
        re[a]! += x;
        im[a]! += y;
      }
    }
  }
  for (let i = 0; i < out.length; i++) out[i] = 20 * Math.log10(Math.hypot(re[i]!, im[i]!) / n);
}

function listen(sound: Sound, seconds: number) {
  const levels = createLevels();
  const follower = createFollower(levels);
  const measure = createMeter(RATE);
  const spectrum = new Float32Array(FFT_SIZE / 2);
  const power = new Float32Array(CHANNELS);
  const seen: { bass: number; mid: number; high: number; level: number; beat: number }[] = [];
  for (let f = 1; f <= seconds * FPS; f++) {
    spectrumAt(sound, f / FPS, spectrum);
    measure(spectrum, power);
    follower.follow(power, 1 / FPS);
    const { bass, mid, high, level, beat } = levels;
    seen.push({ bass, mid, high, level, beat });
  }
  return { levels, follower, seen };
}

const tone = (hz: number, gain = 0.5): Sound => (t) => gain * Math.min(1, t * 10) * Math.sin(2 * Math.PI * hz * t);
const noise: Sound = (t) => {
  const x = Math.sin(Math.round(t * RATE) * 12.9898) * 43758.5453;
  return (x - Math.floor(x)) * 2 - 1;
};
/** Bumbo a 120 bpm, acorde que respira e chimbal no contratempo. */
const song: Sound = (t) => {
  const kick = Math.exp(-(t % 0.5) * 14) * Math.sin(2 * Math.PI * 70 * (t % 0.5));
  const chord = (0.06 + 0.05 * Math.sin(t * 2.1)) * (Math.sin(2 * Math.PI * 440 * t) + Math.sin(2 * Math.PI * 660 * t));
  const hat = 0.08 * Math.exp(-((t + 0.25) % 0.5) * 40) * noise(t);
  return 0.6 * kick + chord + hat;
};
const top = <K extends string>(list: Record<K, number>[], key: K) => Math.max(...list.map((v) => v[key]));
const mean = <K extends string>(list: Record<K, number>[], key: K) =>
  list.reduce((sum, v) => sum + v[key], 0) / list.length;

describe('análise', () => {
  it.each([
    [80, 'bass'],
    [1000, 'mid'],
    [8000, 'high'],
  ] as const)('%i Hz sobe só %s', (hz, own) => {
    const { seen } = listen(tone(hz), 3);
    expect(seen.at(-1)![own]).toBeGreaterThan(0.9);
    for (const key of ['bass', 'mid', 'high'] as const) if (key !== own) expect(top(seen, key)).toBeLessThan(0.05);
  });

  it('cada banda de `bands` responde mais ao tom do centro dela', () => {
    for (const i of [1, 5, 9, 13]) {
      const { levels } = listen(tone(40 * 300 ** ((i + 0.5) / 16)), 1.5);
      expect(levels.bands[i]).toBeGreaterThan(0.9);
      expect(levels.bands.filter((v) => v > 0.3).length).toBeLessThanOrEqual(3);
    }
  });

  it('não amplifica silêncio nem chiado', () => {
    for (const sound of [() => 0, (t: number) => 0.0002 * noise(t)]) {
      const { seen, levels } = listen(sound, 3);
      for (const key of ['bass', 'mid', 'high', 'level', 'beat'] as const) expect(top(seen, key)).toBeLessThan(0.01);
      expect(Math.max(...levels.bands)).toBeLessThan(0.01);
    }
  });

  it('música baixa e música cheia movem o mundo do mesmo jeito', () => {
    const loud = listen(song, 8).seen;
    const quiet = listen((t) => song(t) / 16, 8).seen;
    for (const key of ['bass', 'mid', 'high', 'level'] as const) {
      expect(Math.abs(mean(loud, key) - mean(quiet, key))).toBeLessThan(0.05);
      expect(top(quiet, key)).toBeGreaterThan(0.7);
    }
  });

  it('marca cada batida uma vez, com um pico curto', () => {
    const { seen } = listen(song, 8);
    const hits = seen.filter((v, i) => v.beat === 1 && (seen[i - 1]?.beat ?? 0) < 1).length;
    expect(hits).toBeGreaterThanOrEqual(15);
    expect(hits).toBeLessThanOrEqual(17);
    expect(seen.filter((v) => v.beat > 0.5).length / seen.length).toBeLessThan(0.25);
  });

  it('desce suavemente até um movimento leve, nos mesmos objetos', () => {
    const { levels, follower } = listen(song, 4);
    const { bands } = levels;
    const after: number[] = [levels.bass];
    for (let f = 0; f < 10 * FPS; f++) {
      follower.rest(1 / FPS);
      after.push(levels.bass);
      expect(Math.abs(after.at(-1)! - after.at(-2)!)).toBeLessThan(0.03);
    }
    const calm = after.slice(-6 * FPS);
    expect(Math.max(...calm)).toBeLessThan(0.15);
    expect(Math.max(...calm) - Math.min(...calm)).toBeGreaterThan(0.03);
    expect(levels.beat).toBeLessThan(0.001);
    expect(levels.bands).toBe(bands);
  });
});

it('os nomes em main.ts são os do disco, byte a byte', () => {
  // Um acento gravado em duas partes parece igual na tela, mas a Vercel responderia 404.
  const list = /TRACKS = \[(.*?)\]/s.exec(readFileSync('src/main.ts', 'utf8'))![1]!;
  const names = [...list.matchAll(/'(.*?)'/g)].map((m) => m[1]!);
  expect(names.sort()).toEqual(readdirSync('public/audios').sort());
  for (const name of names) expect(name).toBe(name.normalize('NFC'));
});
