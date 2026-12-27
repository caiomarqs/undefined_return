import { expect, test, type Page } from '@playwright/test';
import type { Shell } from '../src/core/contract';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { launchOptions } from '../scripts/browser.mjs';
import { drawGesture, watchErrors } from './helpers';

/** Em máquinas sem fontes instaladas o texto sai com tamanho zero, e medir a moldura não provaria nada. */
function withFonts() {
  const options = launchOptions();
  const fonts = join(homedir(), '.cache/ms-chromium-deps/root/usr/share/fonts');
  if (!existsSync(fonts)) return options;
  const folder = join(process.cwd(), 'test-results/.fonts');
  mkdirSync(folder, { recursive: true });
  const config = join(folder, 'fonts.conf');
  writeFileSync(config, `<?xml version="1.0"?><fontconfig><dir>${fonts}</dir><cachedir>${folder}</cachedir></fontconfig>`);
  return { ...options, env: { ...options.env, FONTCONFIG_FILE: config } };
}
test.use({ launchOptions: withFonts() });

interface Bench {
  shell: Shell;
  calls: string[];
  /** Muda o estado do player de mentira, como se a música tivesse mudado sozinha. */
  play(on: boolean, track: string): void;
}

type BenchWindow = Window & { bench: Bench };

/** Só a moldura, sem mundo nem som, com o index.html e o style.css de verdade. */
async function openShell(page: Page, zone = 'America/Sao_Paulo'): Promise<void> {
  await page.route('**/src/main.ts', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.addInitScript((timeZone) => {
    // O navegador encurta alguns nomes, e o teste quer o mais longo.
    const original = Intl.DateTimeFormat.prototype.resolvedOptions;
    Intl.DateTimeFormat.prototype.resolvedOptions = function () {
      return { ...original.call(this), timeZone };
    };
  }, zone);
  await page.goto('/');
  await page.evaluate(async () => {
    const source = '/src/shell/shell.ts';
    const { createShell } = (await import(source)) as typeof import('../src/shell/shell');
    const calls: string[] = [];
    const state = { playing: false, current: 'céu..mp3' };
    let changed = () => {};
    const play = (on: boolean, track: string) => {
      Object.assign(state, { playing: on, current: track });
      changed();
    };
    const audio = {
      get playing() {
        return state.playing;
      },
      get current() {
        return state.current;
      },
      toggle() {
        calls.push('toggle');
        play(!state.playing, state.current);
      },
      step: (n: number) => void calls.push(`step ${n}`),
      onChange: (fn: () => void) => void (changed = fn),
    } as unknown as Parameters<typeof createShell>[0]['audio'];
    const shell = createShell({ audio, onAgain: () => void calls.push('again') });
    (window as unknown as BenchWindow).bench = { shell, calls, play };
  });
}

const use = (page: Page, run: (bench: Bench) => void) =>
  page.evaluate(`(${run.toString()})(window.bench)`);
const calls = (page: Page) => page.evaluate(() => (window as unknown as BenchWindow).bench.calls);

test('textos, player e botão de outro mundo', async ({ page }) => {
  const errors = watchErrors(page);
  await openShell(page);
  await expect(page).toHaveTitle('undefined_return');
  await expect(page.locator('#phrase')).toHaveText("It's an undefined_return");
  await expect(page.locator('.bl')).toHaveText('Developed by caiomarqs');
  await expect(page.getByRole('link', { name: 'caiomarqs' })).toHaveAttribute('href', 'https://github.com/caiomarqs');
  await expect(page.locator('#clock')).toHaveText(/^\d{1,2}:\d\d:\d\d$/);
  await expect(page.locator('#timezone')).toHaveText('UTC - America/Sao_Paulo');
  await expect(page.locator('#music-name')).toHaveText('céu..mp3');

  const drawing = () => page.locator('#play path').getAttribute('d');
  const paused = await drawing();
  await page.getByRole('button', { name: 'Play', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Pause', exact: true })).toBeVisible();
  expect(await drawing()).not.toBe(paused);
  await use(page, (bench) => bench.play(false, 'lights..mp3'));
  await expect(page.getByRole('button', { name: 'Play', exact: true })).toBeVisible();
  await expect(page.locator('#music-name')).toHaveText('lights..mp3');
  expect(await drawing()).toBe(paused);

  await page.getByRole('button', { name: 'Previous track' }).click();
  await page.getByRole('button', { name: 'Next track' }).click();
  const again = page.getByRole('button', { name: 'New universe' });
  await expect(again).toBeHidden();
  await use(page, (bench) => bench.shell.setLive(true));
  await again.click();
  await use(page, (bench) => bench.shell.setLive(false));
  await expect(again).toBeHidden();
  expect(await calls(page)).toEqual(['toggle', 'step -1', 'step 1', 'again']);
  expect(errors).toEqual([]);
});

test('nada se sobrepõe em nenhuma tela, nem com o fuso mais longo, e o player não sai do lugar', async ({ page }) => {
  await openShell(page, 'America/Argentina/Buenos_Aires');
  // Sem internet a Inter não chega, e a fonte reserva é mais larga: aí a medida exata dos cantos não vale.
  const inter = await page.evaluate(async () => {
    const faces = await document.fonts.load('12px Inter', 'abc').catch(() => []);
    return faces.length > 0;
  });
  expect((await page.locator('#phrase').boundingBox())!.height).toBeGreaterThan(80);
  for (const [width, height] of [
    [360, 740], [390, 844], [768, 1024], [1440, 900], [844, 390], [667, 375], [568, 320],
  ] as const) {
    await page.setViewportSize({ width, height });
    const name = `${width}x${height}`;
    const places: number[] = [];
    for (const live of [false, true]) {
      await page.evaluate((on) => {
        const { shell } = (window as unknown as BenchWindow).bench;
        shell.setLive(on);
        shell.setHint(on ? 'Call another universe' : '');
      }, live);
      await expect(page.locator('#hint')).toHaveText(live ? 'Call another universe' : '');
      const boxes = await page.evaluate(() =>
        [...document.querySelectorAll('.tl, .bl, .tr, .br, .controls')].map((e) => {
          const { left, right, top, bottom } = e.getBoundingClientRect();
          return { id: e.id || e.className, left, right, top, bottom };
        }),
      );
      for (const [i, a] of boxes.entries()) {
        expect(a.left >= 0 && a.top >= 0 && a.right <= width && a.bottom <= height, `${name} ${a.id}`).toBe(true);
        for (const b of boxes.slice(i + 1)) {
          const apart = a.right <= b.left || b.right <= a.left || a.bottom <= b.top || b.bottom <= a.top;
          expect(apart, `${name} ${a.id} com ${b.id}`).toBe(true);
        }
        // O espaço que o enquadramento das letras (#553) reserva.
        if (a.id !== 'controls') expect(inter ? a.bottom - a.top : 0, `${name} ${a.id}`).toBeLessThanOrEqual(200);
        else expect([a.right - a.left <= 280, height - a.top <= 136], name).toEqual([true, true]);
      }
      const play = (await page.locator('#play').boundingBox())!;
      places.push(play.x, play.y);
    }
    expect(places.slice(0, 2), name).toEqual(places.slice(2));
  }
});

test('o player tem os tamanhos e as distâncias do site antigo', async ({ page }) => {
  await openShell(page);
  // Medido no site antigo: ícones de 18 px a cada 30 px, com a faixa em cima e a dica embaixo.
  const drawing = await page.evaluate(() => {
    const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
    const name = box('#music-name');
    const icons = ['#prev svg', '#play svg', '#next svg'].map(box);
    const round = (n: number) => Math.round(n * 10) / 10;
    return {
      icons: icons.map((i) => [i.width, i.height, i.left + i.width / 2 - innerWidth / 2, i.top - name.top].map(round)),
      hint: round(box('#hint').top - name.top),
      bottom: round(innerHeight - box('#hint').bottom),
    };
  });
  expect(drawing).toEqual({ icons: [[18, 18, -30, 19.5], [18, 18, 0, 19.5], [18, 18, 30, 19.5]], hint: 48.9, bottom: 24 });
});

test('botões com 44 px de toque, sem um invadir o outro', async ({ page }) => {
  await openShell(page);
  await use(page, (bench) => bench.shell.setLive(true));
  const boxes = [];
  for (const button of await page.getByRole('button').all()) boxes.push((await button.boundingBox())!);
  expect(boxes).toHaveLength(4);
  for (const [i, a] of boxes.entries()) {
    expect(Math.min(a.width, a.height)).toBeGreaterThanOrEqual(44);
    for (const b of boxes.slice(i + 1)) {
      const wide = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const tall = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      expect(Math.min(wide, tall)).toBeLessThan(0.01);
    }
  }
});

test('fora dos botões e do link, o toque atravessa e chega no mundo', async ({ page }) => {
  await openShell(page);
  await use(page, (bench) => {
    bench.shell.setLive(true);
    bench.shell.setHint('Tap the ruins');
  });
  const under = await page.evaluate(() => {
    const at = (selector: string) => {
      const { left, right, top, bottom } = document.querySelector(selector)!.getBoundingClientRect();
      const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
      return hit?.closest('button, a')?.tagName ?? hit?.id;
    };
    const player = document.querySelector('.controls')!.getBoundingClientRect();
    // O nome da faixa fica de fora: são 11 px entre dois botões, cobertos pelas áreas de toque deles.
    return [
      ...['#phrase', '#credit', '#clock', '#timezone', '#hint', 'a', '#play'].map(at),
      document.elementFromPoint(player.left + 4, player.top + 10)?.id,
    ];
  });
  expect(under).toEqual(['world', 'world', 'world', 'world', 'world', 'A', 'BUTTON', 'world']);
});

test('tudo por teclado, com foco visível', async ({ page }) => {
  await openShell(page);
  await use(page, (bench) => bench.shell.setLive(true));
  const seen: string[] = [];
  for (let i = 0; i < 5; i++) {
    await page.keyboard.press('Tab');
    seen.push(
      await page.evaluate(() => {
        const e = document.activeElement!;
        const ring = getComputedStyle(e.querySelector('svg') ?? e);
        return `${e.id || e.tagName} ${ring.outlineStyle} ${ring.outlineColor}`;
      }),
    );
    if (i > 0) await page.keyboard.press(i % 2 ? 'Enter' : 'Space');
  }
  const ring = 'solid rgb(207, 230, 255)';
  expect(seen).toEqual(['A', 'again', 'prev', 'play', 'next'].map((id) => `${id} ${ring}`));
  expect(await calls(page)).toEqual(['again', 'step -1', 'toggle', 'step 1']);
});

test('frase e dica trocam com um sumir e aparecer; em pedidos seguidos vale o último', async ({ page }) => {
  await page.clock.install();
  await openShell(page);
  await page.clock.pauseAt(Date.now() + 5000);
  const phrase = page.locator('#phrase');
  await use(page, (bench) => {
    bench.shell.setPhrase('one');
    bench.shell.setPhrase('two');
  });
  await expect(phrase).toHaveClass(/swapping/);
  await expect(phrase).toHaveText("It's an undefined_return");
  await page.clock.runFor(400);
  await expect(phrase).toHaveText('two');
  await expect(phrase).not.toHaveClass(/swapping/);
  // Pedir de volta o texto que ainda está na tela não pode deixá-lo apagado.
  await use(page, (bench) => {
    bench.shell.setPhrase('three');
    bench.shell.setPhrase('two');
  });
  await page.clock.runFor(400);
  await expect(phrase).toHaveText('two');
  await expect(phrase).not.toHaveClass(/swapping/);
});

test('com movimento reduzido o texto troca na hora e nada tem transição', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openShell(page);
  const state = await page.evaluate(() => {
    (window as unknown as BenchWindow).bench.shell.setPhrase('two');
    const all = [...document.querySelectorAll('body *')].map((e) => getComputedStyle(e).transitionDuration);
    return { text: document.querySelector('#phrase')!.textContent, moving: all.filter((d) => /[1-9]/.test(d)) };
  });
  expect(state).toEqual({ text: 'two', moving: [] });
});

test('o relógio anda, e o leitor de tela não é avisado a cada segundo', async ({ page }) => {
  await page.clock.install({ time: new Date('2026-01-01T09:05:06') });
  await openShell(page);
  await page.clock.pauseAt(new Date('2026-01-01T09:05:58'));
  await expect(page.locator('#clock')).toHaveText('9:05:58');
  await page.clock.runFor(2000);
  await expect(page.locator('#clock')).toHaveText('9:06:00');
  expect(await page.evaluate(() => document.querySelector('#clock')!.closest('[aria-live], [role]'))).toBeNull();
});

test('no iPhone, os textos saem de baixo do recorte da tela', async ({ page }) => {
  await page.setViewportSize({ width: 844, height: 390 });
  await openShell(page);
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setSafeAreaInsetsOverride', { insets: { left: 47, right: 47, bottom: 21 } });
  const edges = () =>
    page.evaluate(() => {
      const box = (s: string) => document.querySelector(s)!.getBoundingClientRect();
      return [box('.tl').left, innerWidth - box('.br').right, innerHeight - box('.controls').bottom, box('.tl').top];
    });
  await expect.poll(edges).toEqual([47, 47, 24, 24]);
});

test('no site inteiro: cores do gesto, cores do mundo, e a volta pelo botão', async ({ page }) => {
  const errors = watchErrors(page);
  await page.goto('/');
  await page.waitForFunction(() => window.__site);
  // Sem desenhar, a página anda em tempo normal.
  await page.evaluate(() => window.__site!.stage.stop());
  const phrase = page.locator('#phrase');
  await expect(phrase).toHaveCSS('color', 'rgb(17, 112, 225)');
  await drawGesture(page);
  await page.waitForFunction(() => window.__site?.world());
  await expect(phrase).toHaveCSS('color', 'rgb(158, 203, 255)');
  await page.locator('#again').click();
  await expect(phrase).toHaveCSS('color', 'rgb(17, 112, 225)');
  await expect(page.locator('#again')).toBeHidden();
  await expect(page.locator('#gesture')).toBeVisible();
  expect(errors).toEqual([]);
});
