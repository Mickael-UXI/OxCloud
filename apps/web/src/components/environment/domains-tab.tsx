'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { StatusBadge } from '@/components/status';
import { CopyButton, Empty, ErrorNotice, Field, Loading, Modal, Panel, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import type { EnvironmentDetail } from '@/lib/types';

interface Domain {
  id: string;
  hostname: string;
  status: 'pending' | 'active' | 'error';
  lastError: string | null;
  verifiedAt: string | null;
  records: { type: string; name: string; value: string }[];
  tls: 'not_configured';
}

interface Domains {
  supported: boolean;
  simulation: boolean;
  items: Domain[];
}

export function DomainsTab({ environment }: { environment: EnvironmentDetail }) {
  const toast = useToast();
  const queries = useQueryClient();
  const [error, setError] = useState<unknown>(null);
  const [removing, setRemoving] = useState<Domain | null>(null);
  const [busy, setBusy] = useState(false);
  const domains = useQuery({
    queryKey: ['domains', environment.id],
    queryFn: () => api<Domains>(`/v1/environments/${environment.id}/domains`),
    refetchInterval: 8000,
  });
  const canEdit = environment.permissions.domains;

  async function attempt(work: () => Promise<unknown>, done?: string) {
    setError(null);
    setBusy(true);
    try {
      await work();
      if (done) toast(done);
    } catch (failure) {
      setError(failure);
    }
    setBusy(false);
    await queries.invalidateQueries({ queryKey: ['domains', environment.id] });
  }

  function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const hostname = new FormData(form).get('hostname');
    attempt(async () => {
      await api(`/v1/environments/${environment.id}/domains`, { method: 'POST', body: { hostname } });
      form.reset();
    }, 'Domínio adicionado. Crie o registro indicado e verifique.');
  }

  return (
    <div className="flex flex-col gap-4">
      {canEdit ? (
        <Panel title="Adicionar domínio">
          <form onSubmit={add} className="flex flex-wrap items-end gap-3">
            <div className="min-w-60 flex-1">
              <Field label="Domínio" hint="Só o nome, como app.seudominio.com.br.">
                {(props) => <input {...props} className="input font-mono" name="hostname" required />}
              </Field>
            </div>
            <button type="submit" className="btn btn-primary mb-6" disabled={busy}>
              Adicionar
            </button>
          </form>
        </Panel>
      ) : null}
      <ErrorNotice error={error ?? domains.error} />
      {domains.isLoading ? <Loading rows={2} /> : null}
      {domains.data?.items.length === 0 ? (
        <Empty title="Nenhum domínio próprio">O endereço gerado pela plataforma continua funcionando.</Empty>
      ) : null}
      {domains.data?.items.map((domain) => (
        <Panel
          key={domain.id}
          title={<span className="break-all font-mono">{domain.hostname}</span>}
          actions={
            <StatusBadge
              state={domain.status}
              label={
                { pending: 'Aguardando verificação', active: 'Verificado', error: 'Erro' }[domain.status]
              }
            />
          }
        >
          {domain.lastError ? <p className="mb-2 text-danger">{domain.lastError}</p> : null}
          <p className="mb-2 text-[0.8125rem] text-muted">Crie estes registros no seu provedor de DNS:</p>
          <div className="overflow-x-auto">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Tipo</th>
                  <th scope="col">Nome</th>
                  <th scope="col">Valor</th>
                </tr>
              </thead>
              <tbody>
                {domain.records.map((record) => (
                  <tr key={`${record.type}-${record.name}`}>
                    <td>{record.type}</td>
                    <td className="break-all font-mono">
                      {record.name} <CopyButton value={record.name} />
                    </td>
                    <td className="break-all font-mono">
                      {record.value} <CopyButton value={record.value} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {domain.status === 'active' ? (
            <p className="mt-3 text-[0.8125rem] text-muted">
              O tráfego HTTP é roteado. Não há certificado HTTPS configurado nesta instalação.
            </p>
          ) : null}
          {canEdit ? (
            <div className="mt-3 flex flex-wrap gap-2">
              {domain.status !== 'active' ? (
                <button
                  type="button"
                  className="btn btn-primary btn-small"
                  disabled={busy}
                  onClick={() => attempt(() => api(`/v1/domains/${domain.id}/verify`, { method: 'POST' }))}
                >
                  Verificar agora
                </button>
              ) : null}
              {domain.status !== 'active' && domains.data?.simulation ? (
                <button
                  type="button"
                  className="btn btn-small"
                  disabled={busy}
                  onClick={() =>
                    attempt(
                      () => api(`/v1/domains/${domain.id}/simulate`, { method: 'POST' }),
                      'Verificação simulada concluída.',
                    )
                  }
                >
                  Simular verificação (só local)
                </button>
              ) : null}
              <button type="button" className="btn btn-quiet btn-small" onClick={() => setRemoving(domain)}>
                Remover
              </button>
            </div>
          ) : null}
        </Panel>
      ))}
      <Modal title="Remover domínio" open={removing !== null} onClose={() => setRemoving(null)}>
        <p>
          <code className="font-mono">{removing?.hostname}</code> deixa de ser roteado para este serviço.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setRemoving(null)}>
            Manter
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              const target = removing!;
              setRemoving(null);
              attempt(() => api(`/v1/domains/${target.id}`, { method: 'DELETE' }), 'Domínio removido.');
            }}
          >
            Remover domínio
          </button>
        </div>
      </Modal>
    </div>
  );
}
