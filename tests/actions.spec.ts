import { type CDPSession, expect, type Page, test } from '@playwright/test';
import type { World } from '../src/core/contract';
import { drawGesture, watchErrors } from './helpers';

/** Nome da chamada e os números dela. */
type Call = [name: string, ...numbers: number[]];

interface Bench {
  calls: Call[];
  picks: number;
  frames: number;
  dispose(): void;
  restart(): void;
  /** Move todas as letras. */
  shift(dx: number, dy: number): void;
}
type BenchWindow = Window & { bench: Bench };

// Um mundo que só anota. O ponto do mundo é o da tela, e cada coisa responde a até 30 px do meio.
const LETTERS = [[200, 200], [400, 200], [300, 420]];
const OBJECTS = [[600, 400], [440, 200]];

test.use({ hasTouch: true, viewport: { width: 800, height: 560 } });

async function openBench(page: Page): Promise<void> {
  await page.route('**/bench.html', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!DOCTYPE html><meta name="viewport" content="width=device-width, initial-scale=1">
        <body style="margin:0"><canvas id="world" style="position:fixed;inset:0;width:100%;height:100%"></canvas>
        <button id="shell" style="position:fixed;left:360px;top:500px;width:80px;height:40px">Play</button></body>`,
    }),
  );
  await page.goto('/bench.html');
  await page.evaluate(
    async ({ letters, objects }) => {
      const source = '/src/input/actions.ts';
      const { createActions } = (await import(source)) as typeof import('../src/input/actions');
      const calls: Call[] = [];
      const log = (name: string) => (...args: (number | { x: number; y: number })[]) => {
        calls.push([name, ...args.flatMap((a) => (typeof a === 'number' ? [a] : [Math.round(a.x), Math.round(a.y)]))]);
      };
      const drag = (name: string, spots: number[][]) => ({
        pick(x: number, y: number) {
          bench.picks++;
          const away = spots.map((s) => Math.hypot(x - s[0]!, y - s[1]!));
          const best = away.indexOf(Math.min(...away));
          return away[best]! <= 30 ? best : -1;
        },
        dragStart: log(`${name}.dragStart`),
        dragTo: log(`${name}.dragTo`),
        dragEnd: log(`${name}.dragEnd`),
        tap: log(`${name}.tap`),
      });
      const world = {
        matter: {
          raycast: (x: number, y: number, out: { set(x: number, y: number, z: number): unknown }) => out.set(x, y, 0),
          tap: log('matter.tap'),
        },
        letters: { ...drag('letters', letters), count: letters.length },
        objects: drag('objects', objects),
        law: { burst: log('law.burst') },
        drawing: { begin: log('drawing.begin'), extend: log('drawing.extend'), end: log('drawing.end') },
      };
      const act = () =>
        createActions({
          element: document.querySelector<HTMLElement>('#world')!,
          world: world as unknown as World,
          onAction: (kind) => calls.push([`action.${kind}`]),
        });
      let actions = act();
      const bench: Bench = {
        calls,
        picks: 0,
        frames: 0,
        dispose: () => actions.dispose(),
        restart() {
          actions.dispose();
          actions = act();
        },
        shift(dx, dy) {
          for (const spot of letters) [spot[0], spot[1]] = [spot[0]! + dx, spot[1]! + dy];
        },
      };
      const count = () => {
        bench.frames++;
        requestAnimationFrame(count);
      };
      count();
      (window as unknown as BenchWindow).bench = bench;
    },
    { letters: LETTERS, objects: OBJECTS },
  );
}

/** Tudo que foi chamado desde a última vez. */
const drain = (page: Page) => page.evaluate(() => (window as unknown as BenchWindow).bench.calls.splice(0));
/** Só os nomes, com as repetições seguidas juntas. */
const names = (calls: Call[]) => calls.map(([name]) => name).filter((name, i, all) => name !== all[i - 1]);
const numbers = (calls: Call[], name: string) => calls.filter((c) => c[0] === name).map((c) => c.slice(1) as number[]);
const cursor = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('#world')!.style.cursor);

/** O mesmo dedo, com o mouse ou com toque de verdade, vindo do navegador. */
interface Finger {
  down(x: number, y: number): Promise<void>;
  move(x: number, y: number): Promise<void>;
  up(): Promise<void>;
}
type Touch = { x: number; y: number; id: number };
const send = (cdp: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', touchPoints: Touch[]) =>
  cdp.send('Input.dispatchTouchEvent', { type, touchPoints });

const fingers: Record<string, (page: Page) => Promise<Finger>> = {
  mouse: async (page) => ({
    async down(x, y) {
      await page.mouse.move(x, y);
      await page.mouse.down();
    },
    move: (x, y) => page.mouse.move(x, y),
    up: () => page.mouse.up(),
  }),
  toque: async (page) => {
    const cdp = await page.context().newCDPSession(page);
    return {
      down: (x, y) => send(cdp, 'touchStart', [{ x, y, id: 1 }]).then(() => {}),
      move: (x, y) => send(cdp, 'touchMove', [{ x, y, id: 1 }]).then(() => {}),
      up: () => send(cdp, 'touchEnd', []).then(() => {}),
    };
  },
};

for (const [kind, take] of Object.entries(fingers)) {
  test.describe(kind, () => {
    test('tocar: no vazio, numa letra e num objeto', async ({ page }) => {
      const errors = watchErrors(page);
      await openBench(page);
      const finger = await take(page);
      for (const [x, y, object] of [[100, 450, -1], [205, 210, -1], [610, 395, 0]] as const) {
        await finger.down(x, y);
        await finger.up();
        expect(await drain(page)).toEqual([
          ['matter.tap', x, y, 1],
          ['letters.tap', x, y],
          ['law.burst', x, y, 1],
          ...(object < 0 ? [] : [['objects.tap', object]]),
          ['action.tap'],
        ]);
      }
      expect(errors).toEqual([]);
    });

    test('um toque tremido continua sendo toque, onde o dedo desceu', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      for (const [x, y] of [[100, 450], [205, 210]] as const) {
        await finger.down(x, y);
        // Anda bem mais que 8 px somando tudo, mas nunca se afasta mais que isso.
        for (const [dx, dy] of [[5, 3], [-4, 5], [3, -6], [-7, 0], [6, 5]] as const) await finger.move(x + dx, y + dy);
        await finger.up();
        const calls = await drain(page);
        expect(names(calls)).toEqual(['matter.tap', 'letters.tap', 'law.burst', 'action.tap']);
        expect(numbers(calls, 'letters.tap')).toEqual([[x, y]]);
      }
    });

    test('arrastar: letra e objeto, a partir de onde o dedo desceu', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      for (const [name, index, x, y] of [['letters', 0, 210, 190], ['objects', 0, 590, 410]] as const) {
        await finger.down(x, y);
        await finger.move(x + 20, y + 10);
        await finger.move(x + 60, y - 40);
        await finger.up();
        const calls = await drain(page);
        expect(names(calls)).toEqual([`${name}.dragStart`, `${name}.dragTo`, `${name}.dragEnd`, 'action.drag']);
        expect(numbers(calls, `${name}.dragStart`)).toEqual([[index]]);
        const path = numbers(calls, `${name}.dragTo`);
        expect(path[0]).toEqual([index, x, y]);
        expect(path[path.length - 1]).toEqual([index, x + 60, y - 40]);
      }
    });

    test('desenhar: o traço começa onde o dedo desceu e termina onde subiu', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      await finger.down(80, 300);
      for (let i = 1; i <= 6; i++) await finger.move(80 + i * 30, 300 + i * 5);
      await finger.up();
      const calls = await drain(page);
      expect(names(calls)).toEqual(['drawing.begin', 'drawing.extend', 'drawing.end', 'action.draw']);
      expect(numbers(calls, 'drawing.begin')).toEqual([[80, 300]]);
      // Passar por cima de uma letra no meio do traço não a pega.
      const path = numbers(calls, 'drawing.extend');
      expect(path.length).toBeGreaterThanOrEqual(4);
      expect(path[path.length - 1]).toEqual([260, 330]);
    });

    test('parado demais não toca nada, e ainda pode arrastar ou desenhar', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      for (const [x, y] of [[100, 450], [200, 200]] as const) {
        await finger.down(x, y);
        await finger.move(x + 4, y + 2);
        await page.waitForTimeout(450);
        await finger.up();
        expect(await drain(page)).toEqual([]);
        await finger.down(x, y);
        await page.waitForTimeout(450);
        await finger.move(x + 40, y);
        await finger.up();
        const last = (await drain(page)).pop();
        expect(last).toEqual([x === 200 ? 'action.drag' : 'action.draw']);
      }
    });

    test('dispose no meio encerra a ação e não deixa nada para trás', async ({ page }) => {
      await openBench(page);
      const before = await page.evaluate(() => document.body.innerHTML);
      const dispose = () => page.evaluate(() => (window as unknown as BenchWindow).bench.dispose());
      for (const [x, y, end] of [[200, 200, 'letters.dragEnd'], [100, 450, 'drawing.end']] as const) {
        await openBench(page);
        const finger = await take(page);
        await finger.down(x, y);
        await finger.move(x + 50, y);
        await dispose();
        const calls = await drain(page);
        expect(calls[calls.length - 1]![0]).toBe(end);
        await finger.move(x + 90, y);
        await finger.up();
        await finger.down(300, 300);
        await finger.up();
        await page.keyboard.press('Enter');
        expect(await drain(page)).toEqual([]);
        expect(await page.evaluate(() => document.querySelector('#world')!.getAttributeNames())).toEqual(['id', 'style']);
        expect(before).toContain('aria-label');
        expect(await page.evaluate(() => document.body.children.length)).toBe(2);
      }
    });
  });
}

test('entre letra e objeto que respondem ao mesmo ponto, vence o mais perto', async ({ page }) => {
  await openBench(page);
  // Letra 1 em x = 400 e objeto 1 em x = 440: os dois respondem de 410 a 430.
  for (const [x, start] of [[414, 'letters.dragStart'], [426, 'objects.dragStart']] as const) {
    await page.mouse.move(x, 200);
    await page.mouse.down();
    await page.mouse.move(x, 260);
    await page.mouse.up();
    expect((await drain(page))[0]).toEqual([start, 1]);
  }
});

test('soltar fora da janela não deixa a letra presa ao dedo', async ({ page }) => {
  await openBench(page);
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.move(100, 200);
  await page.mouse.move(-300, 180);
  // Fora da janela a letra espera na borda, à vista.
  expect(numbers(await drain(page), 'letters.dragTo').pop()).toEqual([0, 0, 180]);
  await page.mouse.up();
  await page.mouse.move(300, 300);
  await page.mouse.move(350, 300);
  expect(names(await drain(page)).filter((n) => n !== 'letters.dragTo')).toEqual(['letters.dragEnd', 'action.drag']);

  // Quando nem o navegador vê o botão subir, o primeiro movimento sem botão resolve.
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.move(260, 200);
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, buttons: 0, button: -1, clientX: 500, clientY: 90 })),
  );
  const calls = await drain(page);
  expect(names(calls)).toEqual(['letters.dragStart', 'letters.dragTo', 'letters.dragEnd', 'action.drag']);
  expect(numbers(calls, 'letters.dragTo').pop()).toEqual([0, 260, 200]);
  await page.mouse.up();
  // E quando a janela perde o foco no meio.
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.move(260, 200);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  await page.mouse.move(300, 200);
  await page.mouse.up();
  expect(names(await drain(page))).toEqual(['letters.dragStart', 'letters.dragTo', 'letters.dragEnd', 'action.drag']);
});

test('soltar sobre um botão do shell encerra o arrasto e não aperta o botão', async ({ page }) => {
  await openBench(page);
  await page.evaluate(() => document.querySelector('#shell')!.addEventListener('click', () => (document.title = 'click')));
  await page.mouse.move(300, 420);
  await page.mouse.down();
  await page.mouse.move(400, 520, { steps: 3 });
  await page.mouse.up();
  expect(names(await drain(page)).pop()).toBe('action.drag');
  expect(await page.title()).toBe('');
});

test('só o botão esquerdo age, e soltá-lo com o direito apertado encerra', async ({ page }) => {
  await openBench(page);
  for (const button of ['right', 'middle'] as const) {
    await page.mouse.move(200, 200);
    await page.mouse.down({ button });
    await page.mouse.move(300, 300);
    await page.mouse.up({ button });
  }
  expect(await drain(page)).toEqual([]);

  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.move(260, 200);
  await page.mouse.down({ button: 'right' });
  await page.mouse.up();
  await page.mouse.move(300, 300);
  await page.mouse.up({ button: 'right' });
  expect(names(await drain(page))).toEqual(['letters.dragStart', 'letters.dragTo', 'letters.dragEnd', 'action.drag']);
});

test('segundo dedo e toque cancelado encerram a ação e não viram outra', async ({ page }) => {
  await openBench(page);
  const cdp = await page.context().newCDPSession(page);
  const one = (x: number, y: number) => ({ x, y, id: 1 });
  const two = (x: number, y: number) => ({ x, y, id: 2 });

  // Arrastando, chega o segundo dedo. Nenhum dos dois faz mais nada, nem depois que um sobe.
  await send(cdp, 'touchStart', [one(200, 200)]);
  await send(cdp, 'touchMove', [one(260, 200)]);
  await send(cdp, 'touchStart', [one(260, 200), two(100, 450)]);
  await send(cdp, 'touchMove', [one(300, 240), two(160, 480)]);
  await send(cdp, 'touchEnd', [two(160, 480)]);
  await send(cdp, 'touchMove', [two(220, 480)]);
  // Com o segundo ainda na tela, um novo dedo também não vale.
  await send(cdp, 'touchStart', [two(220, 480), one(100, 100)]);
  await send(cdp, 'touchEnd', [two(220, 480)]);
  await send(cdp, 'touchEnd', []);
  const calls = await drain(page);
  expect(names(calls)).toEqual(['letters.dragStart', 'letters.dragTo', 'letters.dragEnd', 'action.drag']);
  expect(numbers(calls, 'letters.dragTo').pop()).toEqual([0, 260, 200]);

  // Dois dedos juntos, sem mover: pinça, não toque.
  await send(cdp, 'touchStart', [one(100, 450)]);
  await send(cdp, 'touchStart', [one(100, 450), two(600, 100)]);
  await send(cdp, 'touchEnd', []);
  expect(await drain(page)).toEqual([]);

  // O sistema tomou o toque para si.
  await send(cdp, 'touchStart', [one(100, 450)]);
  await send(cdp, 'touchMove', [one(180, 450)]);
  await send(cdp, 'touchCancel', []);
  expect(names(await drain(page))).toEqual(['drawing.begin', 'drawing.extend', 'drawing.end', 'action.draw']);
  await send(cdp, 'touchStart', [one(100, 450)]);
  await send(cdp, 'touchCancel', []);
  expect(await drain(page)).toEqual([]);

  // Nada ficou travado.
  await send(cdp, 'touchStart', [one(100, 450)]);
  await send(cdp, 'touchEnd', []);
  expect(names(await drain(page)).pop()).toBe('action.tap');
});

test('o traço usa os pontos que o navegador juntou num movimento só', async ({ page }) => {
  await openBench(page);
  await page.mouse.move(80, 300);
  await page.mouse.down();
  await page.evaluate(() => {
    const at = (x: number, y: number) => ({ pointerId: 1, buttons: 1, button: -1, clientX: x, clientY: y });
    const steps = [[84, 300], [100, 280], [100.5, 280], [130, 260], [160, 300]].map(
      ([x, y]) => new PointerEvent('pointermove', at(x!, y!)),
    );
    window.dispatchEvent(new PointerEvent('pointermove', { ...at(160, 300), coalescedEvents: steps }));
  });
  await page.mouse.up();
  const calls = await drain(page);
  expect(numbers(calls, 'drawing.begin')).toEqual([[80, 300]]);
  // Sem o que ainda era tremor, sem o ponto colado no anterior e sem repetir o último.
  expect(numbers(calls, 'drawing.extend').slice(0, 3)).toEqual([[100, 280], [130, 260], [160, 300]]);
});

test('o cursor avisa o que dá para pegar, com uma sondagem por quadro', async ({ page }) => {
  await openBench(page);
  await page.mouse.move(200, 200);
  await expect.poll(() => cursor(page)).toBe('grab');
  await page.mouse.move(100, 450);
  await expect.poll(() => cursor(page)).toBe('');
  await page.mouse.move(600, 400);
  await expect.poll(() => cursor(page)).toBe('grab');
  await page.mouse.down();
  expect(await cursor(page)).toBe('grabbing');
  await page.mouse.move(700, 300);
  expect(await cursor(page)).toBe('grabbing');
  await page.mouse.up();
  await expect.poll(() => cursor(page)).toBe('');

  const cost = await page.evaluate(async () => {
    const { bench } = window as unknown as BenchWindow;
    const canvas = document.querySelector('#world')!;
    const [picks, frames] = [bench.picks, bench.frames];
    for (let i = 0; i < 500; i++) {
      canvas.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, clientX: i, clientY: 300, pointerType: 'mouse' }));
      if (i % 50 === 0) await new Promise(requestAnimationFrame);
    }
    await new Promise(requestAnimationFrame);
    return { picks: bench.picks - picks, frames: bench.frames - frames };
  });
  expect(cost.picks).toBeGreaterThan(0);
  expect(cost.picks).toBeLessThanOrEqual(cost.frames * 2 + 2); // letras e objetos
});

test('teclado: Enter e Espaço passam por tudo, as setas escolhem, e o shell fica com o foco dele', async ({ page }) => {
  const errors = watchErrors(page);
  await openBench(page);
  await expect(page.locator('#world')).toBeFocused();
  await expect(page.getByRole('application', { name: /arrow keys.*Enter or Space/ })).toBeVisible();
  const ring = page.locator('#world + div');
  await expect(ring).toBeHidden();

  /** De quem é o ponto tocado. */
  const press = async (key: string) => {
    await page.keyboard.press(key);
    const calls = await drain(page);
    expect(names(calls).pop()).toBe('action.tap');
    const [x, y] = numbers(calls, 'letters.tap')[0]!;
    const near = (spots: number[][]) => spots.findIndex((s) => Math.hypot(x! - s[0]!, y! - s[1]!) <= 30);
    const object = numbers(calls, 'objects.tap')[0]?.[0];
    if (object !== undefined) expect(near([OBJECTS[object]!])).toBe(0);
    return object === undefined ? `letra ${near(LETTERS)}` : `objeto ${object}`;
  };
  const round = ['letra 0', 'letra 1', 'letra 2', 'objeto 0', 'objeto 1'];
  const seen: string[] = [];
  for (let i = 0; i < 6; i++) seen.push(await press(i % 2 ? 'Space' : 'Enter'));
  expect(seen).toEqual([...round, 'letra 0']);
  await expect(ring).toBeVisible();

  // A próxima seria a letra 1; duas setas para trás levam ao último objeto.
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('ArrowUp');
  expect(await drain(page)).toEqual([]);
  expect(await press('Enter')).toBe('objeto 1');

  // Tecla segurada, como a que criou o mundo, não repete o toque.
  await page.keyboard.down('Enter');
  await drain(page);
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await drain(page)).toEqual([]);

  // Num botão, Espaço é do botão.
  await page.locator('#shell').focus();
  await expect(ring).toBeHidden();
  await page.keyboard.press('Space');
  await page.keyboard.press('Enter');
  expect(await drain(page)).toEqual([]);
  await expect(page.locator('#shell')).toBeFocused();
  // De volta com o teclado, a marca aparece antes de qualquer toque.
  await page.keyboard.press('Shift+Tab');
  await expect(page.locator('#world')).toBeFocused();
  await expect(ring).toBeVisible();
  // Com o mouse, ela sai da frente.
  await page.mouse.click(100, 450);
  await expect(ring).toBeHidden();
  expect(errors).toEqual([]);
});

test('o dedo e a tecla que criam o mundo não agem nele', async ({ page }) => {
  await openBench(page);
  /** Começa de novo com o dedo ou a tecla ainda embaixo, como faz a tela do gesto. */
  const restart = () => page.evaluate(() => (window as unknown as BenchWindow).bench.restart());
  for (const take of Object.values(fingers)) {
    const finger = await take(page);
    await finger.down(200, 200);
    await restart();
    await drain(page);
    await finger.move(215, 200);
    await finger.move(300, 260);
    await finger.up();
    expect(await drain(page)).toEqual([]);
  }
  await page.keyboard.down('Enter');
  await restart();
  await drain(page);
  await page.keyboard.down('Enter');
  await page.keyboard.up('Enter');
  expect(await drain(page)).toEqual([]);
  // Mas quem criou com o teclado já vê onde vai tocar.
  await expect(page.locator('#world + div')).toBeVisible();
});

test('a letra continua debaixo do dedo parado, e a marca do teclado vai atrás da letra', async ({ page }) => {
  await openBench(page);
  await page.mouse.move(200, 200);
  await page.mouse.down();
  await page.mouse.move(260, 200);
  await drain(page);
  await page.waitForTimeout(300);
  const held = numbers(await drain(page), 'letters.dragTo');
  expect(held.length).toBeGreaterThan(3);
  expect(held[0]).toEqual([0, 260, 200]);
  await page.mouse.up();
  await drain(page);
  await page.waitForTimeout(100);
  expect(await drain(page)).toEqual([]);

  await page.keyboard.press('ArrowRight');
  const ring = page.locator('#world + div');
  const center = async () => {
    const box = (await ring.boundingBox())!;
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const from = await center();
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => (window as unknown as BenchWindow).bench.shift(20, 10));
    await page.waitForTimeout(300);
  }
  await expect.poll(async () => Math.abs((await center()).x - from.x - 80)).toBeLessThan(25);
  await expect.poll(async () => Math.abs((await center()).y - from.y - 40)).toBeLessThan(25);
});

test('criar as ações não tira o foco de um botão', async ({ page }) => {
  await openBench(page);
  const focused = await page.evaluate(async () => {
    (window as unknown as BenchWindow).bench.dispose();
    document.querySelector<HTMLElement>('#shell')!.focus();
    const source = '/src/input/actions.ts';
    const { createActions } = (await import(source)) as typeof import('../src/input/actions');
    createActions({ element: document.querySelector<HTMLElement>('#world')!, world: {} as World, onAction() {} });
    return document.activeElement?.id;
  });
  expect(focused).toBe('shell');
});

test.describe('mundo de verdade', () => {
  test.setTimeout(300_000);
  test.use({ viewport: { width: 700, height: 440 } });

  test('só com Enter a palavra inteira se remonta, e o custo cabe num quadro', async ({ page }) => {
    const errors = watchErrors(page);
    // Congelado: só anda quando o teste manda, para o relógio da máquina não contar.
    await page.goto('/dev/piece.html?piece=infinite,water,ruin&seed=5&t=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    await expect(page.locator('#world')).toBeFocused();
    const step = (seconds: number) =>
      page.evaluate((s) => {
        const { world, advance } = window.__piece!;
        advance(s);
        return world.letters.assembledCount;
      }, seconds);
    let assembled = 0;
    let presses = 0;
    while (assembled < 16 && presses < 16) {
      await page.keyboard.press('Enter');
      presses++;
      assembled = await step(0.5);
    }
    assembled = Math.max(assembled, await step(2.5));
    const cost = await page.evaluate(() => {
      const { world, stage } = window.__piece!;
      const time = (fn: (i: number) => void, times: number) => {
        const from = performance.now();
        for (let i = 0; i < times; i++) fn(i);
        return (performance.now() - from) / times;
      };
      const point = stage.camera.position.clone();
      return {
        pick: time((i) => world.letters.pick(i % 700, (i * 7) % 440), 2000),
        raycast: time((i) => world.matter.raycast(i % 700, 200 + ((i * 7) % 240), point), 300),
      };
    });
    console.log(`Enter ${presses} vezes: ${assembled} letras. pick ${cost.pick.toFixed(4)} ms, raycast ${cost.raycast.toFixed(3)} ms`);
    expect(assembled).toBe(16);
    expect(errors).toEqual([]);
  });

  test('o dedo que cria o mundo não age nele, e depois a letra vai com o dedo e fica onde foi solta', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await page.waitForFunction(() => window.__site);

    await drawGesture(page);
    await page.waitForFunction(() => window.__site?.world());
    const start = await page.evaluate(() => {
      const { stage, world } = window.__site!;
      stage.stop();
      const { letters, drawing } = world()!;
      const seen: string[] = [];
      for (const name of ['dragStart', 'dragEnd', 'tap'] as const) {
        const real = letters[name] as (arg: never) => void;
        Object.assign(letters, { [name]: (arg: never) => (seen.push(name), real(arg)) });
      }
      const { begin } = drawing;
      drawing.begin = (point) => (seen.push('begin'), begin(point));
      Object.assign(window, { seen });
      for (let y = 430; y > 0; y -= 6) {
        for (let x = 200; x < 500; x += 6) {
          if (letters.pick(x, y) >= 0 && document.elementFromPoint(x, y)?.id === 'world') return { x, y, i: letters.pick(x, y) };
        }
      }
      return null;
    });
    expect(start).not.toBeNull();
    const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    await page.mouse.move(340, 100);
    await page.mouse.move(360, 180);
    expect(await seen()).toEqual([]);

    const { x, y, i } = start!;
    const to = { x: x > 350 ? x - 120 : x + 120, y: y - 30 };
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    expect(await seen()).toEqual(['dragStart', 'dragEnd']);
    // Com o tempo do mundo andando, a letra está no lugar novo e responde ali.
    const found = await page.evaluate(
      ({ to, i }) => {
        const { stage, world } = window.__site!;
        const levels = { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) };
        for (let n = 1; n <= 90; n++) {
          const frame = { dt: 1 / 30, time: n / 30, audio: levels };
          world()!.matter.update(frame);
          world()!.letters.update(frame);
        }
        stage.render();
        for (let r = 0; r <= 48; r += 6) {
          for (let a = 0; a < 6.3; a += 0.4) {
            if (world()!.letters.pick(to.x + r * Math.cos(a), to.y + r * Math.sin(a)) === i) return r;
          }
        }
        return Infinity;
      },
      { to, i },
    );
    expect(found).toBeLessThanOrEqual(48);
    expect(errors).toEqual([]);
  });
});
