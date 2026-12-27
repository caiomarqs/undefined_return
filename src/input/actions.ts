// Tocar, arrastar, navegar e desenhar, iguais em todos os mundos: aqui só se usa o contrato, nada de uma peça específica.
//
//   soltar logo, sem mover            toca
//   mover sobre letra ou objeto       arrasta
//   mover no vazio                    navega; com dois dedos, também aproxima
//   segurar no vazio e então mover    desenha
import { Vector3 } from 'three';
import { copy } from '../copy/en';
import type { ActionKind, CreateActions, Draggable } from '../core/contract';

/** Até aqui, em pixels, o dedo está só tremendo. */
const STEADY = 8;
/** Antes disto, soltar é tocar. Depois, no vazio, mover é desenhar. Um limite só: nunca vale por dois gestos. */
const HOLD_MS = 350;
/** Dois toques no vazio, juntos no tempo e no lugar, trazem a câmera de volta. */
const DOUBLE_MS = 300;
const DOUBLE_GAP = 40;
/** Pontos do traço mais juntos que isto não acrescentam forma. */
const STROKE_GAP = 2;
/** Malha da procura do teclado. Cabe dentro da folga que as peças dão ao dedo, então não pula ninguém. */
const GRID = 32;
const FOLLOW_MS = 250;
const RING = 52;
/** Maior que a ponta do dedo, senão ela esconde o sinal. */
const TOUCH_RING = 88;
/** Quanto a tela cresce num passo de `zoom`. Traduz a abertura dos dedos em passos. */
const ZOOM_STEP = Math.log(1.18);
/** Rolagem de um passo da roda, em pixels. */
const WHEEL_STEP = 100;
/** Pausa que separa uma rolagem da outra. */
const WHEEL_REST = 250;
/** Frações da altura da tela e passos de zoom por tecla, e por repetição dela segurada. */
const KEY_ORBIT = [0.08, 0.02] as const;
const KEY_ZOOM = [1, 0.25] as const;
/** Até onde a marca procura a coisa que ela segue. */
const NEARBY = 48;

type Pickable = Pick<Draggable, 'pick'>;
type Spot = { x: number; y: number };

const DIRECTIONS = Array.from({ length: 12 }, (_, i) => {
  const angle = (i / 12) * Math.PI * 2;
  return { x: Math.cos(angle), y: Math.sin(angle) };
});
/** Mais fundo que isto, o dedo já está em cima da coisa. */
const DEEP = 24;
const OUTER = 72;
const OUTER_STEP = 12;

/**
 * Sonda em volta do dedo, porque o `pick` não diz a distância.
 * `depth`: quanto o dedo pode andar para qualquer lado sem perder a coisa. Perto da borda dela é pouco.
 * `away`: distância até o meio da parte que responde.
 */
function feel(thing: Pickable, index: number, x: number, y: number): { depth: number; away: number } {
  let depth = DEEP;
  for (const d of DIRECTIONS) {
    if (thing.pick(x + d.x * depth, y + d.y * depth) >= 0) continue;
    // A borda está entre os dois. Só a menor importa, então cada direção procura abaixo da anterior.
    let inside = 0;
    while (depth - inside > 1) {
      const middle = (inside + depth) / 2;
      if (thing.pick(x + d.x * middle, y + d.y * middle) >= 0) inside = middle;
      else depth = middle;
    }
  }
  let sumX = 0;
  let sumY = 0;
  let sum = 0;
  for (let r = OUTER_STEP; r <= OUTER; r += OUTER_STEP) {
    for (const d of DIRECTIONS) {
      if (thing.pick(x + d.x * r, y + d.y * r) !== index) continue;
      // O anel de fora representa mais área.
      sumX += d.x * r * r;
      sumY += d.y * r * r;
      sum += r;
    }
  }
  return { depth, away: sum > 0 ? Math.hypot(sumX, sumY) / sum : 0 };
}

/** O que está sob o dedo. Entre letra e objeto, o de borda mais perto; com os dois sob o dedo, o de centro mais perto. */
export function pickNearest(letters: Pickable, objects: Pickable, x: number, y: number): { letter: number; object: number } {
  const letter = letters.pick(x, y);
  const object = objects.pick(x, y);
  if (letter < 0 || object < 0) return { letter, object };
  const a = feel(letters, letter, x, y);
  const b = feel(objects, object, x, y);
  const letterWins = Math.abs(a.depth - b.depth) < 2 ? a.away <= b.away : a.depth > b.depth;
  return letterWins ? { letter, object: -1 } : { letter: -1, object };
}

