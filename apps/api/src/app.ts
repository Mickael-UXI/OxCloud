import { randomUUID } from 'node:crypto';
import cors from '@fastify/cors';
import swagger from '@fastify/swagger';
import websocket from '@fastify/websocket';
import { BRAND, type Env, LIMITS } from '@oxcloud/config';
import type { ApiErrorBody } from '@oxcloud/contracts';
import Fastify, { type FastifyRequest } from 'fastify';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { type ApiContext, createContext } from './context.ts';
import { registerErrorHandling } from './http.ts';
import { applicationRoutes } from './routes/apps.ts';
import { billingRoutes } from './routes/billing.ts';
import { deploymentRoutes } from './routes/deployments.ts';
import { domainRoutes } from './routes/domains.ts';
import { githubRoutes } from './routes/github.ts';
import { logRoutes } from './routes/logs.ts';
import { observabilityRoutes } from './routes/observability.ts';
import { operatorRoutes } from './routes/operator.ts';
import { sessionRoutes } from './routes/session.ts';
import { terminalRoutes } from './routes/terminal.ts';
import { variableRoutes } from './routes/variables.ts';
import { workspaceRoutes } from './routes/workspaces.ts';
import { useValidationMessages } from './validation-messages.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Server to server calls, authenticated by a signature instead of a browser session. */
const SIGNED_ROUTES = new Set(['/v1/webhooks/github', '/v1/webhooks/stripe']);

/** Host names this API answers to. Anything else may be a DNS rebinding attempt. */
function allowedHosts(apiUrl: string): Set<string> {
  const url = new URL(apiUrl);
  const hosts = new Set([url.host]);
  if (url.hostname === 'localhost') hosts.add(`127.0.0.1:${url.port}`);
  return hosts;
}

function refuse(request: FastifyRequest, code: string, message: string): ApiErrorBody {
  return { error: { code, message, requestId: request.id } };
}

useValidationMessages();

export async function buildApp(ctx: ApiContext) {
  const app = Fastify({
    logger: false,
    bodyLimit: LIMITS.api.maxBodyBytes,
    genReqId: () => randomUUID(),
    requestIdHeader: false,
  });
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  registerErrorHandling(app);

  const hosts = allowedHosts(ctx.env.API_URL);
  app.addHook('onRequest', async (request, reply) => {
    reply.header('x-request-id', request.id);
    reply.header('cache-control', 'no-store');
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    const path = request.url.split('?')[0]!;
    // Signed calls carry their own proof, so a tunnel can deliver them under any name.
    const signed = SIGNED_ROUTES.has(path);
    if (!signed && !hosts.has(request.headers.host ?? '')) {
      return reply.status(421).send(refuse(request, 'UNKNOWN_HOST', 'Endereço não reconhecido.'));
    }
    const { origin } = request.headers;
    // Browsers always declare the origin of a cross site write, which stops request forgery.
    if (!SAFE_METHODS.has(request.method) && !signed && origin && origin !== ctx.env.PANEL_URL) {
      return reply.status(403).send(refuse(request, 'BAD_ORIGIN', 'Origem não permitida.'));
    }
  });

  await app.register(cors, {
    origin: ctx.env.PANEL_URL,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PATCH', 'PUT', 'DELETE'],
    allowedHeaders: [
      'content-type',
      'idempotency-key',
      'last-event-id',
      'x-setup-token',
      'x-invitation-token',
    ],
    exposedHeaders: ['x-request-id', 'content-disposition'],
  });
  await app.register(websocket, { options: { maxPayload: 64 * 1024 } });
  await app.register(swagger, {
    openapi: {
      info: { title: `API da ${BRAND.name}`, version: '1.0.0' },
      servers: [{ url: ctx.env.API_URL }],
    },
    transform: jsonSchemaTransform,
  });

  const shutdown = new AbortController();
  app.addHook('preClose', async () => shutdown.abort());

  await app.register(sessionRoutes(ctx));
  await app.register(workspaceRoutes(ctx));
  await app.register(applicationRoutes(ctx));
  await app.register(deploymentRoutes(ctx));
  await app.register(logRoutes(ctx, shutdown.signal));
  await app.register(observabilityRoutes(ctx));
  await app.register(variableRoutes(ctx));
  await app.register(domainRoutes(ctx));
  await app.register(terminalRoutes(ctx));
  await app.register(billingRoutes(ctx));
  await app.register(githubRoutes(ctx));
  await app.register(operatorRoutes(ctx));
  app.get('/v1/openapi.json', { schema: { hide: true } }, async () => app.swagger());

  return app;
}

export async function startApi(env: Env) {
  const ctx = createContext(env);
  const app = await buildApp(ctx);
  const url = new URL(env.API_URL);
  // Loopback only: exposing the API is the job of a reverse proxy the operator sets up.
  await app.listen({ host: '127.0.0.1', port: Number(url.port) || 4000 });
  return {
    app,
    ctx,
    async close() {
      await app.close();
      await ctx.close();
    },
  };
}
