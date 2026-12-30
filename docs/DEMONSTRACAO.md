# Roteiro de demonstração (até 3 minutos)

**Antes de começar:** `pnpm setup:local`, `pnpm dev`, uma conta criada e um projeto `Arcade`.
Publique o exemplo uma vez antes da apresentação, para as imagens base já estarem em cache.

| Tempo | Ação                                                       | O que dizer                                              |
| ----- | ---------------------------------------------------------- | -------------------------------------------------------- |
| 0:00  | Página inicial, botão de entrar                            | OxCloud hospeda bots, APIs e sites.                      |
| 0:15  | Projeto Arcade → Nova aplicação → API de placar → Publicar | Do exemplo ao endereço em quatro passos.                 |
| 0:35  | Página da publicação                                       | Cada etapa é visível, com os logs do build.              |
| 0:55  | Abrir o endereço em `/placar`                              | A API está respondendo, com a versão que veio da imagem. |
| 1:10  | Escolher **Falha de prontidão** → Publicar                 | Uma versão com defeito.                                  |
| 1:30  | Mensagem de erro e logs; recarregar `/versao`              | A candidata foi removida e a `v1` nunca saiu do ar.      |
| 1:50  | Publicar a `v2` e recarregar `/versao`                     | Troca só depois de saudável.                             |
| 2:10  | Aba Deploys → **Reverter para #1**                         | Mostra o impacto antes; usa a imagem guardada.           |
| 2:30  | Aba Logs, terminal (`id`) e métricas                       | Observação ao vivo, sem privilégios dentro do container. |
| 2:50  | Linha do tempo na visão geral                              | Tudo o que aconteceu, com quem pediu.                    |

![Visão geral](images/visao-geral.webp)

Para uma prova sem cliques, `pnpm demo` faz o mesmo percurso e falha se alguma versão responder
fora do esperado.
