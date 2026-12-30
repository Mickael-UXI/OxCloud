import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';

// The version comes from a file baked into the image, never from the platform.
const { version, ready } = JSON.parse(readFileSync(new URL('./version.json', import.meta.url), 'utf8'));
const port = Number(process.env.PORT ?? 3000);

const scores = [
  { jogador: 'Ana', pontos: 4200 },
  { jogador: 'Bruno', pontos: 3900 },
  { jogador: 'Clara', pontos: 3650 },
];

function route(path) {
  if (path === '/healthz') {
    return ready ? [200, 'ok'] : [503, 'indisponível: falha proposital desta variante de demonstração'];
  }
  if (path === '/versao') return [200, version];
  if (path === '/placar') return [200, { versao: version, placar: scores }];
  if (path === '/') return [200, { servico: 'API de placar', rotas: ['/healthz', '/versao', '/placar'] }];
  return [404, { erro: 'rota não encontrada' }];
}

const server = createServer((request, response) => {
  const started = process.hrtime.bigint();
  const incoming = request.headers['x-request-id'];
  const requestId = /^[\w-]{8,64}$/.test(incoming ?? '') ? incoming : randomUUID();
  const path = new URL(request.url, 'http://local').pathname;
  const [status, body] = route(path);
  const isText = typeof body === 'string';
  response.writeHead(status, {
    'content-type': isText ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8',
    'x-request-id': requestId,
  });
  response.end(isText ? body : JSON.stringify(body));
  if (path !== '/healthz') {
    const ms = Number(process.hrtime.bigint() - started) / 1e6;
    console.log(
      JSON.stringify({
        level: 'info',
        requestId,
        method: request.method,
        path,
        status,
        ms: Number(ms.toFixed(2)),
      }),
    );
  }
});

server.listen(port, '0.0.0.0', () => console.log(`API de placar ${version} ouvindo na porta ${port}`));

process.on('SIGTERM', () => {
  console.log('SIGTERM recebido, encerrando conexões');
  server.close(() => process.exit(0));
  server.closeIdleConnections();
});
