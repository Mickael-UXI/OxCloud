'use client';

import { BILLING_CURRENCY, PLAN_IDS, PLANS, type Plan, type PlanId } from '@oxcloud/config/plans';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { GlowCard } from '@/components/fx/glow-card';
import { type Usage as PlanFigures, PlanUsage } from '@/components/plan-usage';
import { useSession } from '@/components/shell';
import { StatusBadge } from '@/components/status';
import { ErrorNotice, Loading, Modal, PageHeader, Panel, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { formatCpu, formatDateTime, formatMemory, formatMoney } from '@/lib/format';

interface Billing {
  provider: 'stripe' | 'simulation' | null;
  plan: Plan;
  subscription: {
    planId: PlanId;
    status: 'active' | 'pending' | 'past_due' | 'canceled';
    cancelAtPeriodEnd: boolean;
    currentPeriodEnd: string | null;
    graceUntil: string | null;
  } | null;
  usage: PlanFigures;
  invoices: {
    id: string;
    amountCents: number;
    currency: string;
    status: string;
    url: string | null;
    issuedAt: string;
  }[];
  canManage: boolean;
}

const statusLabel = {
  active: 'Ativa',
  pending: 'Aguardando pagamento',
  past_due: 'Pagamento pendente',
  canceled: 'Encerrada',
};

export default function Usage() {
  const toast = useToast();
  const queries = useQueryClient();
  const { workspace } = useSession();
  const [error, setError] = useState<unknown>(null);
  const [canceling, setCanceling] = useState(false);
  const base = `/v1/workspaces/${workspace.id}/billing`;
  const billing = useQuery({
    queryKey: ['billing', workspace.id],
    queryFn: () => api<Billing>(base),
    refetchInterval: 10_000,
  });

  async function redirect(path: string, body?: unknown) {
    setError(null);
    try {
      const { url } = await api<{ url: string }>(`${base}/${path}`, { method: 'POST', body });
      location.assign(url);
    } catch (failure) {
      setError(failure);
    }
  }

  async function command(path: string, body: unknown, done: string) {
    setError(null);
    try {
      await api(`${base}/${path}`, { method: 'POST', body });
      toast(done);
      await queries.invalidateQueries({ queryKey: ['billing'] });
    } catch (failure) {
      setError(failure);
    }
  }

  if (billing.isLoading) return <Loading rows={4} />;
  const data = billing.data;
  if (!data) return <ErrorNotice error={billing.error} onRetry={() => billing.refetch()} />;
  const subscription = data.subscription;
  const paid = subscription && ['active', 'past_due'].includes(subscription.status);
  const simulate = (action: string, done: string) => command('simulation', { action }, done);

  return (
    <>
      <PageHeader title="Uso e cobrança" detail={`${workspace.name}, plano ${data.plan.label}`}>
        {data.canManage && paid ? (
          <button type="button" className="btn" onClick={() => redirect('portal')}>
            Gerenciar pagamento
          </button>
        ) : null}
      </PageHeader>
      <ErrorNotice error={error ?? billing.error} />
      {data.provider === 'simulation' ? (
        <p role="note" className="mb-4 rounded-xl bg-warn-soft p-3 text-warn">
          <strong>Simulação de cobrança.</strong> Não há chaves de pagamento configuradas: nenhum valor é
          cobrado.
        </p>
      ) : null}
      {data.provider === null ? (
        <p role="note" className="mb-4 rounded-xl bg-warn-soft p-3 text-warn">
          A cobrança não está configurada nesta instalação.
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-2">
        <Panel title="Reservado agora">
          <PlanUsage plan={data.plan} usage={data.usage} />
        </Panel>
        <Panel title="Assinatura">
          {subscription ? (
            <>
              <StatusBadge
                state={subscription.status === 'canceled' ? 'canceled' : subscription.status}
                label={statusLabel[subscription.status]}
              />
              <p className="mt-2">Plano {PLANS[subscription.planId].label}</p>
              {subscription.currentPeriodEnd ? (
                <p className="text-muted">
                  {subscription.cancelAtPeriodEnd ? 'Termina em' : 'Período atual até'}{' '}
                  {formatDateTime(subscription.currentPeriodEnd)}
                </p>
              ) : null}
              {subscription.status === 'past_due' && subscription.graceUntil ? (
                <p className="text-warn">Regularize até {formatDateTime(subscription.graceUntil)}.</p>
              ) : null}
              {data.canManage && paid ? (
                <div className="mt-3 flex flex-wrap gap-2">
                  {subscription.cancelAtPeriodEnd ? (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => command('cancel', { cancel: false }, 'Assinatura mantida.')}
                    >
                      Manter assinatura
                    </button>
                  ) : (
                    <button type="button" className="btn" onClick={() => setCanceling(true)}>
                      Cancelar assinatura
                    </button>
                  )}
                </div>
              ) : null}
              {data.provider === 'simulation' && data.canManage && paid ? (
                <div className="mt-4 border-t border-border pt-3">
                  <p className="mb-2 text-[0.8125rem] text-muted">Eventos simulados</p>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => simulate('fail_payment', 'Falha simulada.')}
                    >
                      Falhar pagamento
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => simulate('recover_payment', 'Pagamento simulado.')}
                    >
                      Regularizar
                    </button>
                    <button
                      type="button"
                      className="btn btn-small"
                      onClick={() => simulate('end_period', 'Período encerrado.')}
                    >
                      Encerrar período
                    </button>
                  </div>
                </div>
              ) : null}
            </>
          ) : (
            <p className="text-muted">
              {workspace.role === 'owner' || workspace.role === 'admin'
                ? 'Sem assinatura: este workspace está no plano Gratuito.'
                : 'Os dados de cobrança aparecem para proprietários e administradores.'}
            </p>
          )}
        </Panel>
      </div>

      <h2 className="mb-3 mt-8 text-xl">Planos</h2>
      <ul className="grid gap-4 lg:grid-cols-3">
        {PLAN_IDS.map((id) => {
          const plan = PLANS[id];
          const current = data.plan.id === id;
          return (
            <li key={id}>
              <GlowCard className={`lift flex h-full flex-col gap-3 p-5 ${current ? 'featured' : ''}`}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-lg">{plan.label}</h3>
                  {current ? <StatusBadge state="active" label="Plano atual" /> : null}
                </div>
                <p>
                  <span className="font-display text-3xl font-semibold">
                    {formatMoney(plan.priceCents, BILLING_CURRENCY)}
                  </span>{' '}
                  <span className="text-muted">por mês</span>
                </p>
                <ul className="flex flex-col gap-1 text-sm text-muted">
                  <li>{plan.maxServices === 1 ? '1 serviço' : `${plan.maxServices} serviços`}</li>
                  <li>{formatCpu(plan.cpuMillis)}</li>
                  <li>{formatMemory(plan.memoryMb)} de memória</li>
                  <li>{formatMemory(plan.diskMb)} de disco</li>
                </ul>
                {!current && id !== 'free' && data.canManage && data.provider ? (
                  <div className="mt-auto pt-2">
                    {paid ? (
                      <button
                        type="button"
                        className="btn w-full"
                        onClick={() => command('change', { planId: id }, 'Troca de plano pedida.')}
                      >
                        Mudar para {plan.label}
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-primary w-full"
                        onClick={() => redirect('checkout', { planId: id })}
                      >
                        Assinar {plan.label}
                      </button>
                    )}
                  </div>
                ) : null}
              </GlowCard>
            </li>
          );
        })}
      </ul>

      {data.invoices.length > 0 ? (
        <>
          <h2 className="mb-2 mt-6">Faturas</h2>
          <div className="panel overflow-x-auto">
            <table className="table min-w-[28rem]">
              <thead>
                <tr>
                  <th scope="col">Data</th>
                  <th scope="col">Valor</th>
                  <th scope="col">Situação</th>
                  <th scope="col">Documento</th>
                </tr>
              </thead>
              <tbody>
                {data.invoices.map((invoice) => (
                  <tr key={invoice.id}>
                    <td>{formatDateTime(invoice.issuedAt)}</td>
                    <td>{formatMoney(invoice.amountCents, invoice.currency.toUpperCase())}</td>
                    <td>
                      <StatusBadge
                        state={invoice.status}
                        label={invoice.status === 'paid' ? 'Paga' : 'Em aberto'}
                      />
                    </td>
                    <td>{invoice.url ? <a href={invoice.url}>Abrir</a> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      ) : null}

      <Modal title="Cancelar assinatura" open={canceling} onClose={() => setCanceling(false)}>
        <p>
          O plano continua até o fim do período já iniciado. Depois o workspace passa ao Gratuito, e serviços
          acima do limite não poderão ser iniciados de novo. Nada é apagado.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setCanceling(false)}>
            Manter
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              setCanceling(false);
              command('cancel', { cancel: true }, 'Cancelamento agendado.');
            }}
          >
            Cancelar assinatura
          </button>
        </div>
      </Modal>
    </>
  );
}
