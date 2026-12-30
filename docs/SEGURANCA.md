# Segurança e isolamento

## Quem pode o quê

Toda rota confere a sessão e a função no servidor. Um recurso de outro workspace responde 404,
como se não existisse. A suíte de integração percorre essas rotas com uma segunda conta.

Há papéis de workspace (proprietário, administrador, desenvolvedor e leitura), concessões por
projeto e, à parte, o papel de operação da plataforma, concedido somente pela linha de comando.
Leitura não vê logs, não abre terminal e não altera nada. As ações ficam na auditoria.

Produção é acesso sensível. Sem a concessão “publicar em produção”, um desenvolvedor não publica,
não controla, não muda configuração, variáveis ou regras de publicação desse ambiente, e não liga a
publicação automática por branch. Ambientes protegidos seguem a mesma regra.

## Contas

- Senhas com pelo menos 10 caracteres, guardadas por derivação lenta pela biblioteca de
  autenticação.
- Sessões em cookie `HttpOnly`, revogáveis uma a uma; trocar a senha encerra as demais.
- Limite de tentativas em entrada, cadastro e redefinição.
- Escritas do navegador exigem a origem do painel, e a API só responde ao seu próprio nome de
  host, o que bloqueia requisições forjadas e reassociação de DNS.
- O cadastro público fica desligado. A primeira conta exige um código gerado na instalação.
- A caixa de e-mail local, que mostra links de redefinição de senha, só existe quando painel e API
  usam endereços deste computador, e não responde a pedidos que chegam por um proxy ou túnel.

## Segredos

- Cifrados com AES-256-GCM; a chave mestra fica fora do banco. O registro a que o segredo
  pertence é autenticado junto, então um texto cifrado não pode ser movido para outro.
- A API nunca devolve o valor de um segredo salvo, apenas o nome.
- Os logs passam por um filtro que substitui os valores conhecidos. O filtro não reconhece um
  valor transformado pela aplicação (por exemplo, codificado).
- No build, segredos entram por montagem temporária, não por argumento, e não ficam nas camadas.
- A chave mestra pode ser trocada mantendo as anteriores em `OXCLOUD_PREVIOUS_MASTER_KEYS`.

## Containers

Cada instância roda:

- como usuário sem privilégios, sem capacidades do Linux e com `no-new-privileges`;
- nunca em modo privilegiado, sem o socket do Docker e sem montagens do host;
- com limites de CPU, memória (sem swap extra), número de processos e tamanho de log;
- em uma rede própria do ambiente, compartilhada apenas com o proxy e o verificador.

Sites estáticos rodam ainda com o sistema de arquivos somente para leitura.

Com o runner em Linux e com privilégio de administrador, regras de firewall impedem que as
aplicações abram conexões para redes privadas, para o endereço de metadados da nuvem e para o
próprio host. Sem privilégio, o filtro fica **desligado** e a área de operação mostra o estado.
As regras valem só para as redes criadas pela própria instalação (identificadas por
`OXCLOUD_RESOURCE_PREFIX`) e são recolocadas quando o agente inicia, então duas instalações no
mesmo computador não bloqueiam o tráfego uma da outra.

## Agente de execução

Só o runner fala com o Docker. Ele escuta em `127.0.0.1`, exige cada comando assinado com
HMAC, carimbo de tempo e número de uso único, aceita apenas operações tipadas sobre objetos com o
seu prefixo e recusa comandos de publicações ultrapassadas.

Quem controla o runner controla o Docker da máquina, o que equivale a controlar a máquina. Não
o exponha à rede.

## Código de terceiros

Repositórios, arquivos, mensagens de commit e logs são tratados como dados. Dockerfiles próprios
são conferidos antes do build: `VOLUME`, `ONBUILD`, referências a imagens internas da plataforma,
rede do host e modo inseguro são recusados. O download de código de um repositório tem limite de
tamanho, e a credencial de clone não entra no contexto, na imagem nem nos logs.

## Webhooks

GitHub e Stripe são autenticados pela assinatura sobre os bytes recebidos, com limite de tamanho,
antes de qualquer trabalho. Entregas repetidas são reconhecidas pelo identificador. O estado de
uma assinatura é sempre relido no provedor, então eventos fora de ordem convergem.

## O que não está resolvido

