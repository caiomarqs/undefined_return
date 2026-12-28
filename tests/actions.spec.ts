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
        space: { orbit: log('space.orbit'), zoom: log('space.zoom'), recenter: log('space.recenter') },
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

/** Tudo que foi chamado desde a última vez. O navegador só entrega os movimentos do dedo no quadro seguinte. */
const drain = (page: Page) =>
  page.evaluate(async () => {
    for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
    return (window as unknown as BenchWindow).bench.calls.splice(0);
  });
/** Só os nomes, com as repetições seguidas juntas. */
const names = (calls: Call[]) => calls.map(([name]) => name).filter((name, i, all) => name !== all[i - 1]);
const numbers = (calls: Call[], name: string) => calls.filter((c) => c[0] === name).map((c) => c.slice(1) as number[]);
const cursor = (page: Page) => page.evaluate(() => document.querySelector<HTMLElement>('#world')!.style.cursor);

const HEIGHT = 560;
const sum = (list: number[][], at: number) => list.reduce((total, n) => total + n[at]!, 0);
/** Mais que o tempo de segurar para desenhar. */
const hold = (page: Page) => page.waitForTimeout(420);
const ringOf = (page: Page) => page.locator('#world + div');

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

    test('navegar: arrastar logo no vazio gira, e o total é o que o dedo andou', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      await finger.down(80, 300);
      for (let i = 1; i <= 6; i++) await finger.move(80 + i * 30, 300 + i * 5);
      // Passar por cima de uma letra não a pega.
      await finger.move(300, 420);
      await expect(ringOf(page)).toBeHidden();
      await finger.up();
      const calls = await drain(page);
      expect(names(calls)).toEqual(['space.orbit', 'action.move']);
      const turns = numbers(calls, 'space.orbit');
      expect(turns.length).toBeGreaterThanOrEqual(4);
      expect(sum(turns, 0)).toBeCloseTo(220 / HEIGHT, 5);
      expect(sum(turns, 1)).toBeCloseTo(120 / HEIGHT, 5);
    });

    test('desenhar: segurar avisa antes de mover, e o traço começa onde o dedo desceu', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      await finger.down(80, 300);
      await expect(ringOf(page)).toBeHidden();
      await expect(ringOf(page)).toBeVisible();
      expect(await cursor(page)).toBe('crosshair');
      const mark = (await ringOf(page).boundingBox())!;
      expect([mark.x + mark.width / 2, mark.y + mark.height / 2].map(Math.round)).toEqual([80, 300]);
      expect(await drain(page)).toEqual([]);
      for (let i = 1; i <= 6; i++) await finger.move(80 + i * 30, 300 + i * 5);
      await expect(ringOf(page)).toBeHidden();
      await finger.up();
      const calls = await drain(page);
      expect(names(calls)).toEqual(['drawing.begin', 'drawing.extend', 'drawing.end', 'action.draw']);
      expect(numbers(calls, 'drawing.begin')).toEqual([[80, 300]]);
      const path = numbers(calls, 'drawing.extend');
      expect(path.length).toBeGreaterThanOrEqual(4);
      expect(path[path.length - 1]).toEqual([260, 330]);
    });

    test('segurar e soltar sem mover não faz nada, e segurar uma letra ainda arrasta', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      for (const [x, y] of [[100, 450], [200, 200]] as const) {
        await finger.down(x, y);
        await finger.move(x + 4, y + 2);
        await hold(page);
        await finger.up();
        await expect(ringOf(page)).toBeHidden();
        expect(await drain(page)).toEqual([]);
      }
      await finger.down(200, 200);
      await hold(page);
      await expect(ringOf(page)).toBeHidden();
      await finger.move(240, 200);
      await finger.up();
      expect((await drain(page)).pop()).toEqual(['action.drag']);
    });

    test('dois toques no vazio trazem a câmera de volta, em letras não', async ({ page }) => {
      await openBench(page);
      const finger = await take(page);
      const twice = async (x: number, y: number) => {
        for (let i = 0; i < 2; i++) {
          await finger.down(x + i * 4, y);
          await finger.up();
        }
        const calls = await drain(page);
        expect(calls.filter(([name]) => name === 'action.tap')).toHaveLength(2);
        return numbers(calls, 'space.recenter').length;
      };
      expect(await twice(100, 450)).toBe(1);
      expect(await twice(200, 200)).toBe(0);
      expect(await twice(600, 400)).toBe(0);
      // Devagar, são dois toques.
      await finger.down(100, 450);
      await finger.up();
      await hold(page);
      await finger.down(100, 450);
      await finger.up();
      expect(numbers(await drain(page), 'space.recenter')).toHaveLength(0);
    });

    test('dispose no meio encerra a ação e não deixa nada para trás', async ({ page }) => {
      await openBench(page);
      const before = await page.evaluate(() => document.body.innerHTML);
      const dispose = () => page.evaluate(() => (window as unknown as BenchWindow).bench.dispose());
      for (const [x, y, wait, end] of [
        [200, 200, false, 'letters.dragEnd'],
        [100, 450, true, 'drawing.end'],
        [100, 450, false, 'space.orbit'],
      ] as const) {
        await openBench(page);
        const finger = await take(page);
        await finger.down(x, y);
        if (wait) await hold(page);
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

test('o segundo dedo encerra a ação e os dois passam a navegar', async ({ page }) => {
  await openBench(page);
  const cdp = await page.context().newCDPSession(page);
  const one = (x: number, y: number) => ({ x, y, id: 1 });
  const two = (x: number, y: number) => ({ x, y, id: 2 });
  const actions = [
    { at: [200, 200], wait: false, before: ['letters.dragStart', 'letters.dragTo', 'letters.dragEnd', 'action.drag'] },
    { at: [100, 450], wait: true, before: ['drawing.begin', 'drawing.extend', 'drawing.end', 'action.draw'] },
    { at: [100, 450], wait: false, before: ['space.orbit'] },
  ] as const;
  for (const { at: [x, y], wait, before } of actions) {
    await send(cdp, 'touchStart', [one(x, y)]);
    if (wait) await hold(page);
    await send(cdp, 'touchMove', [one(x + 60, y)]);
    await send(cdp, 'touchStart', [one(x + 60, y), two(x + 260, y)]);
    expect(names(await drain(page)).filter((name) => name !== 'space.zoom')).toEqual(before);

    // Os dois descem juntos: gira. Depois se abrem do mesmo tanto: só aproxima.
    await send(cdp, 'touchMove', [one(x + 60, y - 28), two(x + 260, y - 28)]);
    let calls = await drain(page);
    expect(sum(numbers(calls, 'space.orbit'), 0)).toBeCloseTo(0, 5);
    expect(sum(numbers(calls, 'space.orbit'), 1)).toBeCloseTo(-28 / HEIGHT, 5);
    expect(Math.abs(sum(numbers(calls, 'space.zoom'), 0))).toBeLessThan(0.01);
    await send(cdp, 'touchMove', [one(x + 20, y - 28), two(x + 300, y - 28)]);
    calls = await drain(page);
    expect(sum(numbers(calls, 'space.orbit'), 0)).toBeCloseTo(0, 5);
    expect(sum(numbers(calls, 'space.zoom'), 0)).toBeCloseTo(Math.log(280 / 200) / Math.log(1.18), 2);

    // Sobe um, e o que ficou continua navegando, sem salto. É uma ação só.
    await send(cdp, 'touchEnd', [two(x + 300, y - 28)]); // só o que sobe
    expect(await drain(page)).toEqual([]);
    await send(cdp, 'touchMove', [one(x + 48, y - 28)]);
    calls = await drain(page);
    expect(names(calls)).toEqual(['space.orbit']);
    expect(sum(numbers(calls, 'space.orbit'), 0)).toBeCloseTo(28 / HEIGHT, 5);
    await send(cdp, 'touchEnd', []);
    expect(await drain(page)).toEqual([['action.move']]);
  }

  // Dois dedos que encostam e saem não são toque.
  await send(cdp, 'touchStart', [one(100, 450)]);
  await send(cdp, 'touchStart', [one(100, 450), two(600, 100)]);
  await send(cdp, 'touchEnd', []);
  expect(await drain(page)).toEqual([]);
  // E a página não deu zoom nem rolou.
  expect(await page.evaluate(() => [visualViewport!.scale, scrollX, scrollY])).toEqual([1, 0, 0]);
});

test('toque cancelado pelo sistema encerra a ação sem travar', async ({ page }) => {
  await openBench(page);
  const cdp = await page.context().newCDPSession(page);
  const finger = [{ x: 100, y: 450, id: 1 }];
  const cases = [
    { wait: true, move: true, seen: ['drawing.begin', 'drawing.extend', 'drawing.end', 'action.draw'] },
    { wait: false, move: true, seen: ['space.orbit', 'action.move'] },
    { wait: false, move: false, seen: [] },
    { wait: true, move: false, seen: [] },
  ];
  for (const { wait, move, seen } of cases) {
    await send(cdp, 'touchStart', finger);
    if (wait) await hold(page);
    if (move) await send(cdp, 'touchMove', [{ x: 180, y: 450, id: 1 }]);
    await send(cdp, 'touchCancel', []);
    expect(names(await drain(page))).toEqual(seen);
    await expect(ringOf(page)).toBeHidden();
  }
  await send(cdp, 'touchStart', finger);
  await send(cdp, 'touchEnd', []);
  expect(names(await drain(page)).pop()).toBe('action.tap');
});

test('roda e pinça do trackpad aproximam, sem mexer na página', async ({ page }) => {
  await openBench(page);
  await page.mouse.move(300, 300);
  await page.mouse.wheel(0, -100);
  await page.mouse.wheel(0, -100);
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as BenchWindow).bench.calls.length))).toBe(3);
  // Uma rolagem só, por mais eventos que tenha.
  expect(await drain(page)).toEqual([['space.zoom', 1], ['action.move'], ['space.zoom', 1]]);
  await hold(page);
  await page.mouse.wheel(0, 50);
  await expect.poll(async () => (await page.evaluate(() => (window as unknown as BenchWindow).bench.calls.length))).toBe(2);
  expect(await drain(page)).toEqual([['space.zoom', -0.5], ['action.move']]);

  const pinch = await page.evaluate(() => {
    const event = new WheelEvent('wheel', { deltaY: -10, ctrlKey: true, cancelable: true, bubbles: true });
    document.querySelector('#world')!.dispatchEvent(event);
    return event.defaultPrevented;
  });
  expect(pinch).toBe(true);
  expect(sum(numbers(await drain(page), 'space.zoom'), 0)).toBeCloseTo(0.1 / Math.log(1.18), 5);
});

