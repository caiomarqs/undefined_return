import { describe, expect, it } from 'vitest';
import { findTargets, nextTarget, pickNearest } from './actions';

interface Disc {
  x: number;
  y: number;
  r: number;
  /** De quem é. Uma letra pode ter vários cacos. */
  id?: number;
}

/** Responde como as peças: dentro do disco ou até 26 px da borda, e ganha a borda mais perto. */
const discs = (list: Disc[], slack = 26) => ({
  count: list.length,
  pick(x: number, y: number) {
    let best = -1;
    let nearest = slack;
    list.forEach((d, i) => {
      const edge = Math.hypot(x - d.x, y - d.y) - d.r;
      if (edge <= nearest) [best, nearest] = [d.id ?? i, edge];
    });
    return best;
  },
});
const nothing = discs([]);

describe('letra ou objeto', () => {
  it('sem disputa, vale quem responde', () => {
    const one = discs([{ x: 100, y: 100, r: 20 }]);
    expect(pickNearest(one, nothing, 110, 100)).toEqual({ letter: 0, object: -1 });
    expect(pickNearest(nothing, one, 110, 100)).toEqual({ letter: -1, object: 0 });
    expect(pickNearest(one, one, 300, 300)).toEqual({ letter: -1, object: -1 });
  });

  it('com o dedo entre os dois, ganha a borda mais perto, seja qual for o tamanho', () => {
    for (const [big, small] of [[60, 8], [8, 60], [25, 25]] as const) {
      const letters = discs([{ x: 200 - big, y: 200, r: big }]); // borda direita em x = 200
      const objects = discs([{ x: 230 + small, y: 200, r: small }]); // borda esquerda em x = 230
      for (let x = 204; x <= 226; x++) {
        if (Math.abs(x - 215) < 3) continue; // empate, a menos da precisão da sonda
        expect(pickNearest(letters, objects, x, 200).letter >= 0, `raios ${big} e ${small}, x ${x}`).toBe(x < 215);
      }
    }
  });

  it('dentro de um e só perto do outro, ganha aquele em que o dedo está', () => {
    const letters = discs([{ x: 200, y: 200, r: 50 }]);
    const objects = discs([{ x: 275, y: 200, r: 12 }]);
    expect(pickNearest(letters, objects, 245, 200).letter).toBe(0);
    expect(pickNearest(letters, objects, 266, 200).object).toBe(0);
  });

  it('um objeto pequeno na frente de uma letra grande ainda pode ser pego', () => {
    const letters = discs([{ x: 200, y: 200, r: 60 }]);
    const objects = discs([{ x: 230, y: 200, r: 14 }]);
    expect(pickNearest(letters, objects, 232, 200).object).toBe(0);
    expect(pickNearest(letters, objects, 195, 200).letter).toBe(0);
  });

  it('letras vizinhas não atrapalham a disputa com o objeto', () => {
    const letters = discs([{ x: 100, y: 200, r: 30 }, { x: 165, y: 200, r: 30 }]);
    const objects = discs([{ x: 133, y: 238, r: 10 }]);
    expect(pickNearest(letters, objects, 128, 200).letter).toBe(0);
    expect(pickNearest(letters, objects, 133, 236).object).toBe(0);
  });
});

describe('teclado', () => {
  const box = { left: 0, top: 0, width: 800, height: 600 };

  it('acha todas as letras e objetos, num ponto que responde', () => {
    // A letra 2 é um anel de cacos com o meio vazio.
    const ring = Array.from({ length: 8 }, (_, i) => ({
      x: 600 + 90 * Math.cos((i * Math.PI) / 4),
      y: 300 + 90 * Math.sin((i * Math.PI) / 4),
      r: 3,
      id: 2,
    }));
    const letters = { ...discs([{ x: 100, y: 100, r: 4, id: 0 }, { x: 300, y: 500, r: 40, id: 1 }, ...ring]), count: 3 };
    const objects = discs([{ x: 400, y: 100, r: 15 }]);
    expect(letters.pick(600, 300)).toBe(-1);
    const found = findTargets({ letters, objects }, box);
    expect([...found.keys()].sort()).toEqual([0, 1, 2, 3]);
    for (const [id, { x, y }] of found) expect(id < 3 ? letters.pick(x, y) : objects.pick(x, y) + 3).toBe(id);
  });

  it('anda pela ordem, dá a volta e aceita um alvo que sumiu', () => {
    const ids = [5, 0, 3];
    expect(nextTarget(ids, -1, 1)).toBe(0);
    expect(nextTarget(ids, 0, 1)).toBe(3);
    expect(nextTarget(ids, 4, 1)).toBe(5);
    expect(nextTarget(ids, 5, 1)).toBe(0);
    expect(nextTarget(ids, 0, -1)).toBe(5);
    expect(nextTarget(ids, 4, -1)).toBe(3);
    expect(nextTarget([], 2, 1)).toBe(-1);
  });
});
