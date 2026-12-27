// Toca as faixas e mede o som. A análise em si está em analysis.ts.
import type { CreateAudio } from '../core/contract';
import { CHANNELS, createFollower, createLevels, createMeter, FFT_SIZE } from './analysis';

/** Igual ao site antigo. Vem depois da análise, então não muda como o mundo se move. */
const VOLUME = 0.2;
/** Numa ligação, o iPhone pode pausar a música um pouco antes de avisar que interrompeu o som. */
const INTERRUPTION_MS = 1500;

interface Player {
  context: AudioContext;
  element: HTMLAudioElement;
  analyser: AnalyserNode;
  measure: ReturnType<typeof createMeter>;
}

export const createAudio: CreateAudio = ({ tracks }) => {
  const levels = createLevels();
  const follower = createFollower(levels);
  const spectrum = new Float32Array(FFT_SIZE / 2);
  const power = new Float32Array(CHANNELS);
  const listeners: (() => void)[] = [];

  let player: Player | null = null;
  // O único índice. No site antigo havia dois, e "próxima" pulava para a faixa errada.
  let index = tracks.length ? crypto.getRandomValues(new Uint32Array(1))[0]! % tracks.length : 0;
  let shownIndex = index;
  let loaded = -1;
  let direction: 1 | -1 = 1;
  let failures = 0;

  /** A música deve estar tocando, mesmo que ainda esteja carregando ou interrompida. */
  let wanted = false;
  /** Pausa de propósito: um mundo novo não pode desfazer. */
  let held = false;
  /** O sistema calou o som (ligação, outro aplicativo). */
  let silenced = false;
  let pausedOutsideAt = -Infinity;

  const notify = () => {
    const playing = wanted && !silenced;
    if (playing === levels.playing && index === shownIndex) return;
    levels.playing = playing;
    shownIndex = index;
    for (const fn of listeners) fn();
  };

  const open = (): Player => {
    const context = new AudioContext();
    // Um elemento só, para sempre: o iPhone libera o som por elemento, e cada um aceita uma única ligação ao contexto.
    const element = new Audio();
    element.preload = 'auto';
    const analyser = context.createAnalyser();
    analyser.fftSize = FFT_SIZE;
    analyser.smoothingTimeConstant = 0;
    // No iPhone `element.volume` não faz nada, por isso o volume é um nó.
    const gain = context.createGain();
    gain.gain.value = VOLUME;
    context.createMediaElementSource(element).connect(analyser).connect(gain).connect(context.destination);

    element.addEventListener('ended', () => {
      failures = 0;
      if (wanted) go(1);
    });
    element.addEventListener('error', fail);
    element.addEventListener('pause', () => {
      if (!wanted || !element.paused || element.ended || element.error) return;
      if (context.state !== 'running') return; // interrupção: volta sozinha quando o som voltar
      // Fone desconectado ou tecla de pausa. Não dá para distinguir, então vale como pausa da pessoa.
      wanted = false;
      held = true;
      pausedOutsideAt = performance.now();
      notify();
    });
    element.addEventListener('play', () => {
      if (wanted || element.paused) return;
      void play(); // tecla de mídia ou tela bloqueada
    });
    context.addEventListener('statechange', () => {
      silenced = context.state !== 'running';
      if (silenced && held && performance.now() - pausedOutsideAt < INTERRUPTION_MS) {
        wanted = true;
        held = false;
      }
      if (wanted && context.state !== 'interrupted') void play();
      notify();
    });
    document.addEventListener('visibilitychange', () => {
      if (wanted && !document.hidden) void play();
    });
    return { context, element, analyser, measure: createMeter(context.sampleRate) };
  };

  /** Pode ser chamada com a música já tocando: aí não muda nada. Nunca rejeita. */
  const play = async (): Promise<void> => {
    if (!tracks.length) return;
    wanted = true;
    held = false;
    // Tudo até o `await` roda dentro do evento da pessoa, que é onde o navegador libera o som.
    player ??= open();
    const { context, element } = player;
    if (context.state !== 'running') context.resume().catch(() => {});
    if (loaded !== index || element.error) {
      loaded = index;
      follower.reset();
      element.src = `${import.meta.env.BASE_URL}audios/${encodeURIComponent(tracks[index]!)}`;
    }
    const started = element.paused ? element.play() : null;
    notify();
    try {
      await started;
    } catch (error) {
      // Faixa trocada no meio do carregamento cai aqui, e está tudo bem. Arquivo com defeito cai no evento `error`.
      if (!(error instanceof DOMException) || error.name !== 'NotAllowedError') return;
      // Sem `held`: o próximo gesto tenta de novo.
      wanted = false;
      notify();
    }
  };

  const pause = () => {
    wanted = false;
    held = true;
    player?.element.pause();
    notify();
  };

  const go = (n: 1 | -1) => {
    if (!tracks.length) return;
    direction = n;
    index = (index + n + tracks.length) % tracks.length;
    loaded = -1;
    void play();
  };

  const fail = () => {
    if (!wanted) return;
    // Só uma faixa que tocou de verdade zera a conta: um arquivo cortado no começo também é falha.
    if (player && player.element.currentTime > 5) failures = 0;
    failures++;
    if (failures < tracks.length) {
      go(direction);
      return;
    }
    // Todas falharam. Para aqui, e o próximo gesto recomeça a contagem.
    failures = 0;
    wanted = false;
    notify();
  };

  return {
    levels,
    get current() {
      return tracks[index] ?? '';
    },
    get playing() {
      return levels.playing;
    },
    start: () => (held ? Promise.resolve() : play()),
    toggle: () => (levels.playing ? pause() : void play()),
    step(n) {
      failures = 0;
      go(n);
    },
    update(dt) {
      if (player && levels.playing && !player.element.paused && player.element.readyState >= 3) {
        player.analyser.getFloatFrequencyData(spectrum);
        player.measure(spectrum, power);
        follower.follow(power, dt);
      } else {
        follower.rest(dt);
      }
    },
    onChange: (fn) => void listeners.push(fn),
  };
};
