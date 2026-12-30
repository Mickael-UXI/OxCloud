import { LIMITS } from '@oxcloud/config';
import type { CreateInstance, InstanceInfo, InstanceStats } from '@oxcloud/contracts';
import type Docker from 'dockerode';
import type { RunnerConfig } from './config.ts';
import { execIn, isConflict, isNotFound, isNotModified, LABELS } from './engine.ts';
import type { Networks } from './network.ts';
import { RunnerProblem } from './state.ts';

const EPOCH_ZERO = '0001-01-01T00:00:00Z';

export function createInstances(docker: Docker, config: RunnerConfig, networks: Networks) {
  const owned = (name: string) => {
    if (!name.startsWith(`${config.prefix}-app-`)) {
      throw new RunnerProblem('FORBIDDEN_TARGET', 'O alvo não é uma instância gerenciada.', 403);
    }
    return docker.getContainer(name);
  };

  async function inspect(name: string): Promise<InstanceInfo> {
    try {
      const info = await owned(name).inspect();
      const finished = info.State.FinishedAt;
      return {
        name,
        exists: true,
        containerId: info.Id,
        envId: info.Config.Labels[LABELS.env] ?? null,
        deploymentId: info.Config.Labels[LABELS.deployment] ?? null,
        running: info.State.Running,
        exitCode: info.State.Running ? null : info.State.ExitCode,
        oomKilled: info.State.OOMKilled,
        startedAt: info.State.StartedAt === EPOCH_ZERO ? null : info.State.StartedAt,
        finishedAt: finished === EPOCH_ZERO ? null : finished,
      };
    } catch (error) {
      if (!isNotFound(error)) throw error;
      return {
        name,
        exists: false,
        containerId: null,
        envId: null,
        deploymentId: null,
        running: false,
        exitCode: null,
        oomKilled: false,
        startedAt: null,
        finishedAt: null,
      };
    }
  }

  /** A command for one environment must never reach a container of another. */
  async function ofEnvironment(name: string, envId: string) {
    const info = await inspect(name);
    if (info.exists && info.envId !== envId) {
      throw new RunnerProblem('FORBIDDEN_TARGET', 'A instância pertence a outro ambiente.', 403);
    }
    return info;
  }

  async function list(envId: string): Promise<InstanceInfo[]> {
    const containers = await docker.listContainers({
      all: true,
      filters: { label: [`${LABELS.prefix}=${config.prefix}`, `${LABELS.env}=${envId}`] },
    });
    const names = containers.map((c) => c.Names[0]!.slice(1));
    return Promise.all(names.filter((n) => n.startsWith(`${config.prefix}-app-`)).map(inspect));
  }

  const volumeName = (envId: string) => `${config.prefix}-vol-${envId}`;

  async function create(request: CreateInstance): Promise<{ containerId: string }> {
    owned(request.name);
    const image = await docker
      .getImage(request.imageId)
      .inspect()
      .catch((error) => {
        if (isNotFound(error)) {
          throw new RunnerProblem('IMAGE_MISSING', 'A imagem desta versão não existe mais no nó.', 409);
        }
        throw error;
      });
    if (image.Config.Labels?.[LABELS.env] !== request.fence.envId) {
      throw new RunnerProblem('FORBIDDEN_TARGET', 'A imagem pertence a outro ambiente.', 403);
    }
    const networkName = await networks.ensure(request.fence.envId);
    const declared = /^(\d+)(:\d+)?$/.exec(image.Config.User ?? '');
    const user = declared && Number(declared[1]) > 0 ? image.Config.User! : `${LIMITS.container.nonRootUid}`;

    if (request.volumeMountPath) {
      await docker.createVolume({
        Name: volumeName(request.fence.envId),
        Labels: { [LABELS.prefix]: config.prefix, [LABELS.env]: request.fence.envId },
      });
    }
    const env = { ...request.env, ...(request.port ? { PORT: String(request.port) } : {}) };
    const staticSite = image.Config.Cmd?.[0] === '/usr/local/bin/oxc-static';
    try {
      const container = await docker.createContainer({
        name: request.name,
        Image: request.imageId,
        User: user,
        Env: Object.entries(env).map(([key, value]) => `${key}=${value}`),
        Labels: {
          [LABELS.prefix]: config.prefix,
          [LABELS.env]: request.fence.envId,
          [LABELS.deployment]: request.deploymentId,
        },
        Healthcheck: { Test: ['NONE'] },
        HostConfig: {
          NetworkMode: networkName,
          Memory: request.memoryMb * 1024 * 1024,
          MemorySwap: request.memoryMb * 1024 * 1024,
          NanoCpus: request.cpuMillis * 1_000_000,
          PidsLimit: LIMITS.container.pidsLimit,
          CapDrop: ['ALL'],
          SecurityOpt: ['no-new-privileges'],
          Privileged: false,
          Init: true,
          RestartPolicy: { Name: 'no' },
          ReadonlyRootfs: staticSite,
          Tmpfs: staticSite ? { '/tmp': `rw,noexec,nosuid,size=${LIMITS.container.tmpfsMb}m` } : undefined,
          LogConfig: {
            Type: 'json-file',
            Config: { 'max-size': LIMITS.container.logMaxSize, 'max-file': LIMITS.container.logMaxFiles },
          },
          Mounts: request.volumeMountPath
            ? [{ Type: 'volume', Source: volumeName(request.fence.envId), Target: request.volumeMountPath }]
            : [],
        },
      });
      await container.start();
      return { containerId: container.id };
    } catch (error) {
      if (!isConflict(error)) {
        await docker
          .getContainer(request.name)
          .remove({ force: true })
          .catch(() => {});
        throw new RunnerProblem('START_FAILED', `O container não iniciou: ${(error as Error).message}`, 500);
      }
      // A repeated request for the same attempt is harmless; anything else is a second copy.
      const existing = await ofEnvironment(request.name, request.fence.envId);
      if (existing.deploymentId !== request.deploymentId) {
        throw new RunnerProblem('NAME_TAKEN', 'Já existe uma instância com este nome.', 409);
      }
      await docker
        .getContainer(request.name)
        .start()
        .catch((failure) => {
          if (!isNotModified(failure)) throw failure;
        });
      return { containerId: existing.containerId! };
    }
  }

  async function stop(name: string, envId: string) {
    const info = await ofEnvironment(name, envId);
    if (!info.running) return;
    await owned(name)
      .stop({ t: LIMITS.deploy.stopTimeoutSec })
      .catch((error) => {
        if (!isNotModified(error) && !isNotFound(error)) throw error;
      });
  }

  async function remove(name: string, envId: string) {
    const info = await ofEnvironment(name, envId);
    if (!info.exists) return;
    // A process that cannot be asked to leave is still ended by the forced removal.
    await stop(name, envId).catch((error) => console.warn('[runner] parada:', (error as Error).message));
    await owned(name)
      .remove({ force: true, v: true })
      .catch((error) => {
        if (!isNotFound(error) && !/already in progress/i.test(error.message)) throw error;
      });
  }

  async function kill(name: string, envId: string) {
    const info = await ofEnvironment(name, envId);
    if (info.running) await owned(name).kill();
  }

  async function stats(name: string, disk: boolean): Promise<InstanceStats> {
    const container = owned(name);
    const raw = await container.stats({ stream: false });
    // A container that stopped between listing and reading answers without counters.
    if (!raw?.memory_stats || !raw.cpu_stats?.cpu_usage) {
      throw new RunnerProblem('NOT_RUNNING', 'A instância não está em execução.', 409);
    }
    const memory = raw.memory_stats as {
      usage?: number;
      limit?: number;
      stats?: { inactive_file?: number; total_inactive_file?: number };
    };
    // Same definition as `docker stats`: usage without reclaimable file cache.
    const cache = memory.stats?.total_inactive_file ?? memory.stats?.inactive_file ?? 0;
    let writableBytes: number | null = null;
    let volumeBytes: number | null = null;
    if (disk) {
      const info = (await container.inspect({ size: true } as object)) as unknown as {
        SizeRw?: number;
        Mounts: { Type: string; Destination: string }[];
      };
      writableBytes = info.SizeRw ?? 0;
      const volume = info.Mounts.find((mount) => mount.Type === 'volume');
      if (volume) {
        const usage = await execIn(docker, name, ['du', '-sk', volume.Destination]).catch(() => null);
        const kib = usage?.exitCode === 0 ? Number(usage.stdout.split(/\s+/)[0]) : Number.NaN;
        volumeBytes = Number.isFinite(kib) ? kib * 1024 : null;
      }
    }
    return {
      sampledAt: new Date().toISOString(),
      cpuTotalNs: raw.cpu_stats.cpu_usage.total_usage,
      memoryBytes: Math.max(0, (memory.usage ?? 0) - cache),
      memoryLimitBytes: memory.limit ?? 0,
      writableBytes,
      volumeBytes,
    };
  }

  async function destroyEnvironment(envId: string, removeVolume: boolean) {
    for (const info of await list(envId)) await remove(info.name, envId);
    if (removeVolume) {
      await docker
        .getVolume(volumeName(envId))
        .remove()
        .catch((error) => {
          if (!isNotFound(error)) throw error;
        });
    }
  }

  async function removeImage(imageId: string) {
    const image = await docker
      .getImage(imageId)
      .inspect()
      .catch((error) => {
        if (isNotFound(error)) return null;
        throw error;
      });
    if (!image) return;
    if (image.Config.Labels?.[LABELS.prefix] !== config.prefix) {
      throw new RunnerProblem('FORBIDDEN_TARGET', 'A imagem não é gerenciada por este agente.', 403);
    }
    // Rebuilding unchanged content yields the same image under a second tag, and Docker
    // refuses to delete such an image by identifier: it goes away with its last tag.
    const tags = (image.RepoTags ?? []).filter((tag) => tag.startsWith(`${config.prefix}-img/`));
    for (const reference of tags.length > 0 ? tags : [imageId]) {
      await docker.getImage(reference).remove({ force: false });
    }
  }

  async function managedCount() {
    const containers = await docker.listContainers({
      filters: { label: [`${LABELS.prefix}=${config.prefix}`, LABELS.env] },
    });
    return containers.length;
  }

  return {
    inspect,
    ofEnvironment,
    list,
    create,
    stop,
    remove,
    kill,
    stats,
    destroyEnvironment,
    removeImage,
    managedCount,
  };
}

export type Instances = ReturnType<typeof createInstances>;
