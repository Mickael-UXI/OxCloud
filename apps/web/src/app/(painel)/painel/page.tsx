'use client';

import type { Plan } from '@oxcloud/config/plans';
import { useQuery } from '@tanstack/react-query';
import { TriangleAlert } from 'lucide-react';
import Link from 'next/link';
import { AppList, type AppRow } from '@/components/app-list';
import { NewApplicationAction } from '@/components/new-app-action';
import { OverviewBanner } from '@/components/overview-banner';
import { PlanUsage, type Usage } from '@/components/plan-usage';
import { useSession } from '@/components/shell';
import { environmentLabel, StatusBadge } from '@/components/status';
import { Empty, ErrorNotice, Loading, Panel } from '@/components/ui';
import { api } from '@/lib/api';
import { formatRelative } from '@/lib/format';
import { useAllApps, useProjects } from '@/lib/queries';

const RECENT_LENGTH = 5;

/** Why an environment deserves a look, or null when it does not. */
function concern(environment: AppRow['environments'][number]): string | null {
  if (environment.observedState === 'crash_loop') return 'Em falha repetida';
  if (environment.observedState === 'unknown') return 'Sem resposta do agente';
  if (environment.observedState === 'degraded') return 'Verificação de saúde falhando';
  if (environment.observedState === 'restarting') return 'Reiniciando';
  if (environment.latestStatus === 'failed') return 'A última publicação falhou';
  return null;
}

export default function Overview() {
  const { workspace } = useSession();
  const projects = useProjects(workspace.id);
  const results = useAllApps(projects.data?.items ?? []);
  const billing = useQuery({
    queryKey: ['billing', workspace.id],
    queryFn: () => api<{ plan: Plan; usage: Usage }>(`/v1/workspaces/${workspace.id}/billing`),
    refetchInterval: 10_000,
  });
  const loading = projects.isLoading || results.some((result) => result.isLoading);
  const apps: AppRow[] = results.flatMap((result) =>
    (result.data?.items ?? []).map((app) => ({ ...app, projectName: result.data!.project.name })),
  );
  const rows = apps.flatMap((app) => app.environments.map((environment) => ({ app, environment })));
  const attention = rows
    .map((row) => ({ ...row, reason: concern(row.environment) }))
    .filter((row) => row.reason !== null);
  const healthy = rows.filter((row) => row.environment.observedState === 'healthy').length;
  const recent = [...rows]
    .sort((a, b) => Date.parse(b.environment.changedAt) - Date.parse(a.environment.changedAt))
    .slice(0, RECENT_LENGTH);
  const targets = results.flatMap((result) => (result.data?.canCreate ? [result.data.project] : []));

  return (
    <>
      <OverviewBanner
        workspace={workspace.name}
        total={loading ? 0 : rows.length}
        healthy={healthy}
        attention={attention.length}
        action={
          loading ? null : (
            <NewApplicationAction targets={targets} canCreate={projects.data?.canCreate ?? false} />
          )
        }
      />
      <ErrorNotice error={projects.error} onRetry={() => projects.refetch()} />
      {results.map((result) =>
        result.error ? <ErrorNotice key={result.errorUpdatedAt} error={result.error} /> : null,
      )}
      {loading ? <Loading rows={4} /> : null}
      <div className="grid items-start gap-4 lg:grid-cols-[1.7fr_1fr]">
        <div className="flex min-w-0 flex-col gap-4">
          {attention.length > 0 ? (
            <Panel title="Pede atenção">
              <ul className="flex flex-col divide-y divide-border">
                {attention.map(({ app, environment, reason }) => (
                  <li key={environment.id} className="flex flex-wrap items-center gap-3 py-2">
                    <TriangleAlert size={16} aria-hidden className="text-warn" />
                    <span className="min-w-0 flex-1">
                      {app.name}, {environmentLabel[environment.name]}: {reason}
                    </span>
                    <Link href={`/ambientes/${environment.id}`} className="btn btn-small">
                      Ver o que houve
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          ) : null}
          {!loading && !projects.error && apps.length === 0 ? (
            <Empty title="Nenhum serviço publicado neste workspace">
              Crie um projeto e publique a API de placar de exemplo para ver logs, saúde e versões
              funcionando.
            </Empty>
          ) : null}
          {apps.length > 0 ? <AppList apps={apps} /> : null}
        </div>
        <aside className="flex min-w-0 flex-col gap-4">
          <Panel title="Consumo do plano">
            <ErrorNotice error={billing.error} onRetry={() => billing.refetch()} />
            {billing.isLoading ? <Loading rows={3} /> : null}
            {billing.data ? (
              <>
                <p className="mb-3 text-muted">Plano {billing.data.plan.label}</p>
                <PlanUsage plan={billing.data.plan} usage={billing.data.usage} />
                <p className="mt-3">
                  <Link href="/uso">Ver uso e assinatura</Link>
                </p>
              </>
            ) : null}
          </Panel>
          <Panel title="Atividade recente">
            {recent.length === 0 ? (
              <p className="text-muted">As publicações e mudanças aparecem aqui.</p>
            ) : (
              <ol className="flex flex-col divide-y divide-border">
                {recent.map(({ app, environment }) => (
                  <li key={environment.id} className="py-2">
                    <Link href={`/ambientes/${environment.id}`} className="font-medium">
                      {app.name}
                    </Link>
                    <p className="flex flex-wrap items-center gap-2 text-[0.8125rem] text-muted">
                      {environmentLabel[environment.name]}, {formatRelative(environment.changedAt)}
                      {environment.latestStatus ? <StatusBadge state={environment.latestStatus} /> : null}
                    </p>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </aside>
      </div>
    </>
  );
}
