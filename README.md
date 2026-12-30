![OxCloud: do código ao ar](docs/images/banner.webp)

# OxCloud

Plataforma de hospedagem para bots, APIs e sites. Publique um exemplo ou um repositório do
GitHub, acompanhe o build e os logs ao vivo, receba um endereço e volte a uma versão anterior
quando precisar. A candidata só recebe tráfego depois de passar na verificação de saúde: se ela
falhar, a versão que está no ar continua atendendo.

Esta versão roda em uma máquina, com Docker. Ela **não está pronta para produção** (veja
[Limites desta versão](#limites-desta-versão)).

![Painel de um serviço publicado](docs/images/servico.webp)

## O que há aqui

- Publicação com etapas visíveis: obter código, construir, iniciar, verificar e promover.
- Receitas para Node.js, Python e sites estáticos, ou o Dockerfile do repositório. A receita, o
  gerenciador de pacotes e os comandos são sugeridos pelos arquivos e podem ser ajustados.
- Reversão que reutiliza a imagem guardada, sem construir de novo.
- Logs ao vivo com busca e exportação, terminal sem privilégios dentro do container e métricas
  de CPU, memória, disco e requisições, com lacunas explícitas quando não há amostra.
- Variáveis e segredos cifrados, que não podem ser lidos depois de salvos.
- Recuperação automática com intervalos crescentes, incidentes e linha do tempo.
- Projetos, ambientes de produção e homologação, equipes, papéis, convites e auditoria.
- Planos com cotas, assinatura simulada ou Stripe em modo de teste.
- Domínios próprios com prova de propriedade (simulada no modo local).
- Cena 3D na página inicial, no acesso e na página não encontrada, com trilha ambiente criada no
  próprio navegador e desligada até alguém apertar **Música**. Com a preferência por menos
  movimento a cena fica parada; sem WebGL, entra uma imagem.

![Publicação recusada com a versão anterior ainda no ar](docs/images/publicacao-falha.webp)

![Logs de construção, plataforma e execução no mesmo lugar](docs/images/logs.webp)

![Comparação entre duas publicações](docs/images/comparacao.webp)

## Requisitos

- Node.js 22.12 ou mais novo e pnpm 10.28 (`corepack enable` instala a versão do projeto).
- Docker Engine com os plugins `compose` e `buildx`.
- Portas livres em `127.0.0.1`: 3000, 4000, 4100, 8080, 9100 a 9119, 55432 e 56379.

Os testes foram executados em Linux. No Windows, rode tudo dentro do WSL 2, com o Docker ligado
nele; o Windows sem WSL não foi testado. O filtro que impede as aplicações de alcançar redes
privadas exige Linux e um runner com privilégio de administrador; sem isso ele fica desligado, e
o estado aparece na área de operação.

## Começar

```bash
pnpm install --frozen-lockfile
pnpm setup:local   # cria o .env com segredos novos, sobe PostgreSQL e Redis, aplica migrations
pnpm dev           # runner, worker, API e painel juntos
```

Abra <http://localhost:3000> e crie a primeira conta. O código de configuração pedido no
cadastro está no `.env`, em `OXCLOUD_SETUP_TOKEN`. Não há senha padrão, e o cadastro público fica
desligado depois da primeira conta.

### Primeiro deploy pelo painel

1. Em **Projetos**, crie um projeto.
2. Dentro dele, escolha **Nova aplicação**, o exemplo **API de placar** e avance até **Publicar**.
3. Acompanhe as etapas e os logs. Ao terminar, abra o endereço gerado:
   `http://<nome>.apps.localhost:8080` ou o endereço em `127.0.0.1` mostrado ao lado.
4. Na página do serviço, escolha a versão **Falha de prontidão** e publique: a tentativa falha e
   a `v1` continua respondendo.
5. Publique a `v2` e depois use **Reverter** na aba **Deploys**.

Nem todo sistema resolve `*.apps.localhost`. O endereço em `127.0.0.1` funciona sempre.

### O mesmo percurso pela linha de comando

Com o `pnpm dev` rodando, em outro terminal:

```bash
pnpm demo
```

O comando publica a `v1`, a versão com defeito, a `v2`, reverte para a `v1` e confere por HTTP
qual versão responde. Ele termina com erro se o endereço entregar outra coisa. Numa instalação
nova, ele cria a primeira conta; em uma que já tem contas, informe
`OXCLOUD_DEMO_EMAIL` e `OXCLOUD_DEMO_PASSWORD`.

## Endereços locais

| O quê                 | Onde                                                     |
| --------------------- | -------------------------------------------------------- |
| Painel                | <http://localhost:3000>                                  |
| API                   | <http://localhost:4000>                                  |
| Descrição OpenAPI     | <http://localhost:4000/v1/openapi.json>                  |
| Aplicações publicadas | `http://<nome>.apps.localhost:8080` e portas 9100 a 9119 |
| Caixa de e-mail local | <http://localhost:3000/caixa-local>                      |

Não há serviço de e-mail: redefinições de senha aparecem na caixa local, e o link de um convite é
mostrado a quem convida.

## Comandos

| Comando                       | O que faz                                                             |
| ----------------------------- | --------------------------------------------------------------------- |
| `pnpm lint`                   | Biome em todo o repositório                                           |
| `pnpm typecheck`              | TypeScript estrito                                                    |
| `pnpm test`                   | Testes unitários                                                      |
| `pnpm test:integration`       | Testes com PostgreSQL, Redis e Docker reais (pare o `pnpm dev` antes) |
| `pnpm test:e2e`               | Jornada no navegador, com teclado e tela de celular                   |
| `pnpm build`                  | Build do painel e dos servidores                                      |
| `pnpm build:site`             | Página de apresentação em arquivos estáticos                          |
| `pnpm user:create`            | Cria uma conta com o cadastro público fechado                         |
| `pnpm operator:grant <email>` | Dá acesso à área de operação da plataforma                            |

Antes do primeiro `pnpm test:e2e`, instale o navegador com
`pnpm exec playwright install chromium`.

## Configuração

Copie nada à mão: `pnpm setup:local` cria o `.env` a partir do [.env.example](.env.example) e
preenche somente o que estiver vazio. Integrações opcionais:

- [GitHub App](docs/INTEGRACOES.md#github-app) para publicar repositórios e reagir a pushes.
- [Stripe em modo de teste](docs/INTEGRACOES.md#stripe-em-modo-de-teste). Sem chaves, vale a
  simulação local, que não cobra nada.
- [Proxy e domínios](docs/INTEGRACOES.md#proxy-e-domínios).

## Documentação

- [Arquitetura](docs/ARQUITETURA.md)
- [Segurança e isolamento](docs/SEGURANCA.md)
- [API HTTP](docs/API.md)
- [Integrações](docs/INTEGRACOES.md)
- [Publicar a página de apresentação](docs/PUBLICAR-SITE.md)
- [Roteiro de demonstração](docs/DEMONSTRACAO.md)
- [Progresso e testes](docs/PROGRESSO.md)

## Limites desta versão

- Um único nó. Não há alta disponibilidade, migração entre máquinas nem backup automático.
- Containers isolam processos, mas compartilham o kernel. Não hospede código de desconhecidos.
- Sem HTTPS próprio nem emissão de certificados: o proxy local atende em HTTP.
- A cota de disco é medida e exibida, mas o limite de escrita de cada container não é imposto
  pelo motor.
- GitHub e Stripe foram testados contra servidores locais que imitam o contrato. Falta validar
  com contas reais.
- Os preços e limites dos planos são fictícios.

## Parar e remover

`Ctrl+C` encerra o `pnpm dev`. As aplicações publicadas continuam rodando em containers. Para
desligar o banco e a fila sem perder dados:

```bash
docker compose --env-file .env -f infra/compose.yml stop
```

Para apagar **todos** os dados locais, acrescente `down -v` no lugar de `stop` e remova os
containers cujo nome começa com `oxc-`.
