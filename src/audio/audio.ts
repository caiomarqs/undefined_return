// Versão vazia, com som simulado. A peça de verdade é a tarefa #516.
import type { CreateAudio } from '../core/contract';
import { createSimAudio } from '../dev/sim-audio';

export const createAudio: CreateAudio = ({ tracks }) => createSimAudio('sim', tracks);
