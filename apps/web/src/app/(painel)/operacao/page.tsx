'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSession } from '@/components/shell';
import { environmentLabel, StatusBadge } from '@/components/status';
import { Empty, ErrorNotice, Field, Loading, Modal, PageHeader, Panel, useToast } from '@/components/ui';
import { api, idempotencyKey } from '@/lib/api';
import { formatCpu, formatDateTime, formatMemory, formatRelative } from '@/lib/format';

interface Overview {
  runners: { id: string; online: boolean; lastHeartbeatAt: string | null }[];
  capacity: {
    capacityCpuMillis: number;
    capacityMemoryMb: number;
    reservedCpuMillis: number;
    reservedMemoryMb: number;
  };
  pendingJobs: number;
  deployments: { status: string; total: number }[];
  openIncidents: number;
  failures: {
    id: string;
    workspace: string;
    app: string;
    environment: string;
    message: string;
    openedAt: string;
  }[];
  actions: {
    id: string;
    action: string;
    actor: string | null;
    workspace: string | null;
    createdAt: string;
    reason: string | null;
  }[];
}

interface Row {
  id: string;
  workspace: string;
  app: string;
  environment: string;
  type: string;
  desiredState: string;
  observedState: string;
}

/** One sentence per audited action; unknown ones show their own name rather than a guess. */
function describeAction(action: Overview['actions'][number]) {
  const who = action.actor ?? 'Conta removida';
  switch (action.action) {
    case 'operator.environment.stop':
      return `${who} parou um serviço de ${action.workspace ?? 'um workspace removido'}`;
    case 'operator.grant':
      return `${who} recebeu o acesso de operação pela linha de comando`;
    case 'operator.revoke':
      return `${who} perdeu o acesso de operação pela linha de comando`;
    default:
      return `${who}: ${action.action}`;
  }
}

export default function Operation() {
  const toast = useToast();
  const queries = useQueryClient();
  const { me } = useSession();
  const [stopping, setStopping] = useState<Row | null>(null);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const overview = useQuery({
    queryKey: ['operator', 'overview'],
    queryFn: () => api<Overview>('/v1/operator/overview'),
    refetchInterval: 5000,
    enabled: me.user.isOperator,
  });
  const environments = useQuery({
    queryKey: ['operator', 'environments'],
    queryFn: () => api<{ items: Row[] }>('/v1/operator/environments'),
    refetchInterval: 8000,
    enabled: me.user.isOperator,
  });

  if (!me.user.isOperator) return <Empty title="Área restrita à operação da plataforma" />;

  async function stop() {
    setError(null);
    try {
      await api(`/v1/operator/environments/${stopping!.id}/stop`, {
        method: 'POST',
        body: { reason },
        headers: idempotencyKey(),
      });
      setStopping(null);
      setReason('');
      toast('Parada solicitada.');
      await queries.invalidateQueries({ queryKey: ['operator'] });
    } catch (failure) {
      setError(failure);
    }
  }

  const data = overview.data;
  return (
    <>
      <PageHeader title="Operação" detail="Estado da plataforma nesta instalação" />
      <ErrorNotice error={overview.error ?? environments.error} />
      {overview.isLoading ? <Loading /> : null}
      {data ? (
        <dl className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          {[
            [
              'Agente de execução',
              data.runners.length === 0
                ? 'Nunca conectou'
                : data.runners
                    .map((runner) =>
                      runner.online ? 'Conectado' : `Sem resposta ${formatRelative(runner.lastHeartbeatAt)}`,
                    )
                    .join(', '),
            ],
            [
              'CPU reservada',
              `${formatCpu(data.capacity.reservedCpuMillis)} de ${formatCpu(data.capacity.capacityCpuMillis)}`,
            ],
            [
              'Memória reservada',
              `${formatMemory(data.capacity.reservedMemoryMb)} de ${formatMemory(data.capacity.capacityMemoryMb)}`,
            ],
            ['Trabalhos pendentes / incidentes', `${data.pendingJobs} / ${data.openIncidents}`],
          ].map(([term, value]) => (
            <div key={term} className="panel p-3">
              <dt className="text-[0.8125rem] text-muted">{term}</dt>
              <dd className="font-display text-lg">{value}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {data ? (
        <div className="mb-4 grid items-start gap-4 lg:grid-cols-2">
          <Panel title="Falhas em aberto">
            {data.failures.length === 0 ? (
              <p className="text-muted">Nenhuma falha em aberto.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {data.failures.map((failure) => (
                  <li key={failure.id} className="py-2">
                    <p>
                      {failure.workspace}: {failure.app}, {environmentLabel[failure.environment]}
                    </p>
                    <p className="text-[0.8125rem] text-muted">
                      {failure.message} Desde {formatDateTime(failure.openedAt)}.
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <Panel title="Ações da operação">
            {data.actions.length === 0 ? (
              <p className="text-muted">Nenhuma ação registrada.</p>
            ) : (
              <ul className="flex flex-col divide-y divide-border">
                {data.actions.map((action) => (
                  <li key={action.id} className="py-2">
                    <p>{describeAction(action)}</p>
                    <p className="text-[0.8125rem] text-muted">
                      {formatDateTime(action.createdAt)}
                      {action.reason ? `. Motivo: ${action.reason}` : ''}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      ) : null}
      <Panel title="Ambientes">
        {environments.isLoading ? <Loading /> : null}
        <div className="overflow-x-auto">
          <table className="table min-w-[40rem]">
            <thead>
              <tr>
                <th scope="col">Workspace</th>
                <th scope="col">Serviço</th>
                <th scope="col">Ambiente</th>
                <th scope="col">Estado</th>
                {/* The hidden label is absolutely positioned; keep it inside the scrolling table. */}
                <th scope="col" className="relative">
                  <span className="sr-only">Ações</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {environments.data?.items.map((row) => (
                <tr key={row.id}>
                  <td>{row.workspace}</td>
                  <td>{row.app}</td>
                  <td>{environmentLabel[row.environment]}</td>
                  <td>
                    <StatusBadge state={row.observedState} />
                  </td>
                  <td>
                    {row.desiredState === 'running' ? (
                      <button type="button" className="btn btn-small" onClick={() => setStopping(row)}>
                        Parar
                      </button>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      <Modal
        title={`Parar ${stopping?.app ?? ''}`}
        open={stopping !== null}
        onClose={() => setStopping(null)}
      >
        <ErrorNotice error={error} />
        <Field label="Motivo" hint="Pelo menos 5 caracteres. Fica registrado na auditoria do workspace.">
          {(props) => (
            <input
              {...props}
              className="input"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
        </Field>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setStopping(null)}>
            Cancelar
          </button>
          <button type="button" className="btn btn-danger" disabled={reason.trim().length < 5} onClick={stop}>
            Parar serviço
          </button>
        </div>
      </Modal>
    </>
  );
}
