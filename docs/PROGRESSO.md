# Progresso e testes

Situação desta versão: as etapas de 0 a 7 estão implementadas para um único nó com Docker. Ela
**não está pronta para produção**; os motivos estão em [Pendências](#pendências-e-próximas-ações).

## Como ler

| Estado               | Significado                                                                      |
| -------------------- | -------------------------------------------------------------------------------- |
| Comprovado           | Há teste automatizado que roda contra serviços reais (PostgreSQL, Redis, Docker) |
| Provedor simulado    | Testado contra um servidor local que imita o contrato do provedor                |
| Verificado em tela   | Conferido no navegador, sem teste automatizado específico                        |
| Depende de terceiros | Precisa de credencial, infraestrutura ou equipamento que não existe aqui         |

## Como reproduzir

```bash
pnpm install --frozen-lockfile
pnpm setup:local          # cria o .env, sobe PostgreSQL e Redis e aplica as migrations
pnpm lint && pnpm typecheck
pnpm test                 # unitários
pnpm test:integration     # exige Docker; suítes sem dependência aparecem como ignoradas
pnpm build
pnpm test:e2e             # navegador Chromium; compila o painel antes
pnpm dev                  # e, em outro terminal, pnpm demo
```

## Testes de aceite

| ID  | Cenário                                              | Estado            | Evidência                                                                                                              |
| --- | ---------------------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------- |
| T01 | Criar projeto e publicar a API de exemplo            | Comprovado        | `deploy-journey.test.ts` (publica a v1 e responde pelos dois endereços); `api.test.ts` (contrato público); `pnpm demo` |
| T02 | Candidata sem prontidão enquanto a v1 responde       | Comprovado        | `deploy-journey.test.ts` (mantém a v1 no ar quando a candidata falha)                                                  |
| T03 | Publicar v2 e reverter para v1                       | Comprovado        | `deploy-journey.test.ts` (reverte para a v1 reutilizando a imagem)                                                     |
| T04 | Publicar bot e site                                  | Comprovado        | `workloads.test.ts` (ping e pong sem porta pública; sem dois consumidores; site sem privilégios)                       |
| T05 | Derrubar o processo, recuperar e parar manualmente   | Comprovado        | `deploy-journey.test.ts` (recupera e registra o incidente; respeita a parada após reiniciar o worker)                  |
| T06 | Falhas repetidas                                     | Comprovado        | `workloads.test.ts` (suspende as tentativas e volta quando pedem); `restart-policy.test.ts` (intervalos)               |
| T07 | Worker interrompido entre reserva e promoção         | Comprovado        | `interruption.test.ts` (retoma sem duplicar instância, versão nem reserva)                                             |
| T08 | Webhook repetido, assinatura errada e outra branch   | Provedor simulado | `github.test.ts` (entregas forjadas e repetidas; uma publicação por serviço elegível)                                  |
| T09 | Dois pushes rápidos, antigo concluindo por último    | Provedor simulado | `github.test.ts` (mantém o commit mais novo)                                                                           |
| T10 | Acesso a outro workspace                             | Comprovado        | `api.test.ts` (esconde tudo de outro workspace, inclusive publicações e logs)                                          |
| T11 | Terminal autorizado, revogação e imagem sem shell    | Comprovado        | `api.test.ts` (terminal de uso único que fecha na revogação); `workloads.test.ts` (imagem sem shell)                   |
| T12 | Importar, rotacionar e excluir segredo               | Comprovado        | `api.test.ts` (nunca devolve o valor, nem após reversão); `redact.test.ts`; `dotenv.test.ts`                           |
| T13 | Retomar logs após interrupção                        | Comprovado        | `api.test.ts` (retoma o fluxo sem repetir e avisa quando parte do histórico saiu)                                      |
| T14 | Carga limitada e arquivo de tamanho conhecido        | Comprovado        | `workloads.test.ts` (CPU usada e tamanho gravado); `api.test.ts` (lacunas explícitas)                                  |
| T15 | Disputa pela última vaga do plano                    | Comprovado        | `api.test.ts` (só uma reserva aceita); `races.test.ts`                                                                 |
| T16 | Eventos de assinatura repetidos e fora de ordem      | Provedor simulado | `stripe.test.ts`; `api.test.ts` (simulação local)                                                                      |
| T17 | Mudar variável em homologação                        | Comprovado        | `workloads.test.ts` (variáveis e publicação de staging fora de produção)                                               |
| T18 | Domínio sem posse verificada e depois confirmado     | Provedor simulado | `api.test.ts` (rota só depois da verificação; a prova de DNS é simulada no modo local)                                 |
| T19 | Publicar, ler logs e reverter com teclado e celular  | Comprovado        | `keyboard-mobile.spec.ts`                                                                                              |
| T20 | Instalação em ambiente descartável seguindo o README | Comprovado        | cópia limpa, projeto Compose e prefixo próprios: instalação, `setup:local`, `dev`, `demo`, tipos, testes e build       |

Os arquivos de teste ficam em `tests/unit`, `tests/integration` e `tests/e2e`.

### Última execução completa

Em 30/12/2026, em Linux com Docker:

| Comando                 | Resultado         |
| ----------------------- | ----------------- |
| `pnpm lint`             | sem erros         |
| `pnpm typecheck`        | sem erros         |
| `pnpm test`             | 55 de 55 passaram |
| `pnpm build`            | concluído         |
| `pnpm build:site`       | concluído         |
| `pnpm test:integration` | 68 de 68 passaram |
| `pnpm test:e2e`         | 3 de 3 passaram   |

Também conferido nesta execução: todas as telas em 360, 768, 390 e 1440 px sem conteúdo cortado,
e a instalação limpa com outra instalação presente no mesmo computador.

## Requisitos

| Área                                   | Estado               | Observações                                                                                       |
| -------------------------------------- | -------------------- | ------------------------------------------------------------------------------------------------- |
| Contas, sessões, recuperação, convites | Comprovado           | E-mails vão para a caixa local; não há envio real                                                 |
| Login com GitHub                       | Depende de terceiros | Aparece só com `GITHUB_LOGIN_CLIENT_ID` e `GITHUB_LOGIN_CLIENT_SECRET`                            |
| Papéis, produção protegida e auditoria | Comprovado           | `permissions.test.ts`, `exposure.test.ts`                                                         |
| GitHub App e publicação por push       | Provedor simulado    | Falta instalar uma GitHub App real                                                                |
| Detecção da receita e do gerenciador   | Comprovado           | `detect.test.ts`, `github.test.ts`; o formulário foi conferido com respostas simuladas            |
| Receitas, Dockerfile próprio e limites | Comprovado           | Builder local; o builder isolado é opcional (`OXCLOUD_BUILDER`)                                   |
| Troca de versões e roteamento          | Comprovado           | `races.test.ts` cobre quedas nos piores momentos                                                  |
| Domínios próprios e HTTPS              | Provedor simulado    | Sem emissão de certificado; nenhum certificado é mostrado como ativo                              |
| Isolamento de rede das aplicações      | Comprovado           | `network.test.ts` (Linux com administrador; em outros casos o teste é marcado como ignorado)      |
| Logs, terminal e métricas              | Comprovado           | Latência e erros HTTP vêm do proxy local                                                          |
| Planos, cotas e assinaturas            | Provedor simulado    | Preços fictícios; falta validar com chaves de teste do Stripe                                     |
| Telas, temas e navegação por teclado   | Comprovado           | Jornada em Chromium; outros navegadores não foram testados                                        |
| Cena 3D, animações e trilha ambiente   | Verificado em tela   | Chromium sem placa de vídeo; `landing.spec.ts` cobre teclado, música sob comando e falta de WebGL |
| Integração contínua                    | Comprovado           | Os dois trabalhos passaram no GitHub, no pull request da plataforma                               |
| Página de apresentação estática        | Verificado em tela   | Início, documentação e 404 em 360, 390, 768 e 1440 px; ainda não publicada em um provedor         |

## Pendências e próximas ações

| Pendência                                        | Bloqueio concreto                        | Próxima ação                                                            |
| ------------------------------------------------ | ---------------------------------------- | ----------------------------------------------------------------------- |
| Publicar a página de apresentação                | Contato do botão e conta no provedor     | Seguir [Publicar a página](PUBLICAR-SITE.md)                            |
| Validar GitHub real                              | GitHub App e endereço público de webhook | Seguir [Integrações](INTEGRACOES.md#github-app) e publicar um push      |
| Validar Stripe em modo de teste                  | Chaves de teste                          | Seguir [Integrações](INTEGRACOES.md#stripe-em-modo-de-teste)            |
| HTTPS e domínios reais                           | Domínio e servidor com porta 443         | Configurar o proxy e testar a emissão                                   |
| Aceitar código de desconhecidos                  | Falta isolamento por máquina virtual     | Ver os pré-requisitos em [Segurança](SEGURANCA.md)                      |
| Cota rígida de disco                             | O motor de containers local não a impõe  | Usar armazenamento com cota por volume antes de prometer limite         |
| Modo de drenagem do agente                       | Não implementado                         | Parada controlada descrita em [Segurança](SEGURANCA.md)                 |
| Conferir a cena 3D e a trilha em aparelhos reais | Sem placa de vídeo nem saída de áudio    | Abrir a página inicial em um computador e um celular e ajustar o volume |

Para retomar o trabalho, rode os comandos de [Como reproduzir](#como-reproduzir) e comece pela
primeira linha desta tabela que não dependa de terceiros.
