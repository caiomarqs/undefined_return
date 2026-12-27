// A primeira tela. O gesto é o argumento que falta em `undefined_return()`: uma luz espera dentro
// dos parênteses, a pessoa pinta com ela e o mundo se abre ao longo do traço.
import type { CreateGestureScreen, GesturePoint, ReadGesture, Rng } from '../core/contract';
import { WORD } from '../core/contract';
import { copy } from '../copy/en';
import { createRandom } from '../core/random';

// ---------------------------------------------------------------------------------------------
// Leitura do traço. Todas as medidas em diagonais da tela, para valer igual no celular e no monitor.

interface Viewport {
  width: number;
  height: number;
}

/** Menor que isto é um toque com a mão tremida, não um desenho. */
const TAP_SIZE = 0.04;
/** Detalhe mínimo guardado do traço. */
const DETAIL = 0.003;
/** Passo da medida de energia: maior que o tremor da mão e que o intervalo de um mouse rápido. */
const STRIDE = 0.015;
/** Curva menor que isto, em radianos, é tremor. */
const WOBBLE = 0.5;
/** Um passo não conta mais tempo que isto: segurar parado não deixa o gesto calmo. */
const PAUSE = 0.15;
const MAX_POINTS = 256;

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
const ease = (k: number) => k * k * (3 - 2 * k);
const gap = (a: GesturePoint, b: GesturePoint) => Math.hypot(b.x - a.x, b.y - a.y);

/** Traço de quem só tocou: uma onda larga na tela deitada, um S na tela em pé. */
export function defaultStroke({ width, height }: Viewport): GesturePoint[] {
  const upright = height > width;
  return Array.from({ length: 64 }, (_, i) => {
    const k = i / 63;
    const t = k * 1.8;
    if (upright) return { x: 0.5 - 0.4 * Math.cos(k * Math.PI * 3), y: 0.3 + 0.4 * k, t };
    return { x: 0.07 + 0.86 * k, y: 0.55 - 0.05 * k + (0.1 + 0.07 * k) * Math.sin(k * Math.PI * 2.3 + 0.3), t };
  });
}

/** Tira pontos a menos de `step` do último guardado. Início e fim ficam. */
function thin(path: readonly GesturePoint[], step: number): GesturePoint[] {
  const kept = path.slice(0, 1);
  for (const point of path) {
    if (gap(kept[kept.length - 1]!, point) >= step) kept.push(point);
  }
  const last = path[path.length - 1];
  if (last && kept[kept.length - 1] !== last) kept.push(last);
  return kept;
}

function lengthOf(path: readonly GesturePoint[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) total += gap(path[i - 1]!, path[i]!);
  return total;
}

/** `count` pontos à mesma distância um do outro ao longo do caminho. */
function spread(path: readonly GesturePoint[], count: number): GesturePoint[] {
  const total = lengthOf(path);
  let i = 1;
  let before = 0;
  return Array.from({ length: count }, (_, n) => {
    const target = (total * n) / (count - 1);
    while (i < path.length - 1 && before + gap(path[i - 1]!, path[i]!) < target) {
      before += gap(path[i - 1]!, path[i]!);
      i++;
    }
    const a = path[i - 1]!;
    const b = path[i] ?? a;
    const size = gap(a, b);
    const k = size > 0 ? clamp01((target - before) / size) : 0;
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k, t: a.t + (b.t - a.t) * k };
  });
}

/** Velocidade mais curvas por segundo, medidas só enquanto a mão anda. */
function energyOf(path: readonly GesturePoint[]): number {
  const steps = thin(path, STRIDE);
  let time = 0;
  let turned = 0;
  let heading = 0;
  let settled = 0;
  for (let i = 1; i < steps.length; i++) {
    const a = steps[i - 1]!;
    const b = steps[i]!;
    time += Math.min(PAUSE, Math.max(1e-3, b.t - a.t));
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    if (i === 1) heading = settled = angle;
    // Direção contínua, sem o salto de volta em ±180°.
    heading += Math.atan2(Math.sin(angle - heading), Math.cos(angle - heading));
    // Folga de WOBBLE para os dois lados: o vaivém do tremor não soma, uma curva de verdade soma.
    const moved = Math.max(0, Math.abs(heading - settled) - WOBBLE) * Math.sign(heading - settled);
    settled += moved;
    turned += Math.abs(moved);
  }
  if (time === 0) return 0;
  return clamp01(1 - Math.exp(-0.45 * (lengthOf(steps) / time) - 0.07 * (turned / time)));
}

