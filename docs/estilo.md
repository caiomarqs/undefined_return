# Estilo: contorno, não textura

Direção do autor em 27/12/2026, depois de ver o primeiro mundo completo: identidade mais futurista, menos textura e mais contorno, água "cibernética", sem nuvens, estrelas e lua. Substitui o mar noturno realista.

**A ideia:** o mundo é desenhado, não fotografado. Como a planta de um lugar que ainda está sendo calculado. O site e o mundo são a mesma superfície azul: ao nascer, o mundo não abre outra tela, ele se desenha sobre a que já estava ali.

## Regras

1. **Fundo chapado `#023E7D`**, o mesmo do shell, em todo lugar. Sem lua, estrelas, nuvens, degradê de céu, reflexo ou brilho difuso. O horizonte existe porque as linhas acabam.
2. **Linha é a matéria.** Espessura constante na tela, 1 a 1,5 px, nítida em qualquer distância e suavizada sem serrilhar (`fwidth`). Onde as linhas ficam densas demais, elas somem em vez de virar ruído.
3. **Linha escondida continua escondida.** As faces têm preenchimento chapado, igual ou quase igual ao fundo, e tapam o que está atrás. É isso que dá volume sem luz nem sombra.
4. **Três intensidades:** estrutura `#1170E1`, forma `#61A8FB`, ação `#CFE6FF`. A mais clara é só para o que responde agora: toque, batida, letra se montando. Se tudo brilha, nada responde.
5. **Brilho com parcimônia:** nada de halo em volta de tudo. Luz é uma linha mais clara, não uma mancha.
6. **Precisão no movimento:** as coisas se encaixam, deslizam e travam. Sem balanço mole.
7. **Leve:** sem textura de ruído, sem custo alto por pixel. O alvo é um celular intermediário.

Referências de linguagem: desenho técnico, carta topográfica, osciloscópio, linha oculta de CAD. Evitar os clichês: grade de neon roxa, chuva de código, HUD de filme, texto decorativo de máquina.

## Câmera

A pessoa navega: gira em volta do mundo, sobe para ver o próprio traço de cima e se aproxima até ficar entre as letras. O `space` é dono da câmera (`orbit`, `zoom`, `recenter`), e `actions` decide quando chamar.

| Gesto | Efeito |
| --- | --- |
| tocar | toca |
| arrastar uma letra ou objeto | move a coisa |
| arrastar no vazio | navega |
| segurar no vazio e então arrastar | desenha, como na primeira tela |
| roda do mouse, pinça | aproxima e afasta |

Nenhuma peça pode supor a câmera de frente: tudo precisa funcionar visto de lado, de trás, de cima e de perto.
