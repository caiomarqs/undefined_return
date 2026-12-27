# 0001 — Base técnica

**Data:** 27/12/2026 · **Situação:** aprovada pelo autor

| Decisão | Motivo |
| --- | --- |
| TypeScript estrito | o contrato vira regra: encaixe errado dá erro na hora, não na integração |
| Vite | atualiza ao salvar, separa o código por mundo e gera um site mais leve |
| three.js atualizado, versão exata travada (0.188.0) | a anterior, 0.161, era do começo de 2024 |
| WebGL com GLSL, sem WebGPU por enquanto | roda em mais aparelhos e é mais previsível |
| Tweakpane, só em desenvolvimento | o autor ajusta o visual e copia os valores |
| Playwright e Vitest | testes no navegador, capturas com semente fixa e testes unitários |
| Prévia por branch na Vercel | cada tarefa com um link para abrir no celular |
| Sem React e sem motor de física | o shell é pequeno e o mundo é quase todo shader |

**Reavaliar:** WebGPU, depois do primeiro mundo (#524). Física, só se uma peça da fase 3 pedir.