- **Isolamento de kernel.** Uma falha no kernel ou no motor atravessa os containers. Para código
  de desconhecidos seria preciso uma sandbox com kernel próprio (microVMs ou equivalente) e
  builds em máquinas descartáveis.
- **Build.** Por padrão os builds usam o daemon local, sem teto de CPU e memória (veja abaixo
  como limitar), e podem acessar a rede quando instalam dependências. Não há filtro de saída durante
  o build.
- **Recuperação durante um build.** Enquanto uma publicação do ambiente está em andamento, a versão
  que já está no ar não é reiniciada se cair. O tráfego volta quando a publicação termina.
- **Disco.** O uso é medido, sem limite imposto pelo motor.
- **Saída pública.** As aplicações podem acessar a internet; não há limite de banda.
- **HTTPS, e-mail e backup** não fazem parte desta versão.
- Nenhuma auditoria externa foi feita.

## Limitar os recursos dos builds

O builder padrão do Docker não aceita limites. Um builder próprio, em container, aceita:

```bash
docker buildx create --name oxcloud-builder --driver docker-container \
  --driver-opt memory=2g,memory-swap=2g,cpu-quota=200000,cpu-period=100000
```

Depois defina `OXCLOUD_BUILDER=oxcloud-builder` no `.env` e reinicie. Um build que passa do teto de
memória é encerrado. Esse builder baixa as imagens base por conta própria: em redes com certificado
próprio, informe-o com `--buildkitd-config`.

## Procedimentos de operação

### Revogar credenciais

| Credencial              | Como revogar                                                                                | Efeito                                                              |
| ----------------------- | ------------------------------------------------------------------------------------------- | ------------------------------------------------------------------- |
| Sessão de uma pessoa    | **Equipe e conta → Suas sessões**                                                           | encerra a sessão escolhida                                          |
| `OXCLOUD_AUTH_SECRET`   | novo valor no `.env` e reinício                                                             | encerra todas as sessões                                            |
| `OXCLOUD_RUNNER_SECRET` | novo valor no `.env` e reinício                                                             | o agente recusa o valor antigo                                      |
| `OXCLOUD_MASTER_KEY`    | nova chave, `OXCLOUD_MASTER_KEY_VERSION` maior e a antiga em `OXCLOUD_PREVIOUS_MASTER_KEYS` | novos segredos usam a nova; os já gravados ainda precisam da antiga |
| GitHub App              | gerar outra chave privada e outro segredo de webhook no GitHub                              | os antigos deixam de valer                                          |
| Stripe                  | trocar a chave e o segredo de webhook no Stripe                                             | os antigos deixam de valer                                          |
| `OXCLOUD_SETUP_TOKEN`   | apagar após criar a primeira conta                                                          | não cria outra conta sem convite                                    |

Segredo de aplicação que vazou: substitua o valor no painel, aplique e troque-o também no serviço que
o emitiu. Reverter uma versão não traz o valor antigo de volta.

### Parar o agente para manutenção

Não há um modo de drenagem automático. Para uma parada controlada:

1. Avise quem publica e espere não haver publicação em andamento (área de operação, “Trabalhos
   pendentes”).
2. Encerre o worker e depois o runner (`Ctrl+C` no `pnpm dev` encerra todos).
3. As aplicações continuam rodando e o proxy continua atendendo, mas sem reinício automático, coleta
   de logs ou métricas até o worker voltar.

Pedidos feitos com o worker parado ficam gravados no banco e são executados quando ele volta.

### Backup e restauração

O banco guarda contas, configurações, histórico e segredos cifrados. A chave mestra **não** está
nele: guarde `OXCLOUD_MASTER_KEY` à parte, ou o backup não abre os segredos.

```bash
C="docker compose --env-file .env -f infra/compose.yml exec -T postgres"
$C pg_dump -U oxcloud -Fc oxcloud > oxcloud.dump

# Teste a restauração em um banco separado.
$C createdb -U oxcloud oxcloud_restore_check
$C pg_restore -U oxcloud -d oxcloud_restore_check --no-owner --exit-on-error < oxcloud.dump
$C psql -U oxcloud -d oxcloud_restore_check -tAc 'select count(*) from deployments'
$C dropdb -U oxcloud oxcloud_restore_check
```

Volumes das aplicações e imagens construídas não entram nesse backup.
