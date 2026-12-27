import { expect, test, type Page } from '@playwright/test';
import { drawGesture, watchErrors } from './helpers';

const TRACKS = ['céu..mp3', 'lights..mp3', 'miss_you.mp3', 'wind..mp3'];

declare global {
  interface Window {
    __element: HTMLAudioElement;
    __context: AudioContext;
    __changes: string[];
    __play: HTMLMediaElement['play'];
  }
}

test.describe('análise, com o AnalyserNode de verdade e mais rápido que o tempo real', () => {
  /** Toca num OfflineAudioContext e devolve os níveis a 60 quadros por segundo. */
  const listen = (page: Page, source: { track: string } | { hz: number }, sampleRate = 48_000) =>
    page.evaluate(
      async ([source, sampleRate]) => {
        const path = '/src/audio/analysis.ts';
        const { CHANNELS, createFollower, createLevels, createMeter, FFT_SIZE } = (await import(
          path
        )) as typeof import('../src/audio/analysis');
        let buffer: AudioBuffer | null = null;
        if ('track' in source) {
          const file = await (await fetch(`/audios/${encodeURIComponent(source.track)}`)).arrayBuffer();
          buffer = await new OfflineAudioContext(2, 1, sampleRate).decodeAudioData(file);
        }
        const seconds = buffer?.duration ?? 3;
        const context = new OfflineAudioContext(2, Math.floor(seconds * sampleRate), sampleRate);
        const analyser = context.createAnalyser();
        analyser.fftSize = FFT_SIZE;
        analyser.smoothingTimeConstant = 0;
        analyser.connect(context.destination);
        if (buffer) {
          const player = context.createBufferSource();
          player.buffer = buffer;
          player.connect(analyser);
          player.start();
        } else if ('hz' in source) {
          const tone = context.createOscillator();
          tone.frequency.value = source.hz;
          const gain = context.createGain();
          gain.gain.setValueAtTime(0, 0);
          gain.gain.linearRampToValueAtTime(0.5, 0.1);
          tone.connect(gain).connect(analyser);
          tone.start();
        }
        const levels = createLevels();
        const follower = createFollower(levels);
        const measure = createMeter(sampleRate);
        const spectrum = new Float32Array(FFT_SIZE / 2);
        const power = new Float32Array(CHANNELS);
        const seen = { bass: [] as number[], mid: [] as number[], high: [] as number[], level: [] as number[] };
        let beats = 0;
        for (let f = 1; f < seconds * 60 - 1; f++) {
          void context.suspend(f / 60).then(() => {
            analyser.getFloatFrequencyData(spectrum);
            measure(spectrum, power);
            follower.follow(power, 1 / 60);
            if (levels.beat === 1) beats++;
            for (const key of ['bass', 'mid', 'high', 'level'] as const) seen[key].push(levels[key]);
            return context.resume();
          });
        }
        await context.startRendering();
        return { seen, bpm: (beats / seconds) * 60 };
      },
      [source, sampleRate] as const,
    );

  test('80 Hz sobe só o grave, 1 kHz só o médio, 8 kHz só o agudo', async ({ page }) => {
    await page.goto('/favicon.ico');
    for (const rate of [44_100, 48_000]) {
      for (const [hz, own] of [[80, 'bass'], [1000, 'mid'], [8000, 'high']] as const) {
        const { seen } = await listen(page, { hz }, rate);
        expect(seen[own].at(-1)).toBeGreaterThan(0.9);
        for (const key of ['bass', 'mid', 'high'] as const) {
          if (key !== own) expect(Math.max(...seen[key]), `${key} com ${hz} Hz`).toBeLessThan(0.05);
        }
      }
    }
  });

  for (const track of TRACKS) {
    test(`${track} vai do calmo ao forte em 20 segundos`, async ({ page }) => {
      await page.goto('/favicon.ico');
      const { seen, bpm } = await listen(page, { track });
      const row = Object.entries(seen).map(([key, list]) => {
        const average = list.reduce((sum, v) => sum + v, 0) / list.length;
        return `${key} ${Math.min(...list).toFixed(2)}/${average.toFixed(2)}/${Math.max(...list).toFixed(2)}`;
      });
      console.log(`${track} mín/média/máx: ${row.join('  ')}  batidas/min ${bpm.toFixed(0)}`);

      const reach = (key: 'bass' | 'high') => {
        let good = 0;
        let all = 0;
        for (let start = 0; start + 1200 <= seen[key].length; start += 60) {
          const part = seen[key].slice(start, start + 1200);
          all++;
          if (Math.max(...part) > 0.7 && Math.min(...part) < 0.3) good++;
        }
        return good / all;
      };
      // Não é 100% porque cada música tem um trecho longo sem agudo ou sem grave.
      expect(reach('bass')).toBeGreaterThan(0.9);
      expect(reach('high')).toBeGreaterThan(0.9);
      expect(bpm).toBeGreaterThan(60);
      expect(bpm).toBeLessThan(150);
    });
  }
});

