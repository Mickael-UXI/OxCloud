import type { ServerResponse } from 'node:http';
import { LIMITS } from '@oxcloud/config';
import { LOG_SOURCES } from '@oxcloud/contracts';
import { can, logChannel } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, asc, desc, eq, gt, gte, ilike, lt, lte, type SQL } from 'drizzle-orm';
import type { FastifyRequest } from 'fastify';
import type { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { authorize, environmentAccess, findUser } from '../authz.ts';
import type { ApiContext } from '../context.ts';
import { idParam } from '../http.ts';

const { logEntries, logRetention } = schema;
const EXPORT_LIMIT = 10_000;

const filterQuery = z.object({
  source: z.enum(LOG_SOURCES).optional(),
  deploymentId: z.uuid().optional(),
  instanceId: z.uuid().optional(),
  level: z.enum(['error', 'warn', 'info', 'debug']).optional(),
  search: z.string().max(200).optional(),
  from: z.iso.datetime().optional(),
  to: z.iso.datetime().optional(),
});
type Filters = z.infer<typeof filterQuery>;

function conditions(environmentId: string, filters: Filters): SQL[] {
  const list: SQL[] = [eq(logEntries.environmentId, environmentId)];
  if (filters.source) list.push(eq(logEntries.source, filters.source));
  if (filters.deploymentId) list.push(eq(logEntries.deploymentId, filters.deploymentId));
  if (filters.instanceId) list.push(eq(logEntries.instanceId, filters.instanceId));
  if (filters.level) list.push(eq(logEntries.level, filters.level));
  // The search term is data, so its wildcard characters are matched literally.
  if (filters.search) list.push(ilike(logEntries.message, `%${filters.search.replace(/[\\%_]/g, '\\$&')}%`));
  if (filters.from) list.push(gte(logEntries.ts, new Date(filters.from)));
  if (filters.to) list.push(lte(logEntries.ts, new Date(filters.to)));
  return list;
}

const view = (row: typeof logEntries.$inferSelect) => ({
  id: row.id,
  ts: row.ts,
  source: row.source,
  stream: row.stream,
  level: row.level,
  message: row.message,
  truncated: row.truncated,
  deploymentId: row.deploymentId,
  instanceId: row.instanceId,
});

async function purgedUpTo(ctx: ApiContext, environmentId: string) {
  const [row] = await ctx.db.select().from(logRetention).where(eq(logRetention.environmentId, environmentId));
  return row?.purgedUpToId ?? 0;
}

/** One Redis subscription per environment, shared by every open stream. */
function createHub(ctx: ApiContext) {
  const listeners = new Map<string, Set<() => void>>();
  ctx.subscriber.on('message', (channel) => {
    for (const wake of listeners.get(channel) ?? []) wake();
  });
  return {
    async subscribe(channel: string, wake: () => void) {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
        await ctx.subscriber.subscribe(channel);
      }
      set.add(wake);
      return async () => {
        set.delete(wake);
        if (set.size === 0 && listeners.get(channel) === set) {
          listeners.delete(channel);
          await ctx.subscriber.unsubscribe(channel).catch(() => {});
        }
      };
    },
  };
}

