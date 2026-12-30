# Integrações

Nenhuma é necessária para usar os exemplos. Guarde as chaves somente no `.env` local e reinicie
o `pnpm dev` depois de alterá-lo.

## GitHub App

O GitHub precisa alcançar **uma única rota**: `POST /v1/webhooks/github`. Em uma máquina local, use
um túnel da sua escolha que encaminhe somente esse caminho para a porta 4000, e mantenha `API_URL` e
`PANEL_URL` em `localhost`. Os endereços de retorno (callback e setup) são abertos pelo seu próprio
navegador, então continuam locais. Expor sua máquina à internet é uma decisão sua; o modo local não
foi preparado para ficar exposto.

1. Em GitHub, **Settings → Developer settings → GitHub Apps → New GitHub App**.
2. Preencha:
   - **Callback URL:** `<API_URL>/v1/github/callback`
   - **Setup URL:** `<API_URL>/v1/github/setup`
   - **Webhook URL:** `<endereço público do túnel>/v1/webhooks/github`
   - **Webhook secret:** um valor longo e aleatório
3. Permissões de repositório, somente leitura: **Contents** e **Metadata**.
4. Eventos: **Push**. Os avisos de instalação são enviados automaticamente.
5. Gere o segredo de cliente e a chave privada.
6. Preencha no `.env`:

```bash
GITHUB_APP_ID=
GITHUB_APP_SLUG=
GITHUB_APP_CLIENT_ID=
GITHUB_APP_CLIENT_SECRET=
GITHUB_APP_PRIVATE_KEY_BASE64=   # base64 -w0 chave.pem
GITHUB_WEBHOOK_SECRET=
```

No painel, abra **Equipe e conta**, conecte o GitHub e escolha os repositórios. A ligação só é
aceita depois que o GitHub confirma que a pessoa tem acesso àquela instalação.

Comportamentos úteis de saber:

- cada push publica os serviços que seguem aquela branch, um por serviço, inclusive em
  monorepos (cada um com o seu diretório raiz);
- um push só é publicado se o commit ainda for a ponta da branch;
- um serviço parado à mão não é religado por um push;
- instalação suspensa ou removida deixa de publicar.

## Stripe em modo de teste

Sem chaves, o modo local usa uma simulação identificada como tal, que não cobra nada.

1. Na conta Stripe, ative o **modo de teste**.
2. Crie dois produtos com preço mensal em BRL, para os planos Pro e Equipe.
3. Preencha no `.env`:

```bash
STRIPE_SECRET_KEY=      # chave secreta de teste
STRIPE_PRICE_PRO=
STRIPE_PRICE_TEAM=
STRIPE_WEBHOOK_SECRET=
```

4. Para receber os eventos localmente, com a CLI do Stripe:

```bash
stripe listen --forward-to localhost:4000/v1/webhooks/stripe
```

O comando mostra o valor de `STRIPE_WEBHOOK_SECRET`. Eventos usados:
`checkout.session.completed`, `customer.subscription.*` e `invoice.*`.

O preço é escolhido no servidor. Voltar da página de pagamento não muda o plano: só a
notificação assinada muda, depois de reler o estado no Stripe.

Um workspace paga uma assinatura só. Se uma segunda for paga (por exemplo, em duas abas), ela é
cancelada na hora e registrada na auditoria como `billing.duplicate_canceled`. A primeira cobrança
dessa duplicata pode precisar de estorno, feito no painel do Stripe.

## Proxy e domínios

O runner cria o container `oxc-proxy` (Caddy) e é o único que o configura. Ele publica somente em
`127.0.0.1`:

- porta `APPS_HTTP_PORT` (8080): roteia por nome de host, `<nome>.APPS_DOMAIN`;
- portas `APPS_LOOPBACK_PORT_START` a `APPS_LOOPBACK_PORT_END`: uma por ambiente.

Cada resposta traz `X-OxCloud-Deployment`, com o identificador da publicação que atendeu.

**Domínios próprios.** A rota só é criada depois que o registro TXT de prova é encontrado. No
modo local, o botão de simulação cria o registro apenas dentro da plataforma; nenhum DNS real é
alterado.

**Colocar na internet** não é coberto por esta versão: seria preciso um proxy de borda com
HTTPS na frente do painel, da API e das aplicações, `OXCLOUD_MODE=production`, um serviço de
e-mail e a revisão dos limites descritos em [SEGURANCA.md](SEGURANCA.md).
