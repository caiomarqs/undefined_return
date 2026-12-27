# Contrato entre as peças

Os tipos estão em [`src/core/contract.ts`](../src/core/contract.ts), que é a fonte da verdade. Aqui fica só o porquê.

## Como o mundo é montado

`main.ts` cria um palco (renderer, cena e câmera) que vive o tempo todo. A cada gesto ele sorteia uma semente e monta um mundo, sempre nesta ordem:

`space → matter → letters → law → objects → drawing`

Na criação, uma peça só pode usar as anteriores, em `ctx.world`. No `update`, pode usar todas, porque o mundo já está completo. O `dispose` segue a ordem inversa. `src/core/world.ts` faz as três coisas.

- **`rng.fork('nome')`** depende só da semente e do nome. Assim, sortear um número a mais no mar não muda as letras.
- **`space.layout`** é alterado no lugar pelo `resize`. Guardar a referência basta; quem copia os valores na criação fica com a posição velha ao girar o celular.
- **`params`** é lido no `update`, porque o painel de ajustes altera o próprio objeto.
- **`ctx.hour` e `ctx.reducedMotion`** chegam prontos. Nenhuma peça lê o relógio nem o navegador.
- **`setGlow(i, ...)`** é chamado pelas letras a cada quadro. São 16 luzes, uma por letra.
- **Tela do gesto:** some sozinha depois do `onComplete` e volta com `reset`. O `onComplete` sai direto do evento da pessoa, porque é dali que o som pode começar. Os estilos dela ficam em `gesture.ts`.
- **`disposeTree(root)`**, em `src/core/dispose.ts`, tira um grupo da cena e libera tudo que há nele.

## Medidas

Y para cima, mar em `y = 0`, câmera em z positivo. Limites em `BOUNDS`: x de -82 a 82 e z de -90 a 30. `WORD` tem 16 letras. Nos gestos, x e y vão de 0 a 1, com y para baixo.

## Ajustar uma peça sozinha

`npm run dev` e abrir `/dev/piece.html?piece=water`. As outras peças são as vazias de `src/dev/stubs.ts`.

| Opção | Efeito |
| --- | --- |
| `piece` | `infinite`, `water`, `ruin`, `reverse-fall`, `drift`, `current`, várias com vírgula, ou `all` |
| `seed` | semente do mundo |
| `energy` | energia do gesto, 0 a 1 |
| `hour` | hora de quem visita |
| `audio` | `sim`, `silent`, `loud`, `bass`, `mid`, `high` |
| `t` | congela o mundo neste segundo |
| `still` | movimento reduzido |
| `tune` | abre o painel de ajustes (no site inteiro: `/?tune`) |

No console, `__piece` tem o mundo, `advance(segundos)` e `rebuild(semente)`.

## Conferir

- `npm test`: tipos, testes unitários e testes no navegador.
- `npm run shots -- water --energy 0,0.5,1 --size 1440x900,390x844`: capturas com o tempo congelado, em `.shots/`. Várias peças juntas com `+`, como `water+ruin`.
- `npm run build`: site final, sem as ferramentas de desenvolvimento.

Testes unitários ficam ao lado do arquivo, em `*.test.ts`. Testes no navegador ficam em `tests/<peça>.spec.ts`.

## Cor, luz e câmera

Estão em [`estilo.md`](estilo.md). O que é regra de encaixe:

- O renderer não usa tone mapping, e a saída é sRGB. Um `ShaderMaterial` calcula em espaço linear e termina com `#include <colorspace_fragment>`.
- `space` define `scene.fog` na cor de `horizonColor`, que é o fundo do site.
- `space.moonDirection` continua no contrato como direção de luz, mesmo sem lua desenhada.
- `space` é dono da câmera. As outras peças leem a câmera a cada quadro e não guardam a posição dela.
