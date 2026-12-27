// Todo texto que a pessoa vê ou ouve no site (U10). Cada tarefa mexe só no seu bloco.
export const copy = {
  // #512
  shell: {
    phrase: "It's an undefined_return",
    credit: 'Developed by',
    again: 'New universe',
    player: 'Music player',
    previous: 'Previous track',
    play: 'Play',
    pause: 'Pause',
    next: 'Next track',
  },
  // #513
  gesture: {
    title: 'undefined_return()',
    hint: 'Hold and draw to create a universe',
    // Continua a dica, e só aparece para quem usa o teclado.
    keys: ', or press Enter',
  },
  // #514
  world: {
    phraseComplete: "It's a defined_return",
    hintTap: 'Tap the ruins',
    hintDrag: 'Drag a letter',
    hintDraw: 'Draw on the water',
    hintAgain: 'Call another universe',
  },
  // #515
  actions: {
    world:
      'Universe. Arrow keys choose a letter or an object, Enter or Space taps it. Shift with the arrow keys looks around, plus and minus move closer or away, Home returns to the front.',
  },
} as const;
