'use client';

import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CircleSlash, LoaderCircle, Radio } from 'lucide-react';
import Link from 'next/link';
import { PaperPlane } from '@/components/fx/paper-plane';
import { PulseLine } from '@/components/fx/pulse-line';
import { StatusBadge, triggerLabel } from '@/components/status';
import { Empty, ErrorNotice, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime, formatRelative, sourceLabel } from '@/lib/format';
import type { DeploymentRow, EnvironmentDetail, ReleaseRow } from '@/lib/types';

const STRIP_LENGTH = 14;
/** Lines around a failure are as useful as the failure itself. */
const INCIDENT_MARGIN_MS = 5 * 60_000;

/** The logs of the right instance, around the right moment. */
function logsHref(event: {
  at: string;
  deploymentId?: string | null;
  instanceId?: string | null;
  resolvedAt?: string | null;
  open?: boolean;
}) {
  const params = new URLSearchParams({ aba: 'logs' });
  if (event.deploymentId) params.set('publicacao', event.deploymentId);
  if (event.instanceId) params.set('instancia', event.instanceId);
  const at = Date.parse(event.at);
  params.set('de', new Date(at - INCIDENT_MARGIN_MS).toISOString());
  // A failure that is still open has no end yet.
  if (!event.open) {
    const end = event.resolvedAt ? Date.parse(event.resolvedAt) : at;
    params.set('ate', new Date(end + INCIDENT_MARGIN_MS).toISOString());
  }
  return `?${params}`;
}

/** The newest version that worked before the one that is in trouble now. */
function PreviousHealthy({ environment }: { environment: EnvironmentDetail }) {
  const releases = useQuery({
    queryKey: ['releases', environment.id],
    queryFn: () => api<{ items: ReleaseRow[] }>(`/v1/environments/${environment.id}/releases`),
  });
  const previous = releases.data?.items.find((release) => !release.active && !release.imageRemovedReason);
  if (!previous) return null;
  return (
    <p className="text-sm">
      Última versão anterior que funcionou: #{previous.number}.{' '}
      <Link href="?aba=deploys">Ver versões e reverter</Link>
    </p>
  );
}

/** Recent publications side by side, oldest to newest, with the live one marked. */
function VersionStrip({ environment }: { environment: EnvironmentDetail }) {
  const history = useQuery({
    queryKey: ['deployments', environment.id, 'strip'],
    queryFn: () =>
      api<{ items: DeploymentRow[] }>(`/v1/environments/${environment.id}/deployments?limit=${STRIP_LENGTH}`),
    refetchInterval: 5000,
  });
  if (history.isLoading) return <Loading rows={1} />;
  const items = [...(history.data?.items ?? [])].reverse();
  if (items.length === 0) return null;
  return (
    <Panel title="Versões recentes">
      <ol className="flex gap-1.5 overflow-x-auto pb-1">
        {items.map((item, index) => {
          const live = environment.activeRelease?.deploymentId === item.id;
          const failed = item.status === 'failed';
          const skipped = item.status === 'canceled' || item.status === 'superseded';
          const done = item.status === 'succeeded';
          const Icon = live
            ? Radio
            : failed
              ? CircleAlert
              : skipped
                ? CircleSlash
                : done
                  ? CircleCheck
                  : LoaderCircle;
          const word = live
            ? 'No ar'
            : failed
              ? 'Falhou'
              : skipped
                ? 'Cancelada'
                : done
                  ? 'Publicada'
                  : 'Em curso';
          return (
            <li
              key={item.id}
              className="page-enter min-w-20 flex-1"
              style={{ animationDelay: `${index * 0.05}s` }}
            >
              <Link
                href={`/deploys/${item.id}`}
                title={`#${item.number} ${sourceLabel(item.source)}, ${formatDateTime(item.queuedAt)}`}
                className={`lift flex h-full flex-col items-start gap-1 rounded-lg border-t-4 p-2 no-underline ${
                  live
                    ? 'border-accent bg-accent-soft'
                    : failed
                      ? 'border-danger bg-danger-soft'
                      : 'border-border-strong bg-surface-2'
                }`}
              >
                <span className="font-mono font-semibold">#{item.number}</span>
                <span className="flex items-center gap-1 text-[0.75rem]">
                  <Icon
                    size={12}
                    aria-hidden
                    className={Icon === LoaderCircle ? 'animate-spin' : undefined}
                  />
                  {word}
                </span>
              </Link>
            </li>
          );
        })}
      </ol>
    </Panel>
  );
}