/** O meio de uma letra em cacos pode ser um vazio: vale o ponto que responde mais perto dele. */
function middleOf(hits: readonly Spot[]): Spot {
  const cx = hits.reduce((sum, p) => sum + p.x, 0) / hits.length;
  const cy = hits.reduce((sum, p) => sum + p.y, 0) / hits.length;
  const far = (p: Spot) => Math.hypot(p.x - cx, p.y - cy);
  return hits.reduce((best, p) => (far(p) < far(best) ? p : best));
}

/**
 * Tudo que o teclado pode tocar e onde está na tela. As letras usam o próprio índice, na ordem da palavra;
 * os objetos vêm depois, a partir de `letters.count`.
 */
export function findTargets(
  world: { letters: Pickable & { count: number }; objects: Pickable },
  box: { left: number; top: number; width: number; height: number },
): Map<number, Spot> {
  const hits = new Map<number, Spot[]>();
  const add = (id: number, x: number, y: number) => {
    const list = hits.get(id);
    if (list) list.push({ x, y });
    else hits.set(id, [{ x, y }]);
  };
  for (let y = box.top + GRID / 2; y < box.top + box.height; y += GRID) {
    for (let x = box.left + GRID / 2; x < box.left + box.width; x += GRID) {
      const letter = world.letters.pick(x, y);
      if (letter >= 0) add(letter, x, y);
      const object = world.objects.pick(x, y);
      if (object >= 0) add(world.letters.count + object, x, y);
    }
  }
  return new Map([...hits].map(([id, list]) => [id, middleOf(list)]));
}

/** O próximo da lista para um lado, dando a volta. `from` pode já não estar nela. */
export function nextTarget(ids: Iterable<number>, from: number, step: 1 | -1): number {
  const order = [...ids].sort((a, b) => (a - b) * step);
  return order.find((id) => (id - from) * step > 0) ?? order[0] ?? -1;
}

/** Um dedo que ainda vai virar alguma coisa, ou que já arrasta ou desenha. */
interface Press {
  id: number;
  touch: boolean;
  x: number;
  y: number;
  time: number;
  /** Letras ou objetos, se o dedo desceu sobre um. */
  held: Draggable | null;
  index: number;
  moving: boolean;
  /** Onde o dedo está. */
  nowX: number;
  nowY: number;
  /** Último ponto entregue às peças, sempre dentro da tela. */
  lastX: number;
  lastY: number;
}

/** Os dedos que estão navegando. Vale do primeiro que começou até o último que subir. */
interface Tour {
  points: Map<number, Spot>;
  travel: number;
}

/** Meio dos dedos e quanto estão abertos em volta dele. */
function shapeOf(points: ReadonlyMap<number, Spot>): { x: number; y: number; spread: number } {
  let [x, y, spread] = [0, 0, 0];
  for (const p of points.values()) {
    x += p.x / points.size;
    y += p.y / points.size;
  }
  for (const p of points.values()) spread += Math.hypot(p.x - x, p.y - y) / points.size;
  return { x, y, spread };
}

/** O `pinch` do Safari no Mac, que não existe nos tipos do TypeScript. */
interface SafariGesture extends Event {
  scale: number;
}