/** Também vale para traço nenhum, que é o caso do teclado. */
function isTap(points: readonly GesturePoint[], { width, height }: Viewport): boolean {
  let [x0, x1, y0, y1] = [1, 0, 1, 0];
  for (const { x, y } of points) {
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (x1 < x0) return true;
  return Math.hypot((x1 - x0) * width, (y1 - y0) * height) <= TAP_SIZE * Math.hypot(width, height);
}

export const readGesture: ReadGesture = (points, viewport) => {
  const width = Math.max(1, viewport.width);
  const height = Math.max(1, viewport.height);
  const diagonal = Math.hypot(width, height);
  const back = ({ x, y }: GesturePoint) => ({
    x: clamp01((x * diagonal) / width),
    y: clamp01((y * diagonal) / height),
  });

  const inside = points
    .filter((p) => Number.isFinite(p.x + p.y + p.t))
    .map(({ x, y, t }) => ({ x: clamp01(x), y: clamp01(y), t }));
  const source = isTap(inside, viewport) ? defaultStroke(viewport) : inside;
  const start = source[0]!.t;
  let t = 0;
  const path = source.map((p) => {
    t = Math.max(t, p.t - start);
    return { x: (p.x * width) / diagonal, y: (p.y * height) / diagonal, t };
  });

  const line = thin(path, DETAIL);
  const kept = line.length > MAX_POINTS ? spread(line, MAX_POINTS) : line;
  return {
    points: kept.map((p) => ({ ...back(p), t: p.t })),
    length: clamp01(lengthOf(line)),
    energy: energyOf(path),
    spots: spread(line, WORD.length).map(back),
  };
};

// ---------------------------------------------------------------------------------------------
// Tela

type Rgb = readonly [number, number, number];
const BLUE: Rgb = [0x02, 0x3e, 0x7d];
const LETTER: Rgb = [0x35, 0x97, 0xff];
const LIGHT: Rgb = [0x85, 0xc0, 0xff];
const WHITE: Rgb = [0xcf, 0xe6, 0xff];

const mix = (a: Rgb, b: Rgb, k: number) => a.map((n, i) => Math.round(n + (b[i]! - n) * k)).join(' ');
/** Do azul do fundo ao quase branco. Cor opaca, porque somar luz no canvas puxaria para o ciano. */
const RAMP = Array.from({ length: 61 }, (_, i) => {
  if (i < 20) return `rgb(${mix(BLUE, LETTER, i / 20)})`;
  if (i < 40) return `rgb(${mix(LETTER, LIGHT, (i - 20) / 20)})`;
  return `rgb(${mix(LIGHT, WHITE, (i - 40) / 20)})`;
});
const heatColor = (heat: number) => RAMP[Math.round(clamp01(heat) * 60)]!;

/** Pontos do traço na tela. Um rabisco sem fim perde detalhe em vez de ficar pesado. */
const MAX_NODES = 1200;
const NODE_GAP = 3;
const MAX_CHUNKS = 200;
const STRANDS = 3;
const GLOW_GAP = 14;
const MAX_GLOWS = 320;
const MOTES = 140;
/** O véu é só um degradê macio, então pode ser desenhado bem pequeno. */
const VEIL_SCALE = 1 / 8;
const IDLE_BEFORE_GHOST = 3;
const GHOST_TIME = 3.2;
const GHOST_REST = 4;

const CSS = `
.gesture-screen { position: fixed; inset: 0; overflow: hidden; outline: none; cursor: none;
  font-family: Inter, sans-serif; touch-action: none; overscroll-behavior: none;
  user-select: none; -webkit-user-select: none; -webkit-touch-callout: none; -webkit-tap-highlight-color: transparent; }
.gesture-screen[hidden] { display: none; }
.gesture-screen canvas { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; }
.gesture-call { position: absolute; left: 50%; top: 50%; translate: -50% -50%; width: max-content; max-width: calc(100vw - 7rem);
  padding: 1.25rem clamp(.75rem, 2vw, 1.5rem); text-align: center; pointer-events: none; border-radius: 2px; }
.gesture-call p { margin: 0; transition: opacity .5s ease; }
.gesture-title { color: #3597ff; font-size: clamp(1.25rem, min(6.6vw, 1rem + 3vw), 3.75rem); font-weight: 300; letter-spacing: -.045em; line-height: 1.15; white-space: nowrap; }
.gesture-title i { display: inline-block; width: .56em; height: .62em; }
.gesture-hint { color: #85c0ff; font-size: .8125rem; line-height: 1.5; padding-top: .75rem; }
.gesture-keys { display: none; }
.gesture-screen[data-keys]:focus .gesture-call { outline: 1px solid #85c0ff; }
.gesture-screen[data-keys]:focus .gesture-keys { display: inline; }
.gesture-screen[data-state=drawing] .gesture-title { opacity: .3; }
.gesture-screen[data-state=drawing] .gesture-hint { opacity: 0; }
.gesture-screen[data-state=leaving] { pointer-events: none; }
.gesture-screen[data-state=leaving] p { opacity: 0; transition-duration: .2s; }
@media (max-height: 520px) { .gesture-call { top: calc((100% - 10rem) / 2); padding: .5rem 1rem; } }
@media (prefers-reduced-motion: reduce) { .gesture-call p { transition: none; } }
`;

interface Dab {
  /** 0 a 1 na tela, para o traço acompanhar se ela girar. */
  x: number;
  y: number;
  t: number;
  born: number;
  /** Distância em pixels desde o começo. */
  along: number;
  width: number;
  /** Quanto os fios se afastam aqui. */
  loose: number;
}

interface Mote {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  span: number;
  size: number;
}

function brush(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('Canvas 2D indisponível');
  return pen;
}

/** Mancha macia numa cor só, para carimbar luz sem usar blur. */
function softSpot(color: Rgb): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const pen = brush(canvas);
  const fade = pen.createRadialGradient(64, 64, 0, 64, 64, 64);
  for (let i = 0; i <= 8; i++) fade.addColorStop(i / 8, `rgb(${color.join(' ')} / ${(1 - ease(i / 8)) ** 1.6})`);
  pen.fillStyle = fade;
  pen.fillRect(0, 0, 128, 128);
  return canvas;
}

