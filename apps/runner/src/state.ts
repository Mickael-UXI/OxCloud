import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

export interface StoredRoute {
  hosts: string[];
  loopbackPort: number | null;
  instanceName: string | null;
  port: number | null;
  deploymentId: string | null;
  stopped: boolean;
}

interface Persisted {
  fences: Record<string, number>;
  routes: Record<string, StoredRoute>;
}

export class RunnerProblem extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = 'RunnerProblem';
  }
}

/** Fencing high-water marks and routes survive restarts of the agent. */
export async function openState(file: string) {
  let data: Persisted = { fences: {}, routes: {} };
  try {
    data = JSON.parse(await readFile(file, 'utf8')) as Persisted;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  let queue: Promise<void> = Promise.resolve();

  const save = () => {
    queue = queue.then(async () => {
      await mkdir(dirname(file), { recursive: true });
      await writeFile(`${file}.tmp`, JSON.stringify(data));
      await rename(`${file}.tmp`, file);
    });
    return queue;
  };

  return {
    /** Refuses a command issued by a holder that has since lost the environment. */
    async checkFence(envId: string, token: number): Promise<void> {
      const highest = data.fences[envId] ?? 0;
      if (token < highest) {
        throw new RunnerProblem('STALE_FENCE', 'Comando emitido por um trabalho que perdeu a vez.', 409);
      }
      if (token > highest) {
        data.fences[envId] = token;
        await save();
      }
    },
    routes: () => data.routes,
    async setRoute(envId: string, route: StoredRoute | null): Promise<void> {
      if (route) data.routes[envId] = route;
      else delete data.routes[envId];
      await save();
    },
  };
}

export type RunnerState = Awaited<ReturnType<typeof openState>>;
