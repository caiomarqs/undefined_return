// A moldura do site antigo: textos nos quatro cantos e o player. Só o mundo dentro dela muda.
import type { CreateShell } from '../core/contract';
import { copy } from '../copy/en';

// Os mesmos desenhos do site antigo. Os que nunca mudam estão no index.html.
const PLAY =
  'M8 6.82v10.36c0 .79.87 1.27 1.54.84l8.14-5.18c.62-.39.62-1.29 0-1.69L9.54 5.98C8.87 5.55 8 6.03 8 6.82z';
const PAUSE =
  'M8 19c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2v10c0 1.1.9 2 2 2zm6-12v10c0 1.1.9 2 2 2s2-.9 2-2V7c0-1.1-.9-2-2-2s-2 .9-2 2z';

/** Igual à transição de `.swapping` no style.css. */
const SWAP_MS = 300;
/** Mais letras que isto não cabem nos 200 px que o mundo reserva para um canto. */
const LONG_ZONE = 30;

const find = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} não está no index.html`);
  return element as T;
};

/** `h:mm:ss`, com a hora sem zero à esquerda. */
export function clockText(date: Date): string {
  const two = (n: number) => String(n).padStart(2, '0');
  return `${date.getHours()}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
}

/** Troca o texto entre um sumir e um aparecer. Em pedidos seguidos, vale o último. */
function createSwap(element: HTMLElement): (text: string) => void {
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  let target = '';
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (text) => {
    if (text === target) return;
    target = text;
    clearTimeout(timer);
    const show = () => {
      element.textContent = target;
      element.classList.remove('swapping');
    };
    if (calm.matches || !element.textContent) {
      show();
      return;
    }
    element.classList.add('swapping');
    timer = setTimeout(show, SWAP_MS);
  };
}

export const createShell: CreateShell = ({ audio, onAgain }) => {
  const words = copy.shell;
  const setPhrase = createSwap(find('phrase'));
  const setHint = createSwap(find('hint'));
  const track = find('music-name');
  const prev = find('prev');
  const play = find('play');
  const next = find('next');
  const again = find('again');
  const clock = find('clock');
  const timezone = find('timezone');

  const paint = () => {
    track.textContent = audio.current;
    play.setAttribute('aria-label', audio.playing ? words.pause : words.play);
    play.querySelector('path')?.setAttribute('d', audio.playing ? PAUSE : PLAY);
  };
  const tick = () => {
    const now = new Date();
    clock.textContent = clockText(now);
    // Sempre na virada do segundo. Um intervalo fixo atrasa e às vezes pula um número.
    setTimeout(tick, 1000 - now.getMilliseconds());
  };

  prev.setAttribute('aria-label', words.previous);
  next.setAttribute('aria-label', words.next);
  prev.parentElement?.setAttribute('aria-label', words.player);
  prev.addEventListener('click', () => audio.step(-1));
  next.addEventListener('click', () => audio.step(1));
  play.addEventListener('click', () => audio.toggle());
  again.addEventListener('click', onAgain);
  again.textContent = words.again;
  find('credit').textContent = words.credit;
  timezone.textContent = `UTC - ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
  timezone.classList.toggle('long', timezone.textContent.length > LONG_ZONE);
  setPhrase(words.phrase);
  audio.onChange(paint);
  paint();
  tick();

  return {
    setLive(on) {
      document.documentElement.classList.toggle('live', on);
      again.hidden = !on;
    },
    setHint,
    setPhrase,
  };
};
