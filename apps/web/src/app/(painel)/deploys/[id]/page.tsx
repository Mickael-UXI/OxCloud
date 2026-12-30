'use client';

import { useQuery } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { Celebration } from '@/components/fx/celebration';
import { LogsViewer } from '@/components/logs-viewer';
import { Pipeline } from '@/components/pipeline';
import { RollbackDialog } from '@/components/rollback-dialog';
import { environmentLabel, StatusBadge, triggerLabel } from '@/components/status';
import { ErrorNotice, Loading, PageHeader, Panel } from '@/components/ui';
import { useCommand } from '@/lib/actions';
import { api } from '@/lib/api';
import { formatBytes, formatDateTime, formatDuration, sourceLabel } from '@/lib/format';
import type { DeploymentDetail } from '@/lib/types';

const FINISHED = ['succeeded', 'failed', 'canceled', 'superseded'];

export default function DeploymentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { busy, run } = useCommand();
  const [rollback, setRollback] = useState<string | null>(null);
  const query = useQuery({
    queryKey: ['deployment', id],
    queryFn: () => api<DeploymentDetail>(`/v1/deployments/${id}`),
    refetchInterval: (state) =>
      state.state.data && FINISHED.includes(state.state.data.status) ? 10_000 : 1000,
  });
  const data = query.data;
  if (query.isLoading) return <Loading rows={5} />;
  if (!data) return <ErrorNotice error={query.error} onRetry={() => query.refetch()} />;

  const variables = [
    ...data.changes.variables.added.map((key) => `${key} adicionada`),
    ...data.changes.variables.changed.map((key) => `${key} alterada`),
    ...data.changes.variables.removed.map((key) => `${key} removida`),
  ];
  const total =
    data.startedAt && data.finishedAt
      ? new Date(data.finishedAt).getTime() - new Date(data.startedAt).getTime()
      : null;

  async function retry() {
    const created = await run<{ id: string }>('retry', `/v1/deployments/${id}/retry`, {
      accepted: 'Nova tentativa na fila.',
    });
    if (created) router.push(`/deploys/${created.id}`);
  }

  return (
    <>
      <Celebration subject={data.id} status={data.status} />
      <PageHeader
        title={`Publicação #${data.number}`}
        detail={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge state={data.status} />
            {data.isActive ? <StatusBadge state="active" label="No ar" /> : null}
            <Link href={`/ambientes/${data.environment.id}`}>
              {data.app.name}, {environmentLabel[data.environment.name]?.toLowerCase()}
            </Link>
          </span>
        }
      >
        {data.canCancel ? (
          <button
            type="button"
            className="btn"
            disabled={busy !== null}
            onClick={() =>
              run('cancel', `/v1/deployments/${id}/cancel`, { accepted: 'Cancelamento pedido.' })
            }
          >
            Cancelar publicação
          </button>
        ) : null}
        {data.canRetry ? (
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={retry}>
            Tentar novamente
          </button>
        ) : null}
        {data.releaseId && !data.isActive ? (
          <button type="button" className="btn" onClick={() => setRollback(data.releaseId)}>
            <RotateCcw size={16} aria-hidden /> Reverter para #{data.number}
          </button>
        ) : null}
      </PageHeader>

      {data.errorMessage ? (
        <div role="alert" className="mb-4 rounded-xl bg-danger-soft p-4 text-danger">
          <p className="break-words font-medium">{data.errorMessage}</p>
          <p className="mt-1 text-sm">
            {!data.environment.activeReleaseId ? 'Ainda não há versão no ar neste ambiente. ' : ''}
            Corrija a origem ou a configuração e publique de novo. Os logs desta publicação estão abaixo.
          </p>
        </div>
      ) : null}

      <div className="mb-4 grid gap-4 lg:grid-cols-[1.4fr_1fr]">
        <Panel
          title="Etapas"
          actions={<span className="text-[0.8125rem] text-muted">Total {formatDuration(total)}</span>}
        >
          <Pipeline steps={data.steps} />
          {data.steps.length === 0 ? <p className="text-muted">Aguardando na fila.</p> : null}
        </Panel>
        <Panel title="Detalhes">
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-sm">
            <dt className="text-muted">Origem</dt>
            <dd className="break-words">{sourceLabel(data.source)}</dd>
            <dt className="text-muted">Disparo</dt>
            <dd>
              {triggerLabel[data.trigger]}
              {data.actorName ? ` por ${data.actorName}` : ''}
            </dd>
            <dt className="text-muted">Na fila</dt>
            <dd>{formatDateTime(data.queuedAt)}</dd>
            <dt className="text-muted">Fim</dt>
            <dd>{formatDateTime(data.finishedAt)}</dd>
            <dt className="text-muted">Configuração</dt>
            <dd>Revisão {data.configNumber}</dd>
            <dt className="text-muted">Imagem</dt>
            <dd className="break-all font-mono text-[0.75rem]">
              {data.artifact ? data.artifact.imageId.replace('sha256:', '').slice(0, 16) : '—'}
              {data.artifact?.removedAt ? ` (removida)` : ''}
            </dd>
            <dt className="text-muted">Tamanho</dt>
            <dd>{data.artifact ? formatBytes(data.artifact.sizeBytes) : '—'}</dd>
          </dl>
          {data.previous && data.changes.settings.length + variables.length > 0 ? (
            <div className="mt-3 border-t border-border pt-3">
              <h3>Mudou desde #{data.previous.number}</h3>
              <ul className="mt-1 text-[0.8125rem]">
                {data.changes.settings.map((change) => (
                  <li key={change.field} className="break-all font-mono">
                    {change.field}: {String(change.from ?? '—')} → {String(change.to ?? '—')}
                  </li>
                ))}
                {variables.map((line) => (
                  <li key={line} className="font-mono">
                    {line}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </Panel>
      </div>

      <h2 className="mb-2">Logs desta publicação</h2>
      <LogsViewer environmentId={data.environment.id} deploymentId={data.id} />
      <RollbackDialog
        environmentId={data.environment.id}
        releaseId={rollback}
        onClose={() => setRollback(null)}
      />
    </>
  );
}