interface TimelineEvent {
  at: string;
  type: 'deployment' | 'config' | 'incident' | 'restart' | 'action';
  id?: string;
  number?: number;
  status?: string;
  trigger?: string;
  actorName?: string | null;
  message?: string | null;
  kind?: string;
  changedKeys?: string[];
  deploymentId?: string | null;
  instanceId?: string | null;
  resolvedAt?: string | null;
  recommendation?: string | null;
  attempt?: number;
  delayMs?: number;
  outcome?: string | null;
  action?: string;
}

const actionLabel: Record<string, string> = {
  start: 'Início pedido',
  stop: 'Parada pedida',
  restart: 'Reinício pedido',
};

function describe(event: TimelineEvent) {
  const by = event.actorName ? ` por ${event.actorName}` : '';
  switch (event.type) {
    case 'deployment':
      return `Publicação #${event.number} (${triggerLabel[event.trigger ?? ''] ?? event.trigger})${by}`;
    case 'config':
      return `Configuração alterada${by}: ${event.changedKeys?.join(', ') || 'variáveis'}`;
    case 'incident':
      return `Incidente: ${event.message}`;
    case 'restart':
      return `Reinício automático, tentativa ${event.attempt}`;
    default:
      return `${actionLabel[event.action ?? ''] ?? event.action}${by}`;
  }
}

function dotTone(event: TimelineEvent) {
  if (event.type === 'incident' || event.status === 'failed') return 'is-danger';
  if (event.type === 'restart') return 'is-warn';
  if (event.status === 'succeeded') return 'is-ok';
  return '';
}

