'use client';

import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Play, RotateCw, Square, Upload } from 'lucide-react';
import { motion } from 'motion/react';
import Link from 'next/link';
import { useParams, useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useState } from 'react';
import { DeploysTab } from '@/components/environment/deploys-tab';
import { DomainsTab } from '@/components/environment/domains-tab';
import { MetricsTab } from '@/components/environment/metrics-tab';
import { OverviewTab } from '@/components/environment/overview-tab';
import { SettingsTab } from '@/components/environment/settings-tab';
import { TerminalTab } from '@/components/environment/terminal-tab';
import { VariablesTab } from '@/components/environment/variables-tab';
import { LogsViewer } from '@/components/logs-viewer';
import { PendingChanges } from '@/components/pending-changes';
import { appTypeLabel, environmentLabel, StatusBadge } from '@/components/status';
import { CopyButton, ErrorNotice, Loading, Modal, PageHeader, Panel } from '@/components/ui';
import { useCommand } from '@/lib/actions';
import { api } from '@/lib/api';
import { useEnvironment } from '@/lib/queries';

const TABS = [
  ['geral', 'Visão geral'],
  ['deploys', 'Deploys'],
  ['logs', 'Logs'],
  ['terminal', 'Terminal'],
  ['metricas', 'Métricas'],
  ['variaveis', 'Variáveis'],
  ['dominios', 'Domínios'],
  ['config', 'Configurações'],
] as const;

/** On narrow screens the tab row scrolls: show the open section without moving the page itself. */
function revealInRow(tab: HTMLElement | null) {
  const row = tab?.parentElement;
  if (!tab || !row) return;
  const visible = row.getBoundingClientRect();
  const box = tab.getBoundingClientRect();
  if (box.left < visible.left) row.scrollLeft -= visible.left - box.left;
  else if (box.right > visible.right) row.scrollLeft += box.right - visible.right;
}

function EnvironmentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const search = useSearchParams();
  const query = useEnvironment(id);
  const { busy, run } = useCommand();
  const [confirmingStop, setConfirmingStop] = useState(false);
  const [chosenVariant, setChosenVariant] = useState('');
  const environment = query.data;
  const source = environment?.app.source;
  const catalog = useQuery({
    queryKey: ['catalog'],
    queryFn: () =>
      api<{ examples: { id: string; variants: { id: string; label: string }[] }[] }>('/v1/catalog'),
    enabled: source?.kind === 'example',
  });
  const siblings = useQuery({
    queryKey: ['app', environment?.app.id],
    queryFn: () => api<{ environments: { id: string; name: string }[] }>(`/v1/apps/${environment!.app.id}`),
    enabled: Boolean(environment),
  });

  if (query.isLoading) return <Loading rows={5} />;
  if (!environment) return <ErrorNotice error={query.error} onRetry={() => query.refetch()} />;

  const tabs = TABS.filter(([key]) => key !== 'dominios' || environment.app.type !== 'bot');
  const tab = tabs.find(([key]) => key === search.get('aba'))?.[0] ?? 'geral';
  const stopped = environment.desiredState === 'stopped';
  const { permissions, urls } = environment;
  // Examples ship several versions of their code; repositories publish the branch tip.
  const example =
    source?.kind === 'example' ? catalog.data?.examples.find((item) => item.id === source.exampleId) : null;
  const variants = example?.variants ?? [];
  const variant = chosenVariant || (source?.kind === 'example' ? source.variant : '');

  async function publish() {
    const created = await run<{ id: string }>('publish', `/v1/environments/${id}/deployments`, {
      body: variants.length > 1 ? { variant } : {},
      accepted: 'Publicação na fila.',
    });
    if (created) router.push(`/deploys/${created.id}`);
  }

  const action = (name: 'start' | 'stop' | 'restart', accepted: string) =>
    run(name, `/v1/environments/${id}/actions`, { body: { action: name }, accepted });

  return (
    <>
      <PageHeader
        footer={
          <>
            {(siblings.data?.environments.length ?? 0) > 1 ? (
              <nav aria-label="Ambiente" className="flex gap-1">
                {siblings.data!.environments.map((item) => (
                  <Link
                    key={item.id}
                    href={`/ambientes/${item.id}?aba=${tab}`}
                    className={`btn btn-small ${item.id === environment.id ? 'border-accent bg-accent-soft' : ''}`}
                    aria-current={item.id === environment.id ? 'true' : undefined}
                  >
                    {environmentLabel[item.name]}
                  </Link>
                ))}
              </nav>
            ) : (
              <span className="text-muted">{environmentLabel[environment.name]}</span>
            )}
            {urls.host ? (
              <span className="flex min-w-0 flex-wrap items-center gap-1">
                <a
                  href={urls.host}
                  target="_blank"
                  rel="noreferrer"
                  className="flex items-center gap-1 break-all font-mono text-sm"
                >
                  {urls.host} <ExternalLink size={13} aria-hidden />
                </a>
                <CopyButton value={urls.host} />
              </span>
            ) : environment.app.type === 'bot' ? (
              <span className="text-muted">Sem porta pública</span>
            ) : null}
            {urls.loopback ? (
              <a
                href={urls.loopback}
                target="_blank"
                rel="noreferrer"
                className="font-mono text-[0.8125rem] text-muted"
              >
                {urls.loopback}
              </a>
            ) : null}
          </>
        }
        title={environment.app.name}
        detail={
          <span className="flex flex-wrap items-center gap-2">
            <StatusBadge state={environment.observedState} />
            {stopped && environment.observedState !== 'stopped' ? <span>Parando…</span> : null}
            <span>
              {appTypeLabel[environment.app.type]} em{' '}
              <Link href={`/projetos/${environment.project.id}`}>{environment.project.name}</Link>
            </span>
          </span>
        }
      >
        {permissions.deploy && variants.length > 1 ? (
          <select
            className="input w-auto"
            aria-label="Versão do exemplo a publicar"
            value={variant}
            onChange={(event) => setChosenVariant(event.target.value)}
          >
            {variants.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        ) : null}
        {permissions.deploy ? (
          <button type="button" className="btn btn-primary" disabled={busy !== null} onClick={publish}>
            <Upload size={16} aria-hidden /> Publicar
          </button>
        ) : null}
        {permissions.control && environment.activeRelease ? (
          stopped ? (
            <button
              type="button"
              className="btn"
              disabled={busy !== null}
              onClick={() => action('start', 'Iniciando o serviço.')}
            >
              <Play size={16} aria-hidden /> Iniciar
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => action('restart', 'Reinício pedido.')}
              >
                <RotateCw size={16} aria-hidden /> Reiniciar
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy !== null}
                onClick={() => setConfirmingStop(true)}
              >
                <Square size={16} aria-hidden /> Parar
              </button>
            </>
          )
        ) : null}
      </PageHeader>

      <nav aria-label="Seções do serviço" className="tabs mb-4">
        {tabs.map(([key, label]) => (
          <Link
            key={key}
            ref={tab === key ? revealInRow : undefined}
            href={`?aba=${key}`}
            scroll={false}
            aria-current={tab === key ? 'page' : undefined}
            className="tab"
          >
            {tab === key ? <motion.span layoutId="section-current" aria-hidden className="tab-pill" /> : null}
            <span className="relative">{label}</span>
          </Link>
        ))}
      </nav>

      {query.isError ? (
        <p role="status" className="mb-3 rounded-lg bg-warn-soft px-3 py-2 text-warn">
          Sem atualização no momento. Os dados abaixo podem estar desatualizados.
        </p>
      ) : null}

      <div key={tab} className="page-enter">
        {tab === 'geral' ? (
          <div className="flex flex-col gap-4">
            <PendingChanges environment={environment} />
            <OverviewTab environment={environment} onPublish={publish} />
          </div>
        ) : null}
        {tab === 'deploys' ? <DeploysTab environment={environment} /> : null}
        {tab === 'logs' ? (
          permissions.logs ? (
            <LogsViewer
              key={search.toString()}
              environmentId={environment.id}
              deploymentId={search.get('publicacao') ?? undefined}
              instanceId={search.get('instancia') ?? undefined}
              incidentPeriod={
                search.get('de') ? { from: search.get('de')!, to: search.get('ate') ?? undefined } : undefined
              }
            />
          ) : (
            <Panel title="Logs">Sua função não permite ver os logs deste serviço.</Panel>
          )
        ) : null}
        {tab === 'terminal' ? <TerminalTab key={environment.id} environment={environment} /> : null}
        {tab === 'metricas' ? <MetricsTab environment={environment} /> : null}
        {tab === 'variaveis' ? <VariablesTab environment={environment} /> : null}
        {tab === 'dominios' ? <DomainsTab environment={environment} /> : null}
        {tab === 'config' ? (
          <SettingsTab
            key={`${environment.id}-${environment.configRevision}`}
            environment={environment}
            hasStaging={siblings.data?.environments.some((item) => item.name === 'staging') ?? true}
          />
        ) : null}
      </div>

      <Modal title="Parar o serviço" open={confirmingStop} onClose={() => setConfirmingStop(false)}>
        <p>
          {environment.app.name} deixa de responder e fica parado até alguém iniciar de novo, mesmo após
          reinícios da plataforma.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setConfirmingStop(false)}>
            Manter no ar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              setConfirmingStop(false);
              action('stop', 'Parando o serviço.');
            }}
          >
            Parar serviço
          </button>
        </div>
      </Modal>
    </>
  );
}

export default function Page() {
  return (
    <Suspense fallback={<Loading rows={5} />}>
      <EnvironmentPage />
    </Suspense>
  );
}
