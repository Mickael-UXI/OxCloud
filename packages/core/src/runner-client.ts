import type {
  BuildEvent,
  BuildRequest,
  CreateInstance,
  Fence,
  HttpStats,
  InstanceInfo,
  InstanceStats,
  LogLine,
  ProbeResult,
  RouteCommand,
  RouteInfo,
  RunnerHealth,
} from '@oxcloud/contracts';
import { signRequest } from '@oxcloud/contracts/signing';

export class RunnerError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'RunnerError';
  }
}

/** The runner cannot be reached. The real state of its containers is unknown. */
export class RunnerUnavailableError extends RunnerError {
  constructor(cause: unknown) {
    super('RUNNER_UNAVAILABLE', 'O agente de execução não respondeu.', 503);
    this.cause = cause;
  }
}

async function* ndjson<T>(response: Response): AsyncGenerator<T> {
  let buffer = '';
  const decoder = new TextDecoder();
  for await (const chunk of response.body!) {
    buffer += decoder.decode(chunk as Uint8Array, { stream: true });
    let newline = buffer.indexOf('\n');
    while (newline !== -1) {
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      if (line.trim()) yield JSON.parse(line) as T;
      newline = buffer.indexOf('\n');
    }
  }
}

export function createRunnerClient(baseUrl: string, secret: string) {
  async function request(method: string, path: string, body?: unknown, signal?: AbortSignal) {
    const payload = body === undefined ? '' : JSON.stringify(body);
    let response: Response;
    try {
      response = await fetch(new URL(path, baseUrl), {
        method,
        headers: {
          ...signRequest(secret, method, path, payload),
          ...(payload ? { 'content-type': 'application/json' } : {}),
        },
        body: payload || undefined,
        signal,
      });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new RunnerUnavailableError(error);
    }
    if (!response.ok) {
      const failure = (await response.json().catch(() => null)) as {
        error?: { code: string; message: string };
      } | null;
      throw new RunnerError(
        failure?.error?.code ?? 'RUNNER_ERROR',
        failure?.error?.message ?? `O agente respondeu ${response.status}.`,
        response.status,
      );
    }
    return response;
  }

  const json = async <T>(method: string, path: string, body?: unknown, timeoutMs = 60_000) =>
    (await (await request(method, path, body, AbortSignal.timeout(timeoutMs))).json()) as T;

  return {
    baseUrl,
    secret,
    health: () => json<RunnerHealth>('GET', '/v1/health', undefined, 5_000),
    async *build(body: BuildRequest, signal: AbortSignal) {
      yield* ndjson<BuildEvent>(await request('POST', '/v1/builds', body, signal));
    },
    createInstance: (body: CreateInstance) => json<{ containerId: string }>('POST', '/v1/instances', body),
    inspect: (name: string) => json<InstanceInfo>('GET', `/v1/instances/${name}`, undefined, 10_000),
    list: (envId: string) => json<InstanceInfo[]>('GET', `/v1/instances?envId=${envId}`, undefined, 10_000),
    probe: (name: string, path: string, port: number) =>
      json<ProbeResult>('POST', `/v1/instances/${name}/probe`, { path, port }, 15_000),
    stop: (name: string, fence: Fence) => json('POST', `/v1/instances/${name}/stop`, { fence }),
    remove: (name: string, fence: Fence) => json('POST', `/v1/instances/${name}/remove`, { fence }),
    kill: (name: string, fence: Fence) => json('POST', `/v1/instances/${name}/kill`, { fence }),
    route: (body: RouteCommand) => json<RouteInfo>('PUT', `/v1/routes/${body.fence.envId}`, body),
    getRoute: (envId: string) => json<RouteInfo | null>('GET', `/v1/routes/${envId}`),
    /** Asks the proxy which deployment answers on a host. */
    verifyRoute: (envId: string, path: string) =>
      json<{ statusCode: number | null; deploymentId: string | null }>('POST', `/v1/routes/${envId}/verify`, {
        path,
      }),
    /** The last lines of an instance, without following it. */
    logTail: (name: string, lines: number) =>
      json<LogLine[]>('GET', `/v1/instances/${name}/log-tail?lines=${lines}`, undefined, 10_000),
    async *logs(name: string, since: string | null, signal: AbortSignal) {
      const query = since ? `?since=${encodeURIComponent(since)}` : '';
      yield* ndjson<LogLine>(await request('GET', `/v1/instances/${name}/logs${query}`, undefined, signal));
    },
    stats: (name: string, disk: boolean) =>
      json<InstanceStats>('GET', `/v1/instances/${name}/stats?disk=${disk ? '1' : '0'}`, undefined, 20_000),
    drainHttpStats: () => json<Record<string, HttpStats>>('POST', '/v1/http-stats/drain', {}),
    destroyEnvironment: (fence: Fence, removeVolumes: boolean) =>
      json('POST', `/v1/environments/${fence.envId}/destroy`, { fence, removeVolumes }),
    removeImage: (imageId: string) => json('POST', '/v1/images/remove', { imageId }),
  };
}

export type RunnerClient = ReturnType<typeof createRunnerClient>;