function Timeline({ environmentId }: { environmentId: string }) {
  const timeline = useQuery({
    queryKey: ['timeline', environmentId],
    queryFn: () => api<{ events: TimelineEvent[] }>(`/v1/environments/${environmentId}/timeline`),
    refetchInterval: 5000,
  });
  return (
    <Panel title="Linha do tempo">
      <ErrorNotice error={timeline.error} onRetry={() => timeline.refetch()} />
      {timeline.isLoading ? <Loading /> : null}
      {timeline.data?.events.length === 0 ? <p className="text-muted">Nada aconteceu ainda.</p> : null}
      <ol className="max-h-96 overflow-y-auto">
        {timeline.data?.events.map((event) => (
          <li
            key={`${event.type}-${event.id}`}
            className={`timeline-item page-enter grid gap-x-3 py-2 pl-5 sm:grid-cols-[10rem_1fr] ${dotTone(event)}`}
          >
            <time dateTime={event.at} className="text-[0.8125rem] text-muted">
              {formatDateTime(event.at)}
            </time>
            <div className="min-w-0">
              <p className="break-words">{describe(event)}</p>
              <div className="flex flex-wrap items-center gap-2 text-[0.8125rem]">
                {event.type === 'deployment' && event.status ? <StatusBadge state={event.status} /> : null}
                {event.type === 'incident' ? (
                  <span className="text-muted">
                    {event.resolvedAt ? `Encerrado ${formatRelative(event.resolvedAt)}` : 'Em aberto'}
                  </span>
                ) : null}
                {event.type === 'deployment' && event.id ? (
                  <Link href={`/deploys/${event.id}`}>Abrir</Link>
                ) : null}
                {event.type === 'incident' || event.type === 'restart' ? (
                  <Link href={logsHref({ ...event, open: event.type === 'incident' && !event.resolvedAt })}>
                    Ver logs
                  </Link>
                ) : null}
              </div>
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

export function OverviewTab({
  environment,
  onPublish,
}: {
  environment: EnvironmentDetail;
  onPublish: () => void;
}) {
  const release = environment.activeRelease;
  const latest = environment.latestDeployment;
  const instance = environment.instance;
  return (
    <div className="flex flex-col gap-4">
      {environment.openIncidents.map((incident) => (
        <div
          key={incident.id}
          role="alert"
          className="flex flex-wrap items-start gap-3 rounded-xl bg-danger-soft p-4 text-danger"
        >
          <CircleAlert size={18} aria-hidden className="mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="font-medium">{incident.message}</p>
            {incident.recommendation ? <p className="text-sm">{incident.recommendation}</p> : null}
            <PreviousHealthy environment={environment} />
            <p className="text-[0.8125rem]">Desde {formatDateTime(incident.openedAt)}</p>
          </div>
          <Link href={logsHref({ ...incident, at: incident.openedAt, open: true })} className="btn btn-small">
            Ver logs
          </Link>
        </div>
      ))}

      {!release && !latest ? (
        <Empty
          title="Nada publicado neste ambiente"
          action={
            environment.permissions.deploy ? (
              <button type="button" className="btn btn-primary" onClick={onPublish}>
                Publicar
              </button>
            ) : null
          }
        />
      ) : null}

      <div className="grid gap-4 lg:grid-cols-3">
        {release ? (
          <section className="night banner flex flex-col p-5">
            <div aria-hidden className="banner-clouds" />
            <span aria-hidden className="float-slow absolute right-5 top-5">
              <PaperPlane size={72} />
            </span>
            <div className="relative">
              <h2>Versão no ar</h2>
              <p
                key={release.number}
                className="focus-in mt-3 font-display text-6xl font-semibold leading-none"
              >
                #{release.number}
              </p>
              <p className="mt-3 break-words">{sourceLabel(release.source)}</p>
              <p className="text-[0.8125rem] text-muted">
                {triggerLabel[release.trigger]}
                {release.actorName ? ` por ${release.actorName}` : ''}, {formatRelative(release.createdAt)}
              </p>
              <p className="mt-2 truncate font-mono text-[0.75rem] text-muted" title={release.imageId}>
                Imagem {release.imageId.replace('sha256:', '').slice(0, 12)}
              </p>
            </div>
          </section>
        ) : (
          <Panel title="Versão no ar">
            <p className="text-muted">Nenhuma versão passou pela publicação.</p>
          </Panel>
        )}
        <Panel title="Saúde">
          <StatusBadge state={environment.observedState} />
          <div className="mt-2">
            <PulseLine
              beating={environment.observedState === 'healthy'}
              color={environment.observedState === 'healthy' ? 'var(--ok)' : 'var(--muted)'}
            />
          </div>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted">No ar desde</dt>
            <dd>{instance?.startedAt ? formatDateTime(instance.startedAt) : '—'}</dd>
            <dt className="text-muted">Reinícios</dt>
            <dd>{instance ? instance.restartCount : '—'}</dd>
            <dt className="text-muted">Última verificação</dt>
            <dd>
              {instance?.lastHealthAt
                ? `${instance.lastHealthOk ? 'Passou' : 'Falhou'} ${formatRelative(instance.lastHealthAt)}`
                : '—'}
            </dd>
            {environment.nextRestartAt ? (
              <>
                <dt className="text-muted">Próxima tentativa</dt>
                <dd>{formatRelative(environment.nextRestartAt)}</dd>
              </>
            ) : null}
          </dl>
        </Panel>
        <Panel title="Última mudança">
          {latest ? (
            <>
              <StatusBadge state={latest.status} />
              <p className="mt-2">
                <Link href={`/deploys/${latest.id}`}>Publicação #{latest.number}</Link>
              </p>
              <p className="text-[0.8125rem] text-muted">
                {triggerLabel[latest.trigger]}
                {latest.actorName ? ` por ${latest.actorName}` : ''}, {formatRelative(latest.queuedAt)}
              </p>
              {latest.errorMessage ? (
                <p className="mt-2 break-words text-sm text-danger">{latest.errorMessage}</p>
              ) : null}
            </>
          ) : (
            <p className="text-muted">Sem publicações.</p>
          )}
        </Panel>
      </div>

      <VersionStrip environment={environment} />
      <Timeline environmentId={environment.id} />
    </div>
  );
}
