# Política de segurança

## Como relatar uma falha

Use o relato privado de vulnerabilidades do GitHub, no botão **Report a vulnerability** da aba
**Security** deste repositório. Não abra issue pública para falhas ainda sem correção.

Inclua, se puder: a versão ou o commit, os passos para reproduzir, o efeito observado e o que
você esperava que acontecesse. Não envie segredos, dados de terceiros nem resultados de testes
feitos em instalações que não são suas.

## Versões com correção

Somente a ramificação principal recebe correções.

## Escopo

A OxCloud executa código de quem a usa. Interessam especialmente:

- acesso a dados, logs, terminal ou containers de outro workspace;
- escape do container ou alcance, a partir de uma aplicação, do host, do banco, da fila ou do agente;
- leitura de segredos depois de salvos, inclusive em logs, imagens, auditoria ou exportações;
- webhooks aceitos sem assinatura válida;
- burla de papéis, convites, cotas ou cobrança.

## Limites conhecidos

O isolamento desta versão foi pensado para uso local ou por uma equipe que confia no código que
publica. Containers compartilham o kernel do host. Antes de hospedar código de terceiros
desconhecidos, leia [docs/SEGURANCA.md](docs/SEGURANCA.md).