export const createActions: CreateActions = ({ element, world, onAction }) => {
  const { space, matter, letters, law, objects, drawing } = world;
  const point = new Vector3();
  const listeners = new AbortController();
  const { signal } = listeners;

  let press: Press | null = null;
  let tour: Tour | null = null;
  let holding = 0;
  let lastTap: (Spot & { time: number }) | null = null;
  let hover: Spot | null = null;
  let request = 0;

  const cast = (x: number, y: number): Vector3 => matter.raycast(x, y, point);

  const tap = (x: number, y: number, object: number, back = false) => {
    cast(x, y);
    matter.tap(point, 1);
    letters.tap(point);
    law.burst(point, 1);
    if (object >= 0) objects.tap(object);
    if (back) space.recenter();
    onAction('tap');
  };

  // --- uma vez por quadro ---

  // A câmera anda sozinha por inércia, e as coisas boiam: mesmo parado, o ponteiro passa a estar sobre outra coisa.
  const frame = () => {
    request = 0;
    if (press?.moving && press.held) {
      press.held.dragTo(press.index, cast(press.lastX, press.lastY));
      wake();
    } else if (hover && !press && !tour) {
      const { x, y } = hover;
      element.style.cursor = letters.pick(x, y) >= 0 || objects.pick(x, y) >= 0 ? 'grab' : '';
      wake();
    }
  };
  const wake = () => {
    request ||= requestAnimationFrame(frame);
  };

  // --- marca ---

  /** Um círculo só: o que o teclado vai tocar, ou onde o traço vai começar. */
  const ring = document.createElement('div');
  ring.setAttribute('aria-hidden', 'true');
  ring.hidden = true;
  ring.style.cssText = `position:fixed;left:0;top:0;box-sizing:border-box;border:1.5px solid #cfe6ff;
    border-radius:50%;box-shadow:0 0 0 1.5px rgb(1 25 51 / .55);pointer-events:none;`;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let following = 0;

  const hideRing = () => {
    clearInterval(following);
    following = 0;
    ring.hidden = true;
  };
  const placeRing = (x: number, y: number, size: number) => {
    ring.style.width = ring.style.height = `${size}px`;
    ring.style.margin = `${-size / 2}px`;
    ring.style.translate = `${x}px ${y}px`;
    ring.hidden = false;
  };

  // --- navegar ---

  const release = (id: number) => {
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
  };

  const steer = (id: number, x: number, y: number) => {
    if (!tour) return;
    const before = shapeOf(tour.points);
    tour.points.set(id, { x, y });
    const after = shapeOf(tour.points);
    const [dx, dy] = [after.x - before.x, after.y - before.y];
    const height = element.clientHeight || 1;
    if (dx || dy) space.orbit(dx / height, dy / height);
    // Dedos colados: a razão entre distâncias minúsculas daria saltos.
    if (Math.min(before.spread, after.spread) > 4 && after.spread !== before.spread) {
      space.zoom(Math.log(after.spread / before.spread) / ZOOM_STEP);
    }
    tour.travel += Math.hypot(dx, dy) + Math.abs(after.spread - before.spread);
  };

  /** Quem fica na tela continua navegando. A ação só acaba com o último. */
  const drop = (id: number) => {
    if (!tour?.points.delete(id)) return;
    release(id);
    if (tour.points.size) return;
    const { travel } = tour;
    tour = null;
    element.style.cursor = '';
    wake();
    if (travel > STEADY) onAction('move');
  };

  // --- dedo e mouse ---

  /** Encerra o toque, o arrasto ou o traço que estiver acontecendo, sem nunca virar toque. */
  const finish = (): ActionKind | null => {
    if (!press) return null;
    const { held, index, moving } = press;
    press = null;
    clearTimeout(holding);
    hideRing();
    element.style.cursor = '';
    wake();
    if (!moving) return null;
    if (held) held.dragEnd(index);
    else drawing.end();
    return held ? 'drag' : 'draw';
  };
  const interrupt = () => {
    if (tour) for (const id of [...tour.points.keys()]) drop(id);
    if (!press) return;
    release(press.id);
    const kind = finish();
    if (kind) onAction(kind);
  };

  /** Segurou no vazio: daqui em diante, mover desenha. A pessoa precisa saber disso antes de mover. */
  const arm = () => {
    if (!press || press.moving) return;
    const { x, y, touch } = press;
    placeRing(x, y, touch ? TOUCH_RING : RING / 2);
    ring.style.transition = '';
    // Fecha no ponto, sem surgir do transparente: num aparelho lento o sinal precisa estar lá já no primeiro quadro.
    if (!calm.matches) ring.animate([{ scale: 1.5 }, { scale: 1 }], { duration: 140, easing: 'ease-out' });
    element.style.cursor = 'crosshair';
    // Sem um toque anterior na página, o navegador recusa e reclama no console.
    if (touch && navigator.userActivation?.hasBeenActive) navigator.vibrate?.(12);
  };

  const begin = (p: Press) => {
    p.moving = true;
    clearTimeout(holding);
    hideRing();
    // Os dois partem de onde o dedo desceu: o traço não perde o começo, e a letra não fica 8 px para trás.
    if (!p.held) {
      element.style.cursor = 'crosshair';
      drawing.begin(cast(p.x, p.y));
      return;
    }
    p.held.dragStart(p.index);
    p.held.dragTo(p.index, cast(p.x, p.y));
    wake();
  };

  /** Fora da tela vale a borda: a coisa espera ali, à vista, e o traço não escapa para onde ninguém vê. */
  const follow = (p: Press, event: PointerEvent, last = false) => {
    const box = element.getBoundingClientRect();
    const steps = event.getCoalescedEvents?.() ?? [];
    p.nowX = event.clientX;
    p.nowY = event.clientY;
    // O próprio evento fecha a lista: nem todo navegador o repete no fim dela.
    for (const { clientX, clientY, timeStamp } of [...steps, event]) {
      if (!p.moving) {
        if (Math.hypot(clientX - p.x, clientY - p.y) <= STEADY) continue;
        // Pela hora do gesto, não pela do temporizador: com a página lenta, os dois chegam fora de ordem.
        if (!p.held && timeStamp - p.time < HOLD_MS) {
          finish();
          tour = { points: new Map([[p.id, { x: p.x, y: p.y }]]), travel: 0 };
          element.style.cursor = 'move';
          steer(p.id, event.clientX, event.clientY);
          return;
        }
        begin(p);
      }
      const x = Math.min(box.right, Math.max(box.left, clientX));
      const y = Math.min(box.bottom, Math.max(box.top, clientY));
      const moved = Math.hypot(x - p.lastX, y - p.lastY);
      if (!p.held && (moved === 0 || (moved < STROKE_GAP && !last))) continue;
      p.lastX = x;
      p.lastY = y;
      if (!p.held) drawing.extend(cast(x, y));
    }
    if (p.moving && p.held) p.held.dragTo(p.index, cast(p.lastX, p.lastY));
  };

  const down = (event: PointerEvent) => {
    hideRing();
    const { pointerId: id, clientX: x, clientY: y } = event;
    const touch = event.pointerType === 'touch';
    // O mesmo ponteiro descendo de novo: o navegador não viu o fim da vez anterior.
    if (id === press?.id || tour?.points.has(id)) interrupt();
    if (event.target !== element || event.button !== 0) return;

    // Outro dedo: larga o que o primeiro fazia, e os dois passam a navegar. Caneta e mouse ignoram a mão apoiada.
    if (press || tour) {
      if (!touch || press?.touch === false) return;
      const first = press;
      const kind = finish();
      if (first) tour = { points: new Map([[first.id, { x: first.nowX, y: first.nowY }]]), travel: 0 };
      tour?.points.set(id, { x, y });
      element.setPointerCapture(id);
      if (kind) onAction(kind);
      return;
    }
    // Falso enquanto houver outro dedo na tela, mesmo num botão ou sobrando da tela do gesto.
    if (!event.isPrimary) return;

    const { letter, object } = pickNearest(letters, objects, x, y);
    const held = letter >= 0 ? letters : object >= 0 ? objects : null;
    press = {
      id,
      touch,
      x,
      y,
      time: event.timeStamp,
      held,
      index: Math.max(letter, object),
      moving: false,
      nowX: x,
      nowY: y,
      lastX: x,
      lastY: y,
    };
    if (!held) holding = window.setTimeout(arm, HOLD_MS - (performance.now() - event.timeStamp));
    // Assim o fim chega aqui mesmo se a pessoa soltar fora da janela ou sobre um botão.
    element.setPointerCapture(id);
    element.style.cursor = held ? 'grabbing' : '';
  };

  const up = (event: PointerEvent) => {
    const { pointerId: id, clientX, clientY, timeStamp } = event;
    const p = press;
    if (p?.id !== id && !tour?.points.has(id)) return;
    if (event.pointerType !== 'touch') {
      hover = { x: clientX, y: clientY };
      wake();
    }
    if (p?.id === id) follow(p, event, true);
    else steer(id, clientX, clientY);
    // O último trecho pode ter acabado de virar navegação.
    if (tour) return drop(id);
    if (!p) return;
    const kind = finish();
    if (kind) return onAction(kind);
    if (timeStamp - p.time >= HOLD_MS) return;

    const { x, y, held, index, time } = p;
    const again = !!lastTap && !held && time - lastTap.time < DOUBLE_MS && Math.hypot(x - lastTap.x, y - lastTap.y) < DOUBLE_GAP;
    lastTap = held || again ? null : { x, y, time: timeStamp };
    tap(x, y, held === objects ? index : -1, again);
  };

  const move = (event: PointerEvent) => {
    const { pointerId: id, clientX: x, clientY: y } = event;
    const mine = id === press?.id;
    if (mine || tour?.points.has(id)) {
      if (event.buttons & 1) {
        if (mine) follow(press!, event);
        else steer(id, x, y);
      }
      // Soltou o esquerdo com outro botão ainda apertado: o navegador avisa como movimento.
      else if (event.button === 0) up(event);
      // Soltou onde o navegador não viu.
      else interrupt();
    } else if (event.target === element && event.pointerType !== 'touch') {
      hover = { x, y };
      wake();
    }
  };

  const lost = (event: PointerEvent) => {
    if (event.pointerId === press?.id) interrupt();
    else drop(event.pointerId);
  };

  // --- roda e trackpad ---

  let lastWheel = -Infinity;
  const nearer = (amount: number, time: number) => {
    if (!amount) return;
    space.zoom(Math.min(2, Math.max(-2, amount)));
    const fresh = time - lastWheel > WHEEL_REST;
    lastWheel = time;
    if (fresh) onAction('move');
  };
  const wheel = (event: WheelEvent) => {
    event.preventDefault();
    const unit = [1, 33, element.clientHeight][event.deltaMode] ?? 1;
    // A pinça do trackpad chega como roda com Ctrl, em centésimos de escala.
    nearer(-event.deltaY * unit * (event.ctrlKey ? 0.01 / ZOOM_STEP : 1 / WHEEL_STEP), event.timeStamp);
  };
  let safariScale = 1;
  const pinch = (event: Event) => {
    event.preventDefault();
    const { scale, timeStamp, type } = event as SafariGesture;
    // No iPhone o mesmo evento acompanha os dedos, que já foram tratados.
    if (type !== 'gesturestart' && !press && !tour) nearer(Math.log(scale / safariScale) / ZOOM_STEP, timeStamp);
    safariScale = type === 'gesturestart' ? 1 : scale;
  };

  // --- teclado ---

  let target = -1;
  let marked: Spot = { x: 0, y: 0 };

  const targets = () => findTargets(world, element.getBoundingClientRect());

  const showRing = (found = targets()) => {
    if (!found.has(target)) target = nextTarget(found.keys(), target, 1);
    const spot = found.get(target);
    if (!spot) return hideRing();
    ring.style.transition = ring.hidden || calm.matches ? '' : `translate ${FOLLOW_MS}ms ease-out`;
    placeRing(spot.x, spot.y, RING);
    marked = spot;
    following ||= window.setInterval(chase, FOLLOW_MS);
  };
  /** As coisas boiam e a câmera anda: a marca vai atrás, olhando só em volta dela, porque a tela toda custa caro. */
  const chase = () => {
    const [thing, index] = target < letters.count ? [letters, target] : [objects, target - letters.count];
    const hits: Spot[] = [];
    for (let dy = -NEARBY; dy <= NEARBY; dy += NEARBY / 4) {
      for (let dx = -NEARBY; dx <= NEARBY; dx += NEARBY / 4) {
        if (thing.pick(marked.x + dx, marked.y + dy) === index) hits.push({ x: marked.x + dx, y: marked.y + dy });
      }
    }
    showRing(hits.length ? new Map([[target, middleOf(hits)]]) : targets());
  };

  /** A câmera vai para o lado da seta, que é o contrário de puxar o mundo com o dedo. */
  const cameraKey = (name: string, shift: boolean, pace: 0 | 1): (() => void) | null => {
    const [turn, near] = [KEY_ORBIT[pace], KEY_ZOOM[pace]];
    if (shift && name === 'ArrowRight') return () => space.orbit(-turn, 0);
    if (shift && name === 'ArrowLeft') return () => space.orbit(turn, 0);
    if (shift && name === 'ArrowUp') return () => space.orbit(0, turn);
    if (shift && name === 'ArrowDown') return () => space.orbit(0, -turn);
    if (name === '+' || name === '=') return () => space.zoom(near);
    if (name === '-' || name === '_') return () => space.zoom(-near);
    if (name === '0' || name === 'Home') return () => space.recenter();
    return null;
  };

  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const { key: name, repeat } = event;
    const step = /^Arrow(Right|Down)$/.test(name) ? 1 : /^Arrow(Left|Up)$/.test(name) ? -1 : 0;
    const camera = cameraKey(name, event.shiftKey, repeat ? 1 : 0);
    if (!camera && !step && name !== 'Enter' && name !== ' ') return;
    event.preventDefault();
    if (press || tour) return;
    if (camera) {
      camera();
      if (ring.hidden) showRing();
      if (!repeat) onAction('move');
      return;
    }
    const found = targets();
    if (step) {
      target = nextTarget(found.keys(), target < 0 && step < 0 ? 0 : target, step);
      return showRing(found);
    }
    // Sem `repeat`: a tecla que criou o mundo ainda pode estar apertada.
    if (repeat) return;
    if (!found.has(target)) target = nextTarget(found.keys(), target, 1);
    const box = element.getBoundingClientRect();
    const spot = found.get(target) ?? { x: box.left + box.width / 2, y: box.top + box.height * 0.65 };
    const object = target - letters.count;
    // Já deixa marcado o próximo: só com Enter dá para passar por todas as letras.
    target = nextTarget(found.keys(), target, 1);
    showRing(found);
    tap(spot.x, spot.y, object);
  };

  element.tabIndex = 0;
  // `application` faz o leitor de tela entregar as setas ao mundo.
  element.setAttribute('role', 'application');
  element.setAttribute('aria-label', copy.actions.world);
  const styles = {
    'touch-action': 'none',
    'user-select': 'none',
    '-webkit-user-select': 'none',
    '-webkit-touch-callout': 'none',
    '-webkit-tap-highlight-color': 'transparent',
    outline: 'none', // quem mostra o foco é a marca
  };
  for (const [name, value] of Object.entries(styles)) element.style.setProperty(name, value);
  element.after(ring);

  // Só quando o foco não é de ninguém, ou ficou na tela do gesto, que acabou de se apagar.
  const focused = document.activeElement;
  if (!focused || focused === document.body || focused.closest('[inert]')) element.focus({ preventScroll: true });

  window.addEventListener('pointerdown', down, { signal, capture: true });
  window.addEventListener('pointermove', move, { signal });
  window.addEventListener('pointerup', up, { signal });
  window.addEventListener('pointercancel', lost, { signal });
  element.addEventListener('lostpointercapture', lost, { signal });
  window.addEventListener('blur', interrupt, { signal });
  // Segurar o dedo abriria o menu. O botão direito do mouse continua abrindo.
  element.addEventListener('contextmenu', (event) => (press || tour) && event.preventDefault(), { signal });
  element.addEventListener('pointerleave', () => (hover = null), { signal });
  element.addEventListener('wheel', wheel, { signal, passive: false });
  for (const type of ['gesturestart', 'gesturechange']) element.addEventListener(type, pinch, { signal, passive: false });
  element.addEventListener('keydown', key, { signal });
  // Uma tecla que sobe aqui é de quem chegou pelo teclado, com Tab ou criando o mundo com Enter.
  element.addEventListener(
    'keyup',
    ({ key: name }) => ring.hidden && !press && ['Tab', 'Enter', ' '].includes(name) && showRing(),
    { signal },
  );
  element.addEventListener('blur', hideRing, { signal });

  return {
    dispose() {
      listeners.abort();
      if (press) release(press.id);
      finish();
      if (tour) for (const id of tour.points.keys()) release(id);
      tour = null;
      cancelAnimationFrame(request);
      hideRing();
      ring.remove();
      for (const name of [...Object.keys(styles), 'cursor']) element.style.removeProperty(name);
      for (const name of ['tabindex', 'role', 'aria-label']) element.removeAttribute(name);
    },
  };
};
