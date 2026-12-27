// Versão vazia, só com o que o site antigo já mostrava. A peça de verdade é a tarefa #512.
import type { CreateShell } from '../core/contract';
import { copy } from '../copy/en';

const find = <T extends HTMLElement>(id: string): T => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`#${id} não está no index.html`);
  return element as T;
};

export const createShell: CreateShell = ({ audio, onAgain }) => {
  const phrase = find('phrase');
  const hint = find('hint');
  const track = find('music-name');
  const play = find<HTMLButtonElement>('play');
  const again = find<HTMLButtonElement>('again');
  const clock = find('clock');

  const paint = () => {
    track.textContent = audio.current;
    play.textContent = audio.playing ? copy.shell.pause : copy.shell.play;
  };
  const tick = () => {
    clock.textContent = new Date().toLocaleTimeString('en-GB');
  };
  find('prev').addEventListener('click', () => audio.step(-1));
  find('next').addEventListener('click', () => audio.step(1));
  play.addEventListener('click', () => audio.toggle());
  again.addEventListener('click', onAgain);
  audio.onChange(paint);
  paint();
  tick();
  setInterval(tick, 1000);
  find('timezone').textContent = `UTC - ${Intl.DateTimeFormat().resolvedOptions().timeZone}`;
  phrase.textContent = copy.shell.phrase;
  again.textContent = copy.shell.again;
  again.hidden = true;

  return {
    setLive(on) {
      document.documentElement.classList.toggle('live', on);
      again.hidden = !on;
    },
    setHint(text) {
      hint.textContent = text;
    },
    setPhrase(text) {
      phrase.textContent = text;
    },
  };
};
