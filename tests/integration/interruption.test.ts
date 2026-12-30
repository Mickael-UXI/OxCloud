import { findExample, serviceSettingsSchema } from '@oxcloud/contracts';
import { createApplication, requestDeployment } from '@oxcloud/core';
import { schema } from '@oxcloud/db';
import { and, eq, isNull } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOwner, type Platform, probeServices, startPlatform, waitFor } from './harness.ts';

const services = await probeServices();
const TERMINAL = ['succeeded', 'failed', 'canceled', 'superseded'];

describe.skipIf(!services.data || !services.docker)('worker interrompido no meio da publicação', () => {
  let platform: Platform;

  beforeAll(async () => {
    platform = await startPlatform();
  });

  afterAll(async () => {
    await platform?.destroy();
  });

  it('retoma sem duplicar instância, versão nem reserva de capacidade', { timeout: 300_000 }, async () => {
    const owner = await createOwner(platform.db);
    const example = findExample('bot-ping')!;
    const source = { kind: 'example' as const, exampleId: example.id, variant: 'v1' };
    const { environment } = await platform.db.transaction((tx) =>
      createApplication(tx, {
        ...owner,
        actorId: owner.userId,
        name: 'Bot interrompido',
        type: 'bot',
        source,
        settings: serviceSettingsSchema.parse(example.settings),
        ring: platform.ring,
        portRange: platform.portRange,
      }),
    );

    await platform.stopWorker();
    const first = platform.spawnWorker();
    const requested = await platform.db.transaction((tx) =>
      requestDeployment(tx, {
        environmentId: environment.id,
        actorId: owner.userId,
        trigger: 'manual',
        source,
      }),
    );
    const load = async () =>
      (
        await platform.db.select().from(schema.deployments).where(eq(schema.deployments.id, requested.id))
      )[0]!;

    // A bot spends a few seconds being watched, which is a wide window to interrupt.
    await waitFor(async () => (await load()).status === 'checking', {
      label: 'verificação',
      intervalMs: 100,
    });
    first.kill('SIGKILL');
    expect((await load()).status).toBe('checking');

    await platform.resumeWorker();
    const result = await waitFor(
      async () => {
        const row = await load();
        return TERMINAL.includes(row.status) ? row : null;
      },
      { label: 'retomada', timeoutMs: 180_000 },
    );
    expect(result.errorMessage).toBeNull();
    expect(result.status).toBe('succeeded');

    expect(await platform.worker.ctx.runner.list(environment.id)).toHaveLength(1);
    const releases = await platform.db
      .select()
      .from(schema.releases)
      .where(eq(schema.releases.environmentId, environment.id));
    expect(releases).toHaveLength(1);
    const held = await platform.db
      .select()
      .from(schema.resourceReservations)
      .where(
        and(
          eq(schema.resourceReservations.environmentId, environment.id),
          isNull(schema.resourceReservations.releasedAt),
        ),
      );
    expect(held.map((row) => row.kind)).toEqual(['service']);
  });
});
