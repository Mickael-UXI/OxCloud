# Arquitetura

## Componentes

| Processo | Pasta                 | Responsabilidade                                                                   |
| -------- | --------------------- | ---------------------------------------------------------------------------------- |
| Painel   | `apps/web`            | Next.js. Só fala com a API.                                                        |
| API      | `apps/api`            | Fastify. Autenticação, autorização, validação e gravação de pedidos.               |
| Worker   | `apps/worker`         | Executa publicações, reconcilia o estado, coleta logs e métricas, aplica retenção. |
| Runner   | `apps/runner`         | **Único** processo que fala com o Docker. Recebe comandos assinados.               |
| Proxy    | container `oxc-proxy` | Caddy, criado e configurado pelo runner.                                           |

Pacotes compartilhados: `packages/config` (ambiente, limites e planos), `packages/contracts`
(esquemas e assinatura dos comandos), `packages/core` (regras de domínio) e `packages/db`
(esquema Drizzle e migrations).

PostgreSQL guarda o estado; Redis com BullMQ entrega as tarefas e os avisos em tempo real. O
PostgreSQL é a fonte da verdade: a fila pode ser reconstruída a partir dele.

## Do push à promoção

```mermaid
sequenceDiagram
    autonumber
    participant G as GitHub
    participant A as API
    participant D as PostgreSQL
    participant Q as Fila
    participant W as Worker
    participant R as Runner
    participant P as Proxy

    G->>A: push assinado (X-Hub-Signature-256)
    A->>A: confere a assinatura sobre os bytes recebidos
    A->>D: grava a entrega (identificador único)
    A->>Q: enfileira o processamento
    A-->>G: 202
    Q->>W: entrega
    W->>G: confirma que o SHA ainda é a ponta da branch
    W->>D: cria a publicação e reserva capacidade
    Q->>W: publicação
    W->>D: obtém a trava do ambiente (token crescente)
    W->>G: baixa o código daquele SHA
    W->>R: construir
    R-->>W: imagem (logs em fluxo)
    W->>R: iniciar a candidata
    W->>R: verificar prontidão
    alt candidata pronta
        W->>R: apontar a rota para a candidata
        R->>P: recarrega a configuração
        W->>R: confirmar quem responde pelo proxy
        W->>D: registra a versão ativa
        W->>R: drenar e remover a anterior
    else falhou
        W->>R: remover a candidata
        W->>D: registra o motivo; a rota não muda
    end
```

## Concorrência

- **Uma publicação por ambiente de cada vez.** A trava tem prazo, é renovada e carrega um token
  que só cresce. O runner recusa comandos com token antigo, então um worker que ficou para trás
  não consegue agir.
- **A mais nova vence.** Cada pedido aumenta a revisão de intenção do ambiente. Uma publicação
  antiga que termina depois é marcada como substituída e não é promovida.
- **Cotas sem corrida.** A reserva de vaga, CPU e memória acontece na mesma transação que cria a
  publicação, com o ambiente e o workspace travados.
- **Pedidos repetidos.** Criações aceitam `Idempotency-Key`. Entregas de webhook e eventos de
  cobrança têm identificador único.
- **Worker interrompido.** A tarefa é retomada. Se a queda foi durante a promoção, o worker lê no
  proxy quem está atendendo antes de decidir. Há um teste que mata o processo no meio.
- **Filas separadas.** Publicações usam uma fila própria: um build demorado não atrasa parar,
  remover ou processar um push.
- **Pedidos que não terminaram.** Cada pedido fica na caixa de saída até ser concluído. Se as
  tentativas da fila se esgotarem, ele é publicado de novo após dois minutos, por até 24 horas.
- **Depois da promoção.** Uma falha na limpeza não desfaz a versão confirmada. O reconciliador
  remove as instâncias que sobraram e devolve o endereço à versão ativa, se ele apontar para outra.

## Versões, reversão e estado desejado

Uma versão publicada guarda a imagem, a revisão de configuração e as referências das variáveis.
Reverter cria uma publicação nova que reutiliza a imagem, com os segredos **atuais**. Valores
revogados não voltam, e volumes e bancos externos não são revertidos.

O estado desejado (rodando ou parado) é separado do observado. Parar um serviço é uma decisão que
sobrevive a reinícios, e um push não o religa.

## Recuperação

O worker compara o desejado com o observado. Uma queda gera incidente e novas tentativas depois
de 2, 5, 15, 30 e 60 segundos, com variação aleatória. Vale também para o processo que continua
vivo mas deixa de responder à verificação de saúde. Ao chegar a cinco falhas em dez minutos as
tentativas param e o painel pede uma ação. O contador zera depois de dois minutos saudável. Os
valores ficam em `packages/config/src/limits.ts`.

Bots e serviços com volume são de instância única: a atual é encerrada antes de a nova iniciar,
com uma breve indisponibilidade, para que nunca haja dois consumidores ou dois escritores.

## Retenção

| Dado               | Regra                                                                         |
| ------------------ | ----------------------------------------------------------------------------- |
| Imagens            | a ativa e as cinco anteriores de cada ambiente                                |
| Logs               | 24 horas, 7 dias ou 30 dias, conforme o plano                                 |
| Métricas           | amostras brutas por 6 horas; depois, resumos de 5 minutos pelo prazo do plano |
| Auditoria          | 365 dias                                                                      |
| Segredos revogados | o material cifrado é apagado quando nenhuma instância o usa                   |

## Limites da versão local

- Capacidade do nó: 8 vCPU e 12 GiB para reservas, mais uma folga para a troca de versões.
- Build: 10 minutos, 100 MiB e 10 mil arquivos de contexto.
- Log: 8 KiB por linha e 500 linhas por segundo por instância; o excesso é contado e avisado.
- Um runner, um nó. Separar o runner em outra máquina é possível pelo contrato assinado, mas
  exigiria levar o código-fonte até ele, o que hoje é feito por uma pasta compartilhada.
