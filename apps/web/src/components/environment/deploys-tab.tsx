'use client';

import { LIMITS } from '@oxcloud/config/limits';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { RotateCcw } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { RollbackDialog } from '@/components/rollback-dialog';
import { StatusBadge, stepLabel, triggerLabel } from '@/components/status';
import { Empty, ErrorNotice, Loading, Modal } from '@/components/ui';
import { api } from '@/lib/api';
import { formatBytes, formatDateTime, formatDuration, sourceLabel } from '@/lib/format';
import type { DeploymentRow, EnvironmentDetail, ReleaseRow, RevisionDiff } from '@/lib/types';

interface Side {
  id: string;
  number: number;
  status: string;
  source: DeploymentRow['source'];
  imageId: string | null;
  configNumber: number;
  durationMs: number | null;
  buildMs: number | null;
  usage: { cpuPercentAvg: number | null; memoryPeakBytes: number | null } | null;
  failedStep: string | null;
}

interface Comparison {
  from: Side;
  to: Side;
  sameImage: boolean;
  changes: RevisionDiff;
}

function CompareDialog({
  environmentId,
  pair,
  onClose,
}: {
  environmentId: string;
  pair: [string, string] | null;
  onClose: () => void;
}) {
  const comparison = useQuery({
    queryKey: ['compare', environmentId, pair],
    queryFn: () =>
      api<Comparison>(`/v1/environments/${environmentId}/compare?from=${pair![0]}&to=${pair![1]}`),
    enabled: Boolean(pair),
  });
  const data = comparison.data;
  const rows: [string, (side: Side) => string][] = [
    ['Origem', (side) => sourceLabel(side.source)],
    ['Imagem', (side) => side.imageId?.replace('sha256:', '').slice(0, 12) ?? 'Sem imagem'],
    ['Configuração', (side) => `revisão ${side.configNumber}`],
    ['Tempo de build', (side) => formatDuration(side.buildMs)],
    ['Duração total', (side) => formatDuration(side.durationMs)],
    [
      'CPU média no ar',
      (side) =>
        side.usage?.cpuPercentAvg == null
          ? 'Sem medições'
          : `${side.usage.cpuPercentAvg.toLocaleString('pt-BR', { maximumFractionDigits: 1 })}% da cota`,
    ],
    [
      'Pico de memória no ar',
      (side) =>
        side.usage?.memoryPeakBytes == null ? 'Sem medições' : formatBytes(side.usage.memoryPeakBytes),
    ],
    ['Etapa com falha', (side) => (side.failedStep ? (stepLabel[side.failedStep] ?? side.failedStep) : '—')],
  ];
  const variables = data
    ? [
        ...data.changes.variables.added.map((key) => `${key} adicionada`),
        ...data.changes.variables.changed.map((key) => `${key} alterada`),
        ...data.changes.variables.removed.map((key) => `${key} removida`),
      ]
    : [];
  return (
    <Modal title="Comparar publicações" open={Boolean(pair)} onClose={onClose}>
      <ErrorNotice error={comparison.error} />
      {comparison.isLoading ? <Loading /> : null}
      {data ? (
        <>
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th />
                  <th scope="col">#{data.from.number}</th>
                  <th scope="col">#{data.to.number}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(([label, value]) => (
                  <tr key={label}>
                    <th scope="row">{label}</th>
                    <td className="break-words">{value(data.from)}</td>
                    <td className="break-words">{value(data.to)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>{data.sameImage ? 'As duas usam a mesma imagem.' : 'As imagens são diferentes.'}</p>
          {data.changes.settings.length + variables.length === 0 ? (
            <p className="text-muted">Nenhuma diferença de configuração ou variáveis.</p>
          ) : (
            <ul className="text-sm">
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
          )}
        </>
      ) : null}
    </Modal>
  );
}

export function DeploysTab({ environment }: { environment: EnvironmentDetail }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [compare, setCompare] = useState<[string, string] | null>(null);
  const [rollback, setRollback] = useState<string | null>(null);

  const history = useInfiniteQuery({
    queryKey: ['deployments', environment.id, 'list'],
    queryFn: ({ pageParam }) =>
      api<{ items: DeploymentRow[]; nextCursor: string | null }>(
        `/v1/environments/${environment.id}/deployments?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    refetchInterval: 5000,
  });
  const releases = useQuery({
    queryKey: ['releases', environment.id],
    queryFn: () => api<{ items: ReleaseRow[] }>(`/v1/environments/${environment.id}/releases`),
    refetchInterval: 5000,
  });
  const byDeployment = new Map(releases.data?.items.map((release) => [release.deploymentId, release]));
  const items = history.data?.pages.flatMap((page) => page.items) ?? [];

  const toggle = (id: string) =>
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current.slice(-1), id],
    );

  function openComparison() {
    // Older first, so the change reads from left to right.
    const [a, b] = selected.map((id) => items.find((item) => item.id === id)!);
    setCompare(a!.number < b!.number ? [a!.id, b!.id] : [b!.id, a!.id]);
  }

  if (history.isLoading) return <Loading rows={5} />;
  return (
    <div className="flex flex-col gap-3">
      <ErrorNotice error={history.error ?? releases.error} onRetry={() => history.refetch()} />
      {items.length === 0 && !history.error ? <Empty title="Nenhuma publicação neste ambiente" /> : null}
      {items.length > 0 ? (
        <>
          <div className="flex items-center gap-3">
            <button
              type="button"
              className="btn btn-small"
              disabled={selected.length !== 2}
              onClick={openComparison}
            >
              Comparar
            </button>
            <span className="text-[0.8125rem] text-muted">Marque duas publicações para comparar.</span>
          </div>
          <p className="text-[0.8125rem] text-muted">
            Guardamos a imagem da versão no ar e as {LIMITS.retention.previousReleases} anteriores que
            funcionaram. As mais antigas são removidas e deixam de aceitar reversão.
          </p>
          <ul className="panel divide-y divide-border">
            {items.map((item) => {
              const release = byDeployment.get(item.id);
              const live = environment.activeRelease?.deploymentId === item.id;
              return (
                <li key={item.id} className="flex flex-wrap items-center gap-3 p-3">
                  <input
                    type="checkbox"
                    aria-label={`Selecionar publicação ${item.number}`}
                    checked={selected.includes(item.id)}
                    onChange={() => toggle(item.id)}
                  />
                  <Link href={`/deploys/${item.id}`} className="font-mono font-semibold">
                    #{item.number}
                  </Link>
                  <StatusBadge state={item.status} />
                  {live ? <StatusBadge state="active" label="No ar" /> : null}
                  <div className="min-w-40 flex-1">
                    <p className="truncate">{sourceLabel(item.source)}</p>
                    <p className="text-[0.8125rem] text-muted">
                      {triggerLabel[item.trigger]}
                      {item.actorName ? ` por ${item.actorName}` : ''}, {formatDateTime(item.queuedAt)}
                    </p>
                  </div>
                  {release && !release.active && environment.permissions.control ? (
                    release.imageRemovedReason ? (
                      <span className="text-[0.8125rem] text-muted">
                        Imagem removida por {release.imageRemovedReason}
                      </span>
                    ) : (
                      <button type="button" className="btn btn-small" onClick={() => setRollback(release.id)}>
                        <RotateCcw size={14} aria-hidden /> Reverter para #{item.number}
                      </button>
                    )
                  ) : null}
                </li>
              );
            })}
          </ul>
          {history.hasNextPage ? (
            <button
              type="button"
              className="btn self-start"
              disabled={history.isFetchingNextPage}
              onClick={() => history.fetchNextPage()}
            >
              Carregar mais
            </button>
          ) : null}
        </>
      ) : null}
      <CompareDialog environmentId={environment.id} pair={compare} onClose={() => setCompare(null)} />
      <RollbackDialog environmentId={environment.id} releaseId={rollback} onClose={() => setRollback(null)} />
    </div>
  );
}
