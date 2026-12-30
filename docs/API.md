# API HTTP

A descrição completa, gerada a partir do código, está em `GET /v1/openapi.json`.

## Convenções

- Base local: `http://localhost:4000`. Autenticação por cookie de sessão.
- Escritas feitas por navegador precisam do cabeçalho `Origin` do painel.
- Erros: `{ "error": { "code", "message", "requestId", "field"? } }`.
- Toda resposta traz `x-request-id`.
- Criar aplicação, publicar, tentar de novo, reverter, agir sobre o serviço e aplicar mudanças
  aceitam `Idempotency-Key`; repetir a chave devolve a mesma resposta.
- Listas longas são paginadas por cursor.
- Operações demoradas respondem 202 e são acompanhadas pelo recurso criado.

## Rotas

| Área        | Rotas                                                                                                                                                                                                            |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Conta       | `POST /v1/auth/sign-up/email`, `POST /v1/auth/sign-in/email`, `POST /v1/auth/sign-out`, `GET /v1/me`, `GET /v1/me/sessions`, `DELETE /v1/me/sessions/:id`, `POST /v1/me/reauthenticate`, `GET /v1/setup`         |
| Workspaces  | `POST /v1/workspaces`, `PATCH /v1/workspaces/:id`, `/v1/workspaces/:id/members`, `/v1/workspaces/:id/invitations`, `POST /v1/invitations/preview`, `POST /v1/invitations/accept`, `GET /v1/workspaces/:id/audit` |
| Projetos    | `GET` e `POST /v1/workspaces/:id/projects`, `DELETE /v1/projects/:id`, `/v1/projects/:id/grants`                                                                                                                 |
| Aplicações  | `GET /v1/catalog`, `GET` e `POST /v1/projects/:id/apps`, `GET` e `DELETE /v1/apps/:id`, `POST /v1/apps/:id/environments`                                                                                         |
| Ambientes   | `GET /v1/environments/:id`, `PATCH .../settings`, `PATCH .../policy`, `POST .../actions`, `POST .../apply`                                                                                                       |
| Publicações | `GET` e `POST /v1/environments/:id/deployments`, `GET /v1/deployments/:id`, `POST .../cancel`, `POST .../retry`                                                                                                  |
| Versões     | `GET /v1/environments/:id/releases`, `GET .../compare`, `GET .../rollbacks/preview`, `POST .../rollbacks`                                                                                                        |
| Variáveis   | `GET` e `PATCH /v1/environments/:id/variables`, `POST .../preview`, `POST .../import`                                                                                                                            |
| Observação  | `GET /v1/environments/:id/logs`, `.../logs/stream` (SSE), `.../logs/export`, `.../metrics`, `.../incidents`, `.../timeline`                                                                                      |
| Terminal    | `POST /v1/environments/:id/terminal-sessions`, `GET /v1/terminal?token=` (WebSocket)                                                                                                                             |
| Domínios    | `GET` e `POST /v1/environments/:id/domains`, `POST /v1/domains/:id/verify`, `DELETE /v1/domains/:id`                                                                                                             |
| GitHub      | `/v1/workspaces/:id/github...`, `GET /v1/github/setup`, `GET /v1/github/callback`, `POST /v1/webhooks/github`                                                                                                    |
| Cobrança    | `GET /v1/plans`, `/v1/workspaces/:id/billing...`, `POST /v1/webhooks/stripe`                                                                                                                                     |
| Operação    | `GET /v1/operator/overview`, `.../environments`, `.../workspaces`, `POST .../environments/:id/stop`                                                                                                              |

Somente fora do modo de produção: `GET /v1/dev/emails`, `POST /v1/domains/:id/simulate` e
`POST /v1/workspaces/:id/billing/simulation`.

## Campos que as telas usam

- `GET /v1/workspaces/:id/projects`: cada projeto traz a contagem de aplicações e ambientes e
  `people`, com nome e função de quem responde por ele. E-mails não são incluídos.
- `GET /v1/environments/:id/compare`: cada lado traz `buildMs` e `usage` (CPU média e pico de
  memória enquanto esteve no ar), ou nulo quando não há medição.
- `GET /v1/operator/overview`: inclui `failures` (incidentes em aberto) e `actions` (o que a
  operação fez, com autor e motivo).
- `GET /v1/workspaces/:id/github/:installationId/repositories` e `.../branches`: aceitam `query`
  e `page`; a busca percorre várias páginas e devolve `truncated` quando para antes do fim.
- `GET /v1/workspaces/:id/github/:installationId/detect?repo=&branch=&rootDir=&type=`: receita
  sugerida pelos arquivos da pasta. `runtime` nulo significa que não foi possível reconhecer.

## Exemplo

```bash
curl -s -c cookies.txt -H 'Origin: http://localhost:3000' -H 'Content-Type: application/json' \
  -d '{"email":"voce@exemplo.com","password":"sua-senha"}' \
  http://localhost:4000/v1/auth/sign-in/email

curl -s -b cookies.txt http://localhost:4000/v1/me
```

## Logs ao vivo

`GET /v1/environments/:id/logs` e `.../logs/export` aceitam `source`, `level`, `query`,
`deploymentId`, `instanceId` e o intervalo `from` e `to` (ISO 8601).

`GET /v1/environments/:id/logs/stream` envia eventos com `id` crescente. Ao reconectar, o
navegador manda `Last-Event-ID` e o envio continua dali. Se parte do intervalo já saiu da
retenção, chega um evento `gap`.