test('o traço usa os pontos que o navegador juntou num movimento só', async ({ page }) => {
  await openBench(page);
  await page.mouse.move(80, 300);
  await page.mouse.down();
  await hold(page);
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

  // Com o ponteiro parado, é a letra que chega. Ou a câmera, tanto faz.
  await page.mouse.move(100, 450);
  await expect.poll(() => cursor(page)).toBe('');
  await page.evaluate(() => (window as unknown as BenchWindow).bench.shift(-200, 30));
  await expect.poll(() => cursor(page)).toBe('grab');
  await page.evaluate(() => (window as unknown as BenchWindow).bench.shift(200, -30));
  await expect.poll(() => cursor(page)).toBe('');
  // Navegando, o cursor é outro.
  await page.mouse.down();
  await page.mouse.move(100, 300);
  expect(await cursor(page)).toBe('move');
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

  // Fora do mundo, ninguém sonda.
  await page.locator('#shell').hover();
  const idle = await page.evaluate(async () => {
    const { bench } = window as unknown as BenchWindow;
    await new Promise(requestAnimationFrame);
    const from = bench.picks;
    for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame);
    return bench.picks - from;
  });
  expect(idle).toBe(0);
});

test('teclado: Enter e Espaço passam por tudo, as setas escolhem, e o shell fica com o foco dele', async ({ page }) => {
  const errors = watchErrors(page);
  await openBench(page);
  await expect(page.locator('#world')).toBeFocused();
  await expect(page.getByRole('application', { name: /Arrow keys.*Enter or Space/ })).toBeVisible();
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

test('teclado: Shift e setas giram, mais e menos aproximam, Home volta', async ({ page }) => {
  await openBench(page);
  const press = async (key: string) => {
    await page.keyboard.press(key);
    const calls = await drain(page);
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(['action.move']);
    return calls[0];
  };
  // A câmera vai para o lado da seta: o contrário de puxar o mundo com o dedo.
  expect(await press('Shift+ArrowRight')).toEqual(['space.orbit', -0.08, 0]);
  await expect(ringOf(page)).toBeVisible();
  expect(await press('Shift+ArrowLeft')).toEqual(['space.orbit', 0.08, 0]);
  expect(await press('Shift+ArrowUp')).toEqual(['space.orbit', 0, 0.08]);
  expect(await press('Shift+ArrowDown')).toEqual(['space.orbit', 0, -0.08]);
  expect(await press('+')).toEqual(['space.zoom', 1]);
  expect(await press('=')).toEqual(['space.zoom', 1]);
  expect(await press('-')).toEqual(['space.zoom', -1]);
  expect(await press('Home')).toEqual(['space.recenter']);
  expect(await press('0')).toEqual(['space.recenter']);
  // Segurada, anda mais devagar por repetição e conta como uma ação.
  await page.keyboard.down('-');
  await page.keyboard.down('-');
  await page.keyboard.up('-');
  expect(await drain(page)).toEqual([['space.zoom', -1], ['action.move'], ['space.zoom', -0.25]]);
  // Ctrl e + continua sendo o zoom do navegador.
  await page.keyboard.press('Control+-');
  expect(await drain(page)).toEqual([]);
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

  test('só com Enter a palavra inteira se remonta', async ({ page }) => {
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

  test('a câmera gira, aproxima e volta com o mouse', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/dev/piece.html?seed=5&t=1');
    await page.waitForFunction(() => document.documentElement.dataset.ready);
    const camera = () => page.evaluate(() => window.__piece!.stage.camera.position.toArray());
    const home = await camera();
    const away = (from: number[], to: number[]) => Math.hypot(...from.map((n, i) => n - to[i]!));
    await page.mouse.move(350, 380);
    await page.mouse.down();
    await page.mouse.move(470, 400, { steps: 4 });
    await page.mouse.up();
    const turned = await camera();
    expect(away(home, turned)).toBeGreaterThan(20);
    await page.mouse.wheel(0, -300);
    await expect.poll(async () => away(turned, await camera())).toBeGreaterThan(5);
    await page.mouse.dblclick(350, 20);
    expect(away(home, await camera())).toBeLessThan(1e-6);
    expect(errors).toEqual([]);
  });

  test('no site, a letra vai com o dedo e fica onde foi solta', async ({ page }) => {
    const errors = watchErrors(page);
    await page.goto('/');
    await page.waitForFunction(() => window.__site);
    await drawGesture(page);
    await page.waitForFunction(() => window.__site?.world());
    // O foco sai da tela do gesto, que se apagou, e vem para o mundo.
    await expect(page.locator('#world')).toBeFocused();
    const start = await page.evaluate(async () => {
      const { stage, world, enter } = window.__site!;
      const spots = Array.from({ length: 16 }, (_, i) => ({ x: 0.1 + (0.8 * i) / 15, y: 0.5 }));
      const points = [{ x: 0.1, y: 0.5, t: 0 }, { x: 0.9, y: 0.5, t: 1 }];
      await enter({ points, length: 0.8, energy: 0.3, spots }, 5);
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
          // Um objeto na frente da letra ficaria com o arrasto: o teste é da letra.
          const free = letters.pick(x, y) >= 0 && world()!.objects.pick(x, y) < 0;
          if (free && document.elementFromPoint(x, y)?.id === 'world') return { x, y, i: letters.pick(x, y) };
        }
      }
      return null;
    });
    expect(start).not.toBeNull();
    const seen = () => page.evaluate(() => (window as unknown as { seen: string[] }).seen);
    const { x, y, i } = start!;
    const to = { x: x > 350 ? x - 120 : x + 120, y: y - 30 };
    /** Anda o tempo do mundo e devolve o meio da área da tela onde a letra responde. */
    const centre = (frames: number) =>
      page.evaluate(
        ({ i, frames }) => {
          const { stage, world } = window.__site!;
          const levels = { playing: false, bass: 0, mid: 0, high: 0, level: 0, beat: 0, bands: new Float32Array(16) };
          for (let n = 1; n <= frames; n++) {
            const frame = { dt: 1 / 30, time: n / 30, audio: levels };
            world()!.matter.update(frame);
            world()!.letters.update(frame);
          }
          stage.render();
          let [sx, sy, hits] = [0, 0, 0];
          for (let py = 0; py < innerHeight; py += 4) {
            for (let px = 0; px < innerWidth; px += 4) {
              if (world()!.letters.pick(px, py) !== i) continue;
              sx += px;
              sy += py;
              hits++;
            }
          }
          return hits ? { x: sx / hits, y: sy / hits } : null;
        },
        { i, frames },
      );
    const before = await centre(0);
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(to.x, to.y, { steps: 5 });
    await page.mouse.up();
    expect(await seen()).toEqual(['dragStart', 'dragEnd']);
    // A letra guarda a distância que tinha do dedo e chega aos poucos: vale o quanto ela andou, não o ponto do dedo.
    const after = await centre(90);
    expect(before).not.toBeNull();
    expect(after).not.toBeNull();
    const miss = Math.hypot(after!.x - before!.x - (to.x - x), after!.y - before!.y - (to.y - y));
    expect(miss).toBeLessThanOrEqual(48);
    expect(errors).toEqual([]);
  });
});