function buildDom(element: HTMLElement) {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.append(style);

  const veil = document.createElement('canvas');
  const ink = document.createElement('canvas');
  const call = document.createElement('div');
  const title = document.createElement('p');
  const hint = document.createElement('p');
  const slot = document.createElement('i');
  const keys = document.createElement('b');
  call.className = 'gesture-call';
  title.className = 'gesture-title';
  hint.className = 'gesture-hint';
  keys.className = 'gesture-keys';
  keys.style.fontWeight = 'inherit';
  // O espaço da luz fica entre os parênteses, sem mudar o texto.
  title.append(copy.gesture.title.slice(0, -1), slot, copy.gesture.title.slice(-1));
  keys.textContent = copy.gesture.keys;
  hint.append(copy.gesture.hint, keys);
  call.append(title, hint);
  element.replaceChildren(veil, ink, call);
  element.classList.add('gesture-screen');
  element.tabIndex = 0;
  element.setAttribute('role', 'button');
  element.setAttribute('aria-label', `${copy.gesture.title} ${copy.gesture.hint}${copy.gesture.keys}`);

  return {
    veil,
    ink,
    slot,
    remove() {
      style.remove();
      element.replaceChildren();
      element.classList.remove('gesture-screen');
      for (const name of ['tabindex', 'role', 'aria-label', 'data-state', 'data-keys', 'inert']) {
        element.removeAttribute(name);
      }
      element.hidden = true;
    },
  };
}