function send(response: ServerResponse, event: string, data: unknown, id?: number) {
  const head = id === undefined ? '' : `id: ${id}\n`;
  return response.write(`${head}event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

export function logRoutes(ctx: ApiContext, shutdown: AbortSignal): FastifyPluginAsyncZod {
  const hub = createHub(ctx);

  /** Permission can be withdrawn while a stream is open. */
  async function stillAllowed(request: FastifyRequest, environmentId: string) {
    const user = await findUser(ctx, request);
    if (!user) return false;
    try {
      const { actor, environment } = await environmentAccess(
        { ctx, request, user, action: 'app.read' },
        environmentId,
      );
      return can(actor, 'app.logs', environment);
    } catch {
      return false;
    }
  }

  return async (app) => {
    app.get(
      '/v1/environments/:id/logs',
      {
        schema: {
          summary: 'Histórico de logs',
          params: idParam,
          querystring: filterQuery.extend({
            before: z.coerce.number().int().positive().optional(),
            after: z.coerce.number().int().min(0).optional(),
            limit: z.coerce.number().int().min(1).max(LIMITS.logs.maxPageSize).default(LIMITS.logs.pageSize),
          }),
        },
      },
      async (request) => {
        const check = await authorize(ctx, request, 'app.logs');
        const { environment } = await environmentAccess(check, request.params.id);
        const { before, after, limit, ...filters } = request.query;
        const where = conditions(environment.id, filters);
        if (before !== undefined) where.push(lt(logEntries.id, before));
        if (after !== undefined) where.push(gt(logEntries.id, after));
        const forward = after !== undefined && before === undefined;
        const rows = await ctx.db
          .select()
          .from(logEntries)
          .where(and(...where))
          .orderBy(forward ? asc(logEntries.id) : desc(logEntries.id))
          .limit(limit + 1);
        const hasMore = rows.length > limit;
        const entries = rows.slice(0, limit);
        if (!forward) entries.reverse();
        const purged = await purgedUpTo(ctx, environment.id);
        return {
          entries: entries.map(view),
          olderCursor: !forward && hasMore ? entries[0]!.id : null,
          // True when the reader asks for history that retention already removed.
          retentionGap: purged > 0 && ((after !== undefined && after < purged) || (!forward && !hasMore)),
        };
      },
    );

    app.get(
      '/v1/environments/:id/logs/stream',
      {
        schema: {
          summary: 'Logs ao vivo (SSE)',
          params: idParam,
          querystring: filterQuery.extend({ after: z.coerce.number().int().min(0).optional() }),
        },
      },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.logs');
        const { environment } = await environmentAccess(check, request.params.id);
        const { after, ...filters } = request.query;

        // The browser repeats the last received id when it reconnects on its own.
        const resume = Number(request.headers['last-event-id'] ?? after ?? Number.NaN);
        let cursor: number;
        if (Number.isInteger(resume) && resume >= 0) cursor = resume;
        else {
          const tail = await ctx.db
            .select({ id: logEntries.id })
            .from(logEntries)
            .where(and(...conditions(environment.id, filters)))
            .orderBy(desc(logEntries.id))
            .limit(LIMITS.logs.pageSize);
          cursor = tail.length > 0 ? tail.at(-1)!.id - 1 : 0;
        }

        reply.hijack();
        const response = reply.raw;
        response.writeHead(200, {
          'content-type': 'text/event-stream; charset=utf-8',
          'cache-control': 'no-store',
          connection: 'keep-alive',
          'x-accel-buffering': 'no',
          'access-control-allow-origin': ctx.env.PANEL_URL,
          'access-control-allow-credentials': 'true',
          'x-request-id': request.id,
        });
        response.write('retry: 2000\n\n');

        let open = true;
        let wake: (() => void) | null = null;
        let pending = true;
        const notify = () => {
          pending = true;
          wake?.();
        };
        const stop = () => {
          open = false;
          notify();
        };
        response.on('close', stop);
        response.on('error', stop);
        shutdown.addEventListener('abort', stop, { once: true });
        const unsubscribe = await hub.subscribe(logChannel(environment.id), notify);

        const purged = await purgedUpTo(ctx, environment.id);
        if (Number.isInteger(resume) && resume < purged) send(response, 'gap', { purgedUpTo: purged });
        send(response, 'ready', { cursor });

        let lastCheck = Date.now();
        let lastBeat = Date.now();
        try {
          while (open) {
            pending = false;
            const rows = await ctx.db
              .select()
              .from(logEntries)
              .where(and(...conditions(environment.id, filters), gt(logEntries.id, cursor)))
              .orderBy(asc(logEntries.id))
              .limit(LIMITS.logs.streamBatch);
            let drained = true;
            for (const row of rows) {
              drained = send(response, 'log', view(row), row.id);
              cursor = row.id;
            }
            // A slow reader must not make the server buffer without bound.
            if (!drained && open) {
              await new Promise<void>((resolve) => {
                const done = () => resolve();
                response.once('drain', done);
                response.once('close', done);
              });
            }
            const now = Date.now();
            if (now - lastCheck >= LIMITS.logs.revalidateMs) {
              lastCheck = now;
              if (!(await stillAllowed(request, environment.id))) {
                send(response, 'forbidden', { message: 'Seu acesso a estes logs foi retirado.' });
                break;
              }
            }
            if (now - lastBeat >= LIMITS.logs.heartbeatMs) {
              lastBeat = now;
              response.write(': ativo\n\n');
            }
            if (rows.length < LIMITS.logs.streamBatch && !pending && open) {
              await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, LIMITS.logs.streamPollMs);
                wake = () => {
                  clearTimeout(timer);
                  resolve();
                };
              });
              wake = null;
            }
          }
        } catch (error) {
          console.error(`[api] ${request.id} stream de logs`, error);
        } finally {
          await unsubscribe();
          response.end();
        }
      },
    );

    app.get(
      '/v1/environments/:id/logs/export',
      { schema: { summary: 'Exportar logs', params: idParam, querystring: filterQuery } },
      async (request, reply) => {
        const check = await authorize(ctx, request, 'app.logs');
        const { environment, app: application } = await environmentAccess(check, request.params.id);
        const rows = await ctx.db
          .select()
          .from(logEntries)
          .where(and(...conditions(environment.id, request.query)))
          .orderBy(desc(logEntries.id))
          .limit(EXPORT_LIMIT);
        const body = rows
          .reverse()
          .map((row) => `${row.ts.toISOString()} ${row.source}/${row.stream} ${row.message}`)
          .join('\n');
        return reply
          .header('content-type', 'text/plain; charset=utf-8')
          .header(
            'content-disposition',
            `attachment; filename="logs-${application.slug}-${environment.name}.txt"`,
          )
          .send(`${body}\n`);
      },
    );
  };
}
