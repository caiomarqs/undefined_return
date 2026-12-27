// Prova de que um encaixe errado é acusado: se algum destes deixar de dar erro, `tsc` falha.
import type { CreateLaw, CreateMatter } from '../src/core/contract';

// @ts-expect-error falta quase todo o contrato
export const incomplete: CreateMatter = () => ({ update() {}, dispose() {} });

// @ts-expect-error gravity só aceita 1 ou -1
export const wrongValue: CreateLaw = () => ({ gravity: 0, burst() {}, update() {}, dispose() {} });