export const createGestureScreen: CreateGestureScreen = ({ element, onComplete }) => {
  const dom = buildDom(element);
  const pen = brush(dom.ink);
  const veil = brush(dom.veil);
  const glow = softSpot(LETTER);
  const shine = softSpot(WHITE);
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  // Acaso só do enfeite. A semente do mundo nasce no `main`.
  const rng: Rng = createRandom(16).fork('gesture');

  let state: 'rest' | 'drawing' | 'leaving' | 'gone' = 'rest';
  let width = 1;
  let height = 1;
  let clock = 0;
  let lastFrame = 0;
  let request = 0;

  let nodes: Dab[] = [];
  let spots: { x: number; y: number }[] = [];
  /** Força do traço na tela: cai a 0 quando ele é cancelado ou quando o mundo abre. */
  let ink = 0;
  /** Quem só tocou vê o traço padrão ser riscado na saída. */
  let tapped = false;
  let leftAt = 0;
  /** Parado, o véu não precisa ser redesenhado a cada quadro. */
  let veilAlpha = 0;
  let pressedAt = 0;
  let quietSince = 0;
  let ghost: GesturePoint[] = [];

  let active: number | null = null;
  let strokeStart = 0;
  let hover: { x: number; y: number } | null = null;
  const lamp = { x: 0, y: 0, placed: false };
  const px = new Float32Array(MAX_NODES);
  const py = new Float32Array(MAX_NODES);
  const motes: Mote[] = Array.from({ length: MOTES }, () => ({ x: 0, y: 0, vx: 0, vy: 0, life: 0, span: 1, size: 1 }));
  let nextMote = 0;
  let moteStrength = 1;

  const setState = (next: typeof state) => {
    state = next;
    element.dataset.state = next;
  };

  const resize = () => {
    width = Math.max(1, window.innerWidth);
    height = Math.max(1, window.innerHeight);
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    dom.ink.width = Math.round(width * ratio);
    dom.ink.height = Math.round(height * ratio);
    pen.setTransform(dom.ink.width / width, 0, 0, dom.ink.height / height, 0, 0);
    dom.veil.width = Math.ceil(width * VEIL_SCALE);
    dom.veil.height = Math.ceil(height * VEIL_SCALE);
    veilAlpha = 0;
    ghost = spread(defaultStroke({ width, height }), 128);
    paint(0);
  };

  // --- desenho ---

  const stamp = (sprite: HTMLCanvasElement, x: number, y: number, radius: number, alpha: number) => {
    if (alpha <= 0.003) return;
    pen.globalAlpha = Math.min(1, alpha);
    pen.drawImage(sprite, x - radius, y - radius, radius * 2, radius * 2);
  };

  const dot = (x: number, y: number, radius: number, heat: number, alpha = 1) => {
    if (alpha <= 0.003 || radius <= 0) return;
    pen.globalAlpha = Math.min(1, alpha);
    pen.fillStyle = heatColor(heat);
    pen.beginPath();
    pen.arc(x, y, radius, 0, Math.PI * 2);
    pen.fill();
  };

  /** Fagulha que se solta e sobe: a mesma gravidade ao contrário do mundo que vem. */
  const shed = (x: number, y: number, push: number) => {
    const mote = motes[nextMote]!;
    nextMote = (nextMote + 1) % MOTES;
    mote.x = x + rng.range(-3, 3);
    mote.y = y + rng.range(-3, 3);
    mote.vx = rng.range(-14, 14) * (1 + push);
    mote.vy = -rng.range(12, 46) * (1 + push * 0.6);
    mote.span = mote.life = rng.range(0.7, 1.9);
    mote.size = rng.range(0.6, 1.7);
  };

  const paintMotes = (dt: number, strength: number) => {
    for (const mote of motes) {
      if (mote.life <= 0) continue;
      mote.life -= dt;
      mote.vx *= 1 - Math.min(1, dt * 1.6);
      mote.vy -= 26 * dt;
      mote.x += mote.vx * dt;
      mote.y += mote.vy * dt;
      const k = clamp01(mote.life / mote.span);
      dot(mote.x, mote.y, mote.size, 0.35 + 0.65 * k, Math.min(1, k * 1.6) * strength);
    }
  };

  /** Um fio do traço, de `from` a `to`, passando macio pelos pontos já postos em `px` e `py`. */
  const thread = (from: number, to: number, last: number) => {
    pen.beginPath();
    if (from === 0) pen.moveTo(px[0]!, py[0]!);
    else pen.moveTo((px[from - 1]! + px[from]!) / 2, (py[from - 1]! + py[from]!) / 2);
    for (let i = from; i < to; i++) {
      pen.quadraticCurveTo(px[i]!, py[i]!, (px[i]! + px[i + 1]!) / 2, (py[i]! + py[i + 1]!) / 2);
    }
    if (to === last) pen.lineTo(px[last]!, py[last]!);
    pen.stroke();
  };

  /** `shown` de 0 a 1 é quanto do traço já foi riscado. */
  const paintStroke = (shown: number, strength: number) => {
    const last = Math.floor((nodes.length - 1) * shown);
    if (last < 1 || strength <= 0) return;
    const still = calm.matches;
    const flow = still ? 0 : clock;
    const chunk = Math.ceil(last / MAX_CHUNKS);
    pen.lineCap = 'round';
    pen.lineJoin = 'round';

    // Fios que nascem juntos na ponta e se separam com a idade, mais longe onde a mão foi rápida.
    for (let strand = STRANDS; strand >= 0; strand--) {
      for (let i = 0; i <= last; i++) {
        const node = nodes[i]!;
        const near = nodes[Math.max(0, i - 2)]!;
        const far = nodes[Math.min(last, i + 2)]!;
        const dx = (far.x - near.x) * width;
        const dy = (far.y - near.y) * height;
        const size = Math.hypot(dx, dy) || 1;
        const age = still ? 1 : ease(clamp01((clock - node.born) / 1.6));
        const ends = Math.min(1, i / 14, (last - i) / 14);
        const reach = strand === 0 ? 2.5 : node.loose * ends;
        const off = age * reach * Math.sin(node.along * 0.011 * (1 + strand * 0.23) + strand * 2.4 + flow * (0.5 + strand * 0.17));
        px[i] = node.x * width - (dy / size) * off;
        py[i] = node.y * height + (dx / size) * off;
      }
      if (strand > 0) {
        const run = Math.max(12, chunk * 4);
        pen.globalAlpha = 0.75 * strength;
        pen.lineWidth = 0.9;
        for (let a = 0; a < last; a += run) {
          const b = Math.min(a + run, last);
          pen.strokeStyle = heatColor(0.26 + 0.5 * Math.exp(-(clock - nodes[a]!.born) / 0.8) + 0.06 * Math.sin(a * 0.05 - flow * 2 + strand));
          thread(a, b, last);
        }
      }
    }

    const heatAt = (i: number) => {
      const breath = still ? 0 : 0.08 * Math.sin(clock * 1.7 - nodes[i]!.along * 0.012);
      return breath + 0.6 * Math.exp(-(clock - nodes[i]!.born) / 0.5);
    };
    const taperAt = (i: number) => Math.min(1, (i + 2) / 16, (last - i + 4) / 10) * (0.35 + 0.65 * strength);

    // Halo a passos iguais, também entre pontos distantes: senão um traço rápido vira contas.
    const step = Math.max(GLOW_GAP, (nodes[last]!.along - nodes[0]!.along) / MAX_GLOWS);
    let next = nodes[0]!.along;
    for (let i = 0; i < last; i++) {
      const node = nodes[i]!;
      const span = nodes[i + 1]!.along - node.along;
      const alpha = strength * (0.06 + 0.026 * node.width) * (0.8 + heatAt(i));
      for (; next < node.along + span; next += step) {
        const k = (next - node.along) / span;
        const x = px[i]! + (px[i + 1]! - px[i]!) * k;
        const y = py[i]! + (py[i + 1]! - py[i]!) * k;
        stamp(glow, x, y, Math.max(step * 1.4, 14 + node.width * 5), alpha);
      }
    }
    // Corpo azul e, dentro dele, um fio quase branco: a luz mais forte onde a mão demorou.
    for (const core of [false, true]) {
      for (let a = 0; a < last; a += chunk) {
        const w = nodes[a]!.width * taperAt(a);
        pen.globalAlpha = Math.min(1, strength);
        pen.strokeStyle = heatColor(core ? 0.72 + heatAt(a) : 0.33 + heatAt(a) * 0.7);
        pen.lineWidth = Math.max(0.4, core ? w * 0.3 : w);
        thread(a, Math.min(a + chunk, last), last);
      }
    }
  };

  /** Depois de um tempo sem ninguém desenhar, um traço fraco passa e mostra como se faz. */
  const paintGhost = () => {
    const wait = clock - quietSince - IDLE_BEFORE_GHOST;
    if (state !== 'rest' || calm.matches || wait < 0) return;
    const head = (wait % (GHOST_TIME + GHOST_REST)) / GHOST_TIME;
    if (head > 1.4) return;
    pen.lineCap = 'butt';
    for (let i = 1; i < ghost.length; i++) {
      const behind = head - i / (ghost.length - 1);
      const force = behind < 0 ? 0 : clamp01(1 - behind / 0.4);
      if (force === 0) continue;
      const a = ghost[i - 1]!;
      const b = ghost[i]!;
      pen.globalAlpha = 0.6 * force * force;
      pen.strokeStyle = heatColor(0.34 + 0.2 * force);
      pen.lineWidth = 0.6 + 1.2 * force;
      pen.beginPath();
      pen.moveTo(a.x * width, a.y * height);
      pen.lineTo(b.x * width, b.y * height);
      pen.stroke();
      stamp(glow, b.x * width, b.y * height, 26, 0.1 * force * force);
    }
  };

  /** A luz: espera nos parênteses, segue o ponteiro, cresce enquanto a pessoa segura. */
  const paintLamp = (dt: number) => {
    if (state !== 'rest' && state !== 'drawing') return;
    const still = calm.matches;
    let x: number;
    let y: number;
    if (hover) {
      x = hover.x;
      y = hover.y;
    } else {
      const box = dom.slot.getBoundingClientRect();
      x = (box.left + box.right) / 2;
      y = box.top + box.height * 0.5;
      if (!still && rng.chance(dt * 1.1)) shed(x, y, 0);
    }
    // Desenhando, a luz é a ponta do traço e não pode ficar para trás dela.
    const follow = still || !lamp.placed || state === 'drawing' ? 1 : 1 - Math.exp(-dt * 11);
    lamp.x += (x - lamp.x) * follow;
    lamp.y += (y - lamp.y) * follow;
    lamp.placed = true;
    const pulse = still ? 0.5 : 0.5 + 0.5 * Math.sin(clock * 1.9);
    const held = state === 'drawing' ? 0.45 + 0.55 * clamp01((clock - pressedAt) / 0.7) : 0;
    const home = hover ? 0 : 1;
    stamp(glow, lamp.x, lamp.y, 26 + pulse * 8 * home + held * 58, 0.55 + 0.2 * pulse);
    stamp(shine, lamp.x, lamp.y, 9 + held * 16, 0.5 + 0.3 * pulse * home + 0.2 * held);
    // Ponto exato do ponteiro, porque o cursor do sistema está escondido.
    dot(home ? lamp.x : x, home ? lamp.y : y, 2.2 + held * 2.2 + pulse * 0.5 * home, 1);
  };

  const fillVeil = (alpha: number) => {
    veilAlpha = alpha;
    veil.globalCompositeOperation = 'source-over';
    veil.globalAlpha = 1;
    veil.clearRect(0, 0, dom.veil.width, dom.veil.height);
    veil.globalAlpha = alpha;
    veil.fillStyle = `rgb(${BLUE.join(' ')})`;
    veil.fillRect(0, 0, dom.veil.width, dom.veil.height);
  };

  /** O azul se abre a partir do traço, até a tela toda ser o mundo. */
  const openVeil = (k: number) => {
    if (calm.matches) return fillVeil(1 - k);
    fillVeil(1 - ease(clamp01((k - 0.55) / 0.45)));
    veilAlpha = 0;
    veil.globalCompositeOperation = 'destination-out';
    veil.globalAlpha = Math.min(1, k * 3);
    const radius = Math.hypot(width, height) * VEIL_SCALE * (0.02 + 0.62 * k * k);
    for (const spot of spots) {
      const x = spot.x * dom.veil.width;
      const y = spot.y * dom.veil.height;
      veil.drawImage(shine, x - radius, y - radius, radius * 2, radius * 2);
    }
  };

  const paintLeaving = (dt: number) => {
    const since = clock - leftAt;
    const still = calm.matches;
    const drawTime = tapped && !still ? 0.4 : 0;
    const shown = drawTime ? ease(clamp01(since / drawTime)) : 1;
    const k = clamp01((since - drawTime * 0.8 - (still ? 0 : 0.12)) / (still ? 0.3 : 0.85));
    openVeil(k);
    moteStrength = 1 - ease(clamp01((k - 0.6) / 0.4));
    ink = 1 - ease(clamp01(k * 1.25));
    paintStroke(shown, ink);
    // Uma luz por letra, no lugar onde cada uma vai nascer.
    spots.forEach((spot, i) => {
      const lit = still ? 1 : ease(clamp01((since - (i / spots.length) * Math.max(drawTime, 0.18)) / 0.14));
      const x = spot.x * width;
      const y = spot.y * height - (still ? 0 : 26 * k * k);
      const alpha = lit * (1 - ease(k));
      stamp(glow, x, y, 34 + 30 * k, 0.7 * alpha);
      dot(x, y, 3.4 * lit, 1, alpha);
      if (!still && k > 0 && k < 0.5 && rng.chance(dt * 9)) shed(x, y, 0.8);
    });
    if (k >= 1) finish();
  };

  const paint = (dt: number) => {
    pen.globalAlpha = 1;
    pen.clearRect(0, 0, width, height);
    if (state === 'leaving') paintLeaving(dt);
    else {
      if (veilAlpha !== 1) fillVeil(1);
      paintGhost();
      if (state === 'rest' && nodes.length) {
        ink -= dt / 0.35;
        if (ink <= 0) nodes = [];
      }
      if (state === 'drawing' && nodes.length && !calm.matches && rng.chance(dt * 9)) {
        const from = rng.pick(nodes);
        shed(from.x * width, from.y * height, 0);
      }
      paintStroke(1, ink);
      paintLamp(dt);
    }
    paintMotes(dt, moteStrength);
  };

  const loop = (now: number) => {
    // Montar o mundo trava alguns quadros. O limite faz a abertura esperar, em vez de pular.
    const dt = lastFrame ? Math.min(0.1, Math.max(0, now - lastFrame) / 1000) : 0;
    lastFrame = now;
    clock += dt;
    request = requestAnimationFrame(loop);
    paint(dt);
  };

  const run = () => {
    cancelAnimationFrame(request);
    lastFrame = 0;
    request = requestAnimationFrame(loop);
  };

  const finish = () => {
    cancelAnimationFrame(request);
    setState('gone');
    element.hidden = true;
    nodes = [];
  };

  // --- gesto ---

  const release = () => {
    if (active === null) return;
    const id = active;
    active = null;
    if (element.hasPointerCapture(id)) element.releasePointerCapture(id);
  };

  const leave = (points: readonly GesturePoint[]) => {
    const gesture = readGesture(points, { width, height });
    // Num toque, o que se vê também é o traço padrão.
    tapped = isTap(points, { width, height });
    if (tapped) {
      let along = 0;
      nodes = gesture.points.map((p, i, all) => {
        const from = all[i - 1] ?? p;
        along += Math.hypot((p.x - from.x) * width, (p.y - from.y) * height);
        return { ...p, born: clock + p.t * 0.2, along, width: 4, loose: 12 };
      });
    }
    spots = gesture.spots;
    ink = 1;
    leftAt = clock;
    hover = null;
    release();
    setState('leaving');
    element.inert = true;
    onComplete(gesture);
  };

  const cancel = () => {
    if (state !== 'drawing') return;
    release();
    setState('rest');
    hover = null;
    quietSince = clock;
  };

  const add = (event: PointerEvent, forced = false) => {
    const x = event.clientX / width;
    const y = event.clientY / height;
    const t = Math.max(0, (event.timeStamp - strokeStart) / 1000);
    const last = nodes[nodes.length - 1];
    const next: Dab = { x, y, t, born: clock, along: 0, width: 5, loose: 3 };
    if (last) {
      const moved = Math.hypot((x - last.x) * width, (y - last.y) * height);
      if (moved < NODE_GAP && !(forced && moved > 0)) return;
      // Como luz em foto de longa exposição: devagar engrossa, rápido afina, desfia e solta fagulhas.
      const speed = moved / Math.hypot(width, height) / Math.max(0.002, t - last.t);
      const follow = Math.min(1, moved / 60);
      next.along = last.along + moved;
      next.width = last.width + (2.2 + 6.3 * Math.exp(-speed * 1.2) - last.width) * follow;
      next.loose = last.loose + (3 + 19 * (1 - Math.exp(-speed * 0.8)) - last.loose) * follow;
      if (!calm.matches && rng.chance(Math.min(0.6, moved * 0.02 * Math.min(2, speed)))) {
        shed(event.clientX, event.clientY, Math.min(2, speed));
      }
    }
    if (nodes.length >= MAX_NODES) nodes = nodes.filter((_, i) => i % 2 === 0);
    nodes.push(next);
  };

  const down = (event: PointerEvent) => {
    delete element.dataset.keys;
    if (state !== 'rest' || active !== null || event.button !== 0) return;
    active = event.pointerId;
    element.setPointerCapture(active);
    strokeStart = event.timeStamp;
    pressedAt = clock;
    nodes = [];
    ink = 1;
    hover = { x: event.clientX, y: event.clientY };
    if (event.pointerType !== 'mouse') lamp.placed = false; // o dedo não veio andando até aqui
    add(event);
    setState('drawing');
  };

  const move = (event: PointerEvent) => {
    if (active !== null && event.pointerId !== active) return;
    if (active === null && event.pointerType === 'touch') return;
    quietSince = clock;
    hover = { x: event.clientX, y: event.clientY };
    if (state !== 'drawing') return;
    // O botão foi solto onde o navegador não viu, como fora da janela com outra em cima.
    if (event.buttons === 0) return cancel();
    const steps = event.getCoalescedEvents?.() ?? [];
    if (steps.length) for (const step of steps) add(step);
    else add(event);
  };

  const up = (event: PointerEvent) => {
    if (state !== 'drawing' || event.pointerId !== active) return;
    add(event, true);
    leave(nodes);
  };

  const lost = (event: PointerEvent) => {
    if (event.pointerId === active) cancel();
  };

  const out = (event: PointerEvent) => {
    if (active === null && event.pointerType !== 'touch') hover = null;
  };

  const key = (event: KeyboardEvent) => {
    element.dataset.keys = '';
    // Sem `repeat`: a tecla que pediu outro universo ainda pode estar apertada.
    if (event.repeat || state !== 'rest' || event.target !== element) return;
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    nodes = [];
    leave([]);
  };

  const block = (event: Event) => event.preventDefault();

  const listeners = new AbortController();
  const { signal } = listeners;
  element.addEventListener('pointerdown', down, { signal });
  element.addEventListener('pointermove', move, { signal });
  element.addEventListener('pointerup', up, { signal });
  element.addEventListener('pointercancel', lost, { signal });
  element.addEventListener('lostpointercapture', lost, { signal });
  element.addEventListener('pointerleave', out, { signal });
  element.addEventListener('contextmenu', block, { signal }); // segurar o dedo abriria o menu
  element.addEventListener('touchmove', block, { signal, passive: false });
  window.addEventListener('keydown', key, { signal });
  window.addEventListener('blur', cancel, { signal });
  window.addEventListener('resize', resize, { signal });

  const show = () => {
    release();
    nodes = [];
    spots = [];
    ink = 0;
    hover = null;
    lamp.placed = false;
    quietSince = clock;
    for (const mote of motes) mote.life = 0;
    moteStrength = 1;
    element.hidden = false;
    element.inert = false;
    setState('rest');
    resize();
    element.focus({ preventScroll: true });
    run();
  };
  show();

  return {
    reset: show,
    dispose() {
      cancelAnimationFrame(request);
      listeners.abort();
      release();
      dom.remove();
    },
  };
};
