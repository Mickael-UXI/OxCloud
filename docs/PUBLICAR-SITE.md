# Publicar a página de apresentação

A página pública é um conjunto de arquivos estáticos: início, documentação e um botão
**Tenho interesse**. Não inclui o painel, a API nem os planos, e não coleta dados.

## Gerar os arquivos

```bash
pnpm install
SITE_CONTACT_URL="https://wa.me/SEU_NUMERO" pnpm build:site
```

`SEU_NUMERO` leva o DDI e o DDD, só com algarismos. Também vale
`mailto:voce@seudominio.com` ou o endereço https de um formulário. O resultado fica em
`apps/web/site/out`.

O contato aparece no código da página e qualquer visitante pode vê-lo. Use um número ou
e-mail que você aceite tornar público.

## Publicar no Cloudflare Pages

Os nomes dos botões no painel do Cloudflare podem mudar. A referência oficial é
[developers.cloudflare.com/pages](https://developers.cloudflare.com/pages/).

### Arrastando os arquivos

1. Crie uma conta gratuita em [dash.cloudflare.com](https://dash.cloudflare.com).
2. Em **Workers & Pages**, escolha **Create application** e depois a opção de arrastar e soltar
   arquivos.
3. Dê um nome ao projeto, envie a pasta `out` (ou o `.zip` dela) e publique.

O endereço já vem com HTTPS. Ele sai como `nome-do-projeto.pages.dev` ou, quando o Cloudflare
publica como Worker, `nome-do-projeto.sua-conta.workers.dev`. A parte `sua-conta` pode ser
trocada em **Workers & Pages**, no item **Your subdomain**, e vale para a conta toda. Para
atualizar, gere os arquivos de novo e envie outra vez.

### Ligando ao GitHub

Cada push na branch escolhida publica a página de novo.

| Campo                 | Valor                                    |
| --------------------- | ---------------------------------------- |
| Comando de build      | `pnpm build:site`                        |
| Pasta de saída        | `apps/web/site/out`                      |
| `SITE_CONTACT_URL`    | o link do botão                          |
| `NODE_VERSION`        | `22`                                     |
| `PNPM_VERSION`        | `10.28.0`                                |
| `SITE_URL` (opcional) | o endereço final, para a prévia de links |

## Depois de publicar

Abra o endereço no celular, toque em **Tenho interesse** e confirme que a conversa chega até
você.
