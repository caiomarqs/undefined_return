// Tocar, arrastar e desenhar, iguais em todos os mundos: aqui só se usa o contrato, nada de uma peça específica.
import { Vector3 } from 'three';
import { copy } from '../copy/en';
import type { ActionKind, CreateActions, Draggable } from '../core/contract';

/** Até aqui, em pixels, o dedo está só tremendo. */
const STEADY = 8;
/** Mais que isto parado é hesitação: soltar não toca nada, e mover ainda arrasta ou desenha. */
const TAP_MS = 350;
/** Pontos do traço mais juntos que isto não acrescentam forma. */
const STROKE_GAP = 2;
/** Malha da procura do teclado. Cabe dentro da folga que as peças dão ao dedo, então não pula ninguém. */
const GRID = 32;
const FOLLOW_MS = 250;
const RING = 52;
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

interface Press {
  id: number;
  x: number;
  y: number;
  time: number;
  /** Letras ou objetos, se o dedo desceu sobre um. */
  held: Draggable | null;
  index: number;
  moving: boolean;
  /** Último ponto entregue às peças. */
  lastX: number;
  lastY: number;
}

export const createActions: CreateActions = ({ element, world, onAction }) => {
  const { matter, letters, law, objects, drawing } = world;
  const point = new Vector3();
  const listeners = new AbortController();
  const { signal } = listeners;

  let press: Press | null = null;
  let hover: Spot | null = null;
  let request = 0;

  const cast = (x: number, y: number): Vector3 => matter.raycast(x, y, point);

  const tap = (x: number, y: number, object: number) => {
    cast(x, y);
    matter.tap(point, 1);
    letters.tap(point);
    law.burst(point, 1);
    if (object >= 0) objects.tap(object);
    onAction('tap');
  };

  // --- uma vez por quadro ---

  const frame = () => {
    request = 0;
    if (press) {
      if (!press.moving || !press.held) return;
      // A câmera anda mesmo com o dedo parado, e a letra precisa continuar debaixo dele.
      press.held.dragTo(press.index, cast(press.lastX, press.lastY));
      wake();
    } else if (hover) {
      const { x, y } = hover;
      hover = null;
      element.style.cursor = letters.pick(x, y) >= 0 || objects.pick(x, y) >= 0 ? 'grab' : '';
    }
  };
  const wake = () => {
    request ||= requestAnimationFrame(frame);
  };

  // --- dedo e mouse ---

  /** Encerra o que estiver acontecendo, sem nunca virar toque. */
  const finish = (): ActionKind | null => {
    if (!press) return null;
    const { id, held, index, moving } = press;
    press = null;
    element.style.cursor = '';
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
    if (!moving) return null;
    if (held) held.dragEnd(index);
    else drawing.end();
    return held ? 'drag' : 'draw';
  };
  const interrupt = () => {
    const kind = finish();
    if (kind) onAction(kind);
  };

  const begin = (p: Press) => {
    p.moving = true;
    // Os dois partem de onde o dedo desceu: o traço não perde o começo, e a letra não fica 8 px para trás.
    if (!p.held) return drawing.begin(cast(p.x, p.y));
    p.held.dragStart(p.index);
    p.held.dragTo(p.index, cast(p.x, p.y));
    wake();
  };

  /** Fora da tela vale a borda: a coisa espera ali, à vista, e o traço não escapa para onde ninguém vê. */
  const follow = (p: Press, event: PointerEvent, last = false) => {
    const box = element.getBoundingClientRect();
    const steps = event.getCoalescedEvents?.() ?? [];
    // O próprio evento fecha a lista: nem todo navegador o repete no fim dela.
    for (const { clientX, clientY } of [...steps, event]) {
      if (!p.moving) {
        if (Math.hypot(clientX - p.x, clientY - p.y) <= STEADY) continue;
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
    if (press) {
      const other = event.pointerId !== press.id;
      interrupt();
      if (other) return;
    }
    // `isPrimary` é falso enquanto houver outro dedo na tela, mesmo que ele não esteja fazendo nada.
    if (event.target !== element || !event.isPrimary || event.button !== 0) return;
    const { clientX: x, clientY: y } = event;
    const { letter, object } = pickNearest(letters, objects, x, y);
    press = {
      id: event.pointerId,
      x,
      y,
      time: event.timeStamp,
      held: letter >= 0 ? letters : object >= 0 ? objects : null,
      index: Math.max(letter, object),
      moving: false,
      lastX: x,
      lastY: y,
    };
    hover = null;
    // Assim o fim chega aqui mesmo se a pessoa soltar fora da janela ou sobre um botão.
    element.setPointerCapture(event.pointerId);
    element.style.cursor = press.held ? 'grabbing' : '';
  };

  const up = (event: PointerEvent) => {
    if (event.pointerId !== press?.id) return;
    const { x, y, time, held, index } = press;
    follow(press, event, true);
    const kind = finish();
    if (event.pointerType !== 'touch') {
      hover = { x: event.clientX, y: event.clientY };
      wake();
    }
    if (kind) onAction(kind);
    else if (event.timeStamp - time < TAP_MS) tap(x, y, held === objects ? index : -1);
  };

  const move = (event: PointerEvent) => {
    if (!press) {
      if (event.target !== element || event.pointerType === 'touch') return;
      hover = { x: event.clientX, y: event.clientY };
      return wake();
    }
    if (event.pointerId !== press.id) return;
    if (event.buttons & 1) follow(press, event);
    // Soltou o esquerdo com outro botão ainda apertado: o navegador avisa como movimento.
    else if (event.button === 0) up(event);
    // Soltou onde o navegador não viu.
    else interrupt();
  };

  const lost = (event: PointerEvent) => {
    if (event.pointerId === press?.id) interrupt();
  };

  // --- teclado ---

  /** Marca na tela o que Enter ou Espaço vai tocar. */
  const ring = document.createElement('div');
  ring.setAttribute('aria-hidden', 'true');
  ring.hidden = true;
  ring.style.cssText = `position:fixed;left:${-RING / 2}px;top:${-RING / 2}px;width:${RING}px;height:${RING}px;
    box-sizing:border-box;border:1.5px solid #cfe6ff;border-radius:50%;box-shadow:0 0 0 1.5px rgb(1 25 51 / .55);pointer-events:none;`;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let target = -1;
  let following = 0;
  let marked: Spot = { x: 0, y: 0 };

  const targets = () => findTargets(world, element.getBoundingClientRect());

  const hideRing = () => {
    clearInterval(following);
    following = 0;
    ring.hidden = true;
  };
  const showRing = (found = targets()) => {
    if (!found.has(target)) target = nextTarget(found.keys(), target, 1);
    const spot = found.get(target);
    if (!spot) return hideRing();
    ring.style.transition = ring.hidden || calm.matches ? '' : `translate ${FOLLOW_MS}ms ease-out`;
    ring.style.translate = `${spot.x}px ${spot.y}px`;
    ring.hidden = false;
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

  const key = (event: KeyboardEvent) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const step = /^Arrow(Right|Down)$/.test(event.key) ? 1 : /^Arrow(Left|Up)$/.test(event.key) ? -1 : 0;
    if (!step && event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (press) return;
    const found = targets();
    if (step) {
      target = nextTarget(found.keys(), target < 0 && step < 0 ? 0 : target, step);
      return showRing(found);
    }
    // Sem `repeat`: a tecla que criou o mundo ainda pode estar apertada.
    if (event.repeat) return;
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
  element.addEventListener('contextmenu', (event) => press && event.preventDefault(), { signal });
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
      finish();
      cancelAnimationFrame(request);
      hideRing();
      ring.remove();
      for (const name of [...Object.keys(styles), 'cursor']) element.style.removeProperty(name);
      for (const name of ['tabindex', 'role', 'aria-label']) element.removeAttribute(name);
    },
  };
};