test.describe('player', () => {
  const requested: string[] = [];

  test.beforeEach(async ({ page }) => {
    requested.length = 0;
    page.on('request', (request) => {
      const { pathname } = new URL(request.url());
      if (pathname.startsWith('/audios/')) requested.push(decodeURIComponent(pathname.slice('/audios/'.length)));
    });
    await page.addInitScript(() => {
      window.__changes = [];
      const { Audio: NativeAudio, AudioContext: NativeContext } = window;
      window.Audio = class extends NativeAudio {
        constructor() {
          super();
          window.__element = this;
        }
      };
      window.AudioContext = class extends NativeContext {
        constructor() {
          super();
          window.__context = this;
        }
      };
    });
  });

  const open = async (page: Page) => {
    await page.goto('/');
    await page.waitForFunction(() => window.__site);
    await page.evaluate(() => {
      const { audio } = window.__site!;
      audio.onChange(() => window.__changes.push(`${audio.current} ${audio.playing}`));
    });
    // O navegador só libera o som depois de um clique, e a tela do gesto pode já chamar `start()` nele.
    await page.mouse.click(5, 300);
  };
  const start = (page: Page) => page.evaluate(() => window.__site!.audio.start());
  const sounding = (page: Page) =>
    page.waitForFunction(() => window.__site!.audio.playing && window.__element.currentTime > 0.2);
  const state = (page: Page) =>
    page.evaluate(() => {
      const { audio } = window.__site!;
      const { currentTime, paused } = window.__element;
      return { current: audio.current, playing: audio.playing, same: audio.levels.playing, currentTime, paused };
    });
  const after = (track: string, n: number) => TRACKS[(TRACKS.indexOf(track) + n + 4) % 4]!;

  test('nada carrega antes do gesto; depois, uma faixa só, e o som move os níveis', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await page.waitForFunction(() => window.__site);
    await page.waitForTimeout(300);
    expect(requested).toEqual([]);
    expect(await page.evaluate(() => '__context' in window)).toBe(false);

    await drawGesture(page);
    await sounding(page);
    expect(new Set(requested).size).toBe(1);
    expect(requested[0]).toBe(await page.evaluate(() => window.__site!.audio.current));
    // Por software, o mundo sai a um quadro por segundo. Sem ele, o áudio anda em tempo real.
    await page.evaluate(() => {
      const { stage, audio } = window.__site!;
      stage.stop();
      setInterval(() => audio.update(1 / 60), 1000 / 60);
      window.__element.currentTime = 40;
    });
    await page.waitForFunction(() => window.__site!.audio.levels.mid > 0.4 && window.__site!.audio.levels.level > 0.4);

    await page.evaluate(() => window.__site!.audio.toggle());
    await page.waitForFunction(() => {
      const { bass, mid, high, level } = window.__site!.audio.levels;
      return Math.max(bass, mid, high, level) < 0.16;
    });
    expect(errors).toEqual([]);
  });

  test('anterior e próxima seguem a ordem depois de uma troca automática', async ({ page }) => {
    await open(page);
    await start(page);
    await sounding(page);
    let track = (await state(page)).current;
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => (window.__element.currentTime = window.__element.duration - 0.2));
      await page.waitForFunction((old) => window.__site!.audio.current !== old, track);
      track = after(track, 1);
      expect((await state(page)).current).toBe(track);
      await sounding(page);
    }
    for (const n of [1, -1, -1, 1, 1] as const) {
      await page.evaluate((n) => window.__site!.audio.step(n), n);
      track = after(track, n);
      expect((await state(page)).current).toBe(track);
      await sounding(page);
      expect(decodeURIComponent(await page.evaluate(() => window.__element.currentSrc))).toContain(`/audios/${track}`);
    }
  });

  test('um mundo novo não reinicia a música nem desfaz a pausa', async ({ page }) => {
    await open(page);
    await start(page);
    await sounding(page);
    const before = await state(page);
    await start(page);
    const again = await state(page);
    expect(again).toMatchObject({ current: before.current, playing: true, same: true, paused: false });
    expect(again.currentTime).toBeGreaterThanOrEqual(before.currentTime);

    await page.evaluate(() => window.__site!.audio.toggle());
    await start(page);
    const paused = await state(page);
    expect(paused).toMatchObject({ playing: false, same: false, paused: true });

    // Tocar e pausar no mesmo instante: vale a última ordem.
    await page.evaluate(() => {
      window.__site!.audio.toggle();
      window.__site!.audio.toggle();
    });
    await page.waitForTimeout(300);
    expect(await state(page)).toMatchObject({ playing: false, paused: true });

    await page.evaluate(() => window.__site!.audio.toggle());
    await page.waitForFunction((t) => window.__element.currentTime > t, paused.currentTime);
    expect(await state(page)).toMatchObject({ current: before.current, playing: true });
    expect(await page.evaluate(() => window.__changes.map((c) => c.split(' ').at(-1)))).toEqual([
      'true', 'false', 'true', 'false', 'true',
    ]);
  });

  test('fone desconectado pausa; interrupção do sistema volta sozinha', async ({ page }) => {
    await open(page);
    await start(page);
    await sounding(page);
    // O navegador pausa o elemento por conta própria.
    await page.evaluate(() => window.__element.pause());
    await page.waitForFunction(() => !window.__site!.audio.playing);
    await start(page);
    expect(await state(page)).toMatchObject({ playing: false, paused: true });
    // Tecla de mídia.
    await page.evaluate(() => window.__element.play());
    await page.waitForFunction(() => window.__site!.audio.playing);

    // O iPhone põe o contexto em `interrupted` e pausa o elemento, nas duas ordens possíveis.
    for (const pauseFirst of [true, false]) {
      await page.evaluate(async (pauseFirst) => {
        const context = window.__context;
        const wait = () => new Promise((done) => setTimeout(done, 100));
        if (pauseFirst) window.__element.pause();
        await wait();
        Object.defineProperty(context, 'state', { value: 'interrupted', configurable: true });
        context.dispatchEvent(new Event('statechange'));
        if (!pauseFirst) window.__element.pause();
        await wait();
      }, pauseFirst);
      expect(await state(page)).toMatchObject({ playing: false, paused: true });
      await page.evaluate(() => {
        delete (window.__context as { state?: string }).state;
        window.__context.dispatchEvent(new Event('statechange'));
      });
      await page.waitForFunction(() => window.__site!.audio.playing && !window.__element.paused);
    }
  });

  test('arquivo com erro é pulado, e com todos em erro o player para', async ({ page }) => {
    const thrown: string[] = [];
    page.on('pageerror', (error) => thrown.push(error.message));
    await page.goto('/');
    await page.waitForFunction(() => window.__site);
    const first = await page.evaluate(() => window.__site!.audio.current);
    let broken = [first];
    await page.route('**/audios/*', (route) => {
      const name = decodeURIComponent(new URL(route.request().url()).pathname.split('/').at(-1)!);
      return broken.includes(name) ? route.fulfill({ status: 404, body: '' }) : route.continue();
    });
    await page.mouse.click(5, 300);
    await start(page);
    await sounding(page);
    expect((await state(page)).current).toBe(after(first, 1));

    broken = TRACKS;
    requested.length = 0;
    await page.evaluate(() => window.__site!.audio.step(-1));
    await page.waitForFunction(() => !window.__site!.audio.playing);
    await page.waitForTimeout(500);
    expect(requested.length).toBeLessThanOrEqual(4);
    expect((await state(page)).playing).toBe(false);

    broken = [];
    await start(page);
    await sounding(page);
    expect(thrown).toEqual([]);
  });

  test('play() recusado não solta exceção, e o próximo gesto tenta de novo', async ({ page }) => {
    const errors = watchErrors(page);
    await page.addInitScript(() => {
      window.__play = HTMLMediaElement.prototype.play;
      HTMLMediaElement.prototype.play = () => Promise.reject(new DOMException('sem gesto', 'NotAllowedError'));
    });
    await open(page);
    await start(page);
    expect(await state(page)).toMatchObject({ playing: false, paused: true });
    await page.evaluate(() => (HTMLMediaElement.prototype.play = window.__play));
    await start(page);
    await sounding(page);
    expect(errors).toEqual([]);
  });
});
