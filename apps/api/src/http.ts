import { LIMITS } from '@oxcloud/config';
import type { ApiErrorBody } from '@oxcloud/contracts';
import { DomainError, RunnerError, RunnerUnavailableError, sha256 } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, eq } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { hasZodFastifySchemaValidationErrors } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { ApiContext } from './context.ts';

export const idParam = z.object({ id: z.uuid() });
export const pageQuery = z.object({
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(LIMITS.api.pageSize),
});

export interface Cursor {
  at: Date;
  id: string;
}

export function encodeCursor(at: Date, id: string | number): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
}

export function decodeCursor(value: string | undefined): Cursor | null {
  if (!value) return null;
  const [at, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  const date = new Date(at ?? '');
  if (!id || Number.isNaN(date.getTime())) {
    throw new DomainError('VALIDATION', 'Cursor inválido.', 422, 'cursor');
  }
  return { at: date, id };
}

/** Takes one row beyond the limit to know whether another page exists. */
export function page<T>(rows: T[], limit: number, cursorOf: (row: T) => string) {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? cursorOf(items.at(-1)!) : null };
}

function errorBody(request: FastifyRequest, code: string, message: string, field?: string): ApiErrorBody {
  return { error: { code, message, field, requestId: request.id } };
}

export function registerErrorHandling(app: FastifyInstance) {
  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send(errorBody(request, 'NOT_FOUND', 'Rota não encontrada.')),
  );
  app.setErrorHandler((error, request, reply) => {
    if (error instanceof DomainError) {
      return reply.status(error.status).send(errorBody(request, error.code, error.message, error.field));
    }
    if (hasZodFastifySchemaValidationErrors(error)) {
      const [issue] = error.validation;
      const field = issue?.instancePath.replace(/^\//, '').replaceAll('/', '.') || undefined;
      return reply
        .status(422)
        .send(errorBody(request, 'VALIDATION', issue?.message ?? 'Dados inválidos.', field));
    }
    if (error instanceof z.ZodError) {
      const [issue] = error.issues;
      return reply
        .status(422)
        .send(errorBody(request, 'VALIDATION', issue!.message, issue!.path.join('.') || undefined));
    }
    if (error instanceof RunnerUnavailableError) {
      return reply
        .status(503)
        .send(errorBody(request, error.code, 'O agente de execução está indisponível.'));
    }
    if (error instanceof RunnerError) {
      return reply.status(502).send(errorBody(request, error.code, error.message));
    }
    const status = (error as { statusCode?: number }).statusCode;
    if (status && status < 500) {
      const message = status === 413 ? 'O conteúdo enviado é grande demais.' : 'Requisição inválida.';
      return reply.status(status).send(errorBody(request, 'BAD_REQUEST', message));
    }
    // Details stay in the server log; the response only carries the correlation id.
    console.error(`[api] ${request.id} ${request.method} ${request.routeOptions.url}`, error);
    return reply
      .status(500)
      .send(errorBody(request, 'INTERNAL', 'Erro interno. Informe o identificador da requisição.'));
  });
}

/**
 * Runs an operation once per idempotency key. A repeated request receives the
 * stored answer; the same key with a different body is refused.
 */
export async function idempotent(
  ctx: ApiContext,
  request: FastifyRequest,
  reply: FastifyReply,
  actorId: string,
  run: () => Promise<{ status: number; body: unknown }>,
) {
  const key = request.headers['idempotency-key'];
  if (typeof key !== 'string') {
    const result = await run();
    return reply.status(result.status).send(result.body);
  }
  if (key.length < 8 || key.length > 100) {
    throw new DomainError('VALIDATION', 'Idempotency-Key deve ter de 8 a 100 caracteres.', 422);
  }
  const records = schema.idempotencyRecords;
  const operation = `${request.method} ${request.url}`;
  const requestHash = sha256(JSON.stringify(request.body ?? null));
  const where = and(eq(records.actorId, actorId), eq(records.operation, operation), eq(records.key, key));

  const claimed = await ctx.db
    .insert(records)
    .values({ actorId, operation, key, requestHash })
    .onConflictDoNothing()
    .returning();
  if (claimed.length === 0) {
    const [existing] = await ctx.db.select().from(records).where(where);
    if (existing && existing.requestHash !== requestHash) {
      throw new DomainError('IDEMPOTENCY_MISMATCH', 'Esta chave já foi usada com outro conteúdo.', 422);
    }
    if (!existing?.status) {
      throw new DomainError('IN_PROGRESS', 'A operação ainda está sendo processada.');
    }
    return reply.status(existing.status).header('idempotent-replayed', 'true').send(existing.response);
  }
  try {
    const result = await run();
    await ctx.db.update(records).set({ status: result.status, response: result.body }).where(where);
    return reply.status(result.status).send(result.body);
  } catch (error) {
    await ctx.db.delete(records).where(where);
    throw error;
  }
}
