# Exemplos executáveis

Fontes controladas pela plataforma, listadas em `packages/contracts/src/catalog.ts`. Cada variante é
uma sobreposição em `variants/<id>/` copiada por cima da base antes do build, então a versão exibida
vem do próprio artefato publicado.

| Exemplo       | O que demonstra                                                                        |
| ------------- | -------------------------------------------------------------------------------------- |
| `api-placar`  | API HTTP com `/healthz`, `/versao`, `/placar` e `X-Request-Id` registrado nos logs     |
| `bot-ping`    | Worker Python sem porta: responde `pong`, emite sinal de vida e encerra de forma limpa |
| `site-arcade` | Site estático responsivo                                                               |

## Usar o bot como base para um bot real do Discord

1. Adicione `discord.py` a um `requirements.txt` na raiz do projeto.
2. Substitua o gerador de eventos locais de `bot.py` pelo cliente do Discord.
3. Cadastre o token na aba **Variáveis** como segredo `DISCORD_TOKEN` e leia-o com
   `os.environ["DISCORD_TOKEN"]`. Nunca grave o token no repositório.

A plataforma confirma que o processo está vivo. A conexão com o Discord é responsabilidade do bot e
deve aparecer nos logs dele.
