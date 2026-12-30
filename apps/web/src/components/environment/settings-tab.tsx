'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { PendingChanges } from '@/components/pending-changes';
import { SettingsFields } from '@/components/settings-fields';
import { ErrorNotice, Field, Modal, Panel, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import type { EnvironmentDetail, ServiceSettings } from '@/lib/types';

export function SettingsTab({
  environment,
  hasStaging,
}: {
  environment: EnvironmentDetail;
  hasStaging: boolean;
}) {
  const router = useRouter();
  const toast = useToast();
  const queries = useQueryClient();
  const [draft, setDraft] = useState<ServiceSettings | null>(environment.settings);
  const [branch, setBranch] = useState(environment.branch ?? '');
  const [error, setError] = useState<unknown>(null);
  const [deleting, setDeleting] = useState(false);
  const [confirmName, setConfirmName] = useState('');
  const [removeVolumes, setRemoveVolumes] = useState(false);
  const github = environment.app.source.kind === 'github';
  const locked =
    !environment.permissions.configure ||
    (environment.protected && !environment.permissions.manageProtection);

  async function attempt(work: () => Promise<unknown>, done: string) {
    setError(null);
    try {
      await work();
      toast(done);
      await queries.invalidateQueries();
    } catch (failure) {
      setError(failure);
    }
  }

  const saveSettings = (event: FormEvent) => {
    event.preventDefault();
    return attempt(
      () => api(`/v1/environments/${environment.id}/settings`, { method: 'PATCH', body: draft }),
      'Configuração salva. Aplique para colocar no ar.',
    );
  };

  const setPolicy = (patch: { autoDeploy?: boolean; protected?: boolean; branch?: string | null }) =>
    attempt(
      () => api(`/v1/environments/${environment.id}/policy`, { method: 'PATCH', body: patch }),
      'Preferência salva.',
    );

  async function createStaging() {
    setError(null);
    try {
      const created = await api<{ id: string }>(`/v1/apps/${environment.app.id}/environments`, {
        method: 'POST',
        body: { name: 'staging', ...(github && branch ? { branch } : {}) },
      });
      await queries.invalidateQueries();
      router.push(`/ambientes/${created.id}`);
    } catch (failure) {
      setError(failure);
    }
  }

  async function removeApp() {
    setError(null);
    try {
      await api(`/v1/apps/${environment.app.id}`, { method: 'DELETE', body: { confirmName, removeVolumes } });
      toast('Remoção iniciada.');
      await queries.invalidateQueries();
      router.push(`/projetos/${environment.project.id}`);
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <PendingChanges environment={environment} />
      <ErrorNotice error={error} />
      {draft ? (
        <Panel title="Construção e execução">
          <form onSubmit={saveSettings} className="flex flex-col gap-4">
            <SettingsFields
              type={environment.app.type}
              value={draft}
              onChange={setDraft}
              disabled={locked}
              showRootDir={github}
            />
            {locked ? (
              <p className="text-muted">Sua função não permite alterar este ambiente.</p>
            ) : (
              <button type="submit" className="btn btn-primary self-start">
                Salvar configuração
              </button>
            )}
          </form>
        </Panel>
      ) : null}

      <Panel title="Publicação e proteção">
        <div className="flex flex-col gap-4">
          {github ? (
            <>
              <div className="flex flex-wrap items-end gap-2">
                <div className="min-w-56">
                  <Field label="Branch deste ambiente">
                    {(props) => (
                      <input
                        {...props}
                        className="input font-mono"
                        value={branch}
                        disabled={locked}
                        onChange={(event) => setBranch(event.target.value)}
                      />
                    )}
                  </Field>
                </div>
                <button
                  type="button"
                  className="btn"
                  disabled={locked}
                  onClick={() => setPolicy({ branch: branch || null })}
                >
                  Salvar branch
                </button>
              </div>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={environment.autoDeploy}
                  disabled={locked}
                  onChange={(event) => setPolicy({ autoDeploy: event.target.checked })}
                />
                Publicar automaticamente a cada push nesta branch
              </label>
            </>
          ) : (
            <p className="text-muted">A publicação automática fica disponível para repositórios do GitHub.</p>
          )}
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              className="mt-1"
              checked={environment.protected}
              disabled={!environment.permissions.manageProtection}
              onChange={(event) => setPolicy({ protected: event.target.checked })}
            />
            <span>
              Ambiente protegido
              <span className="block text-[0.8125rem] text-muted">
                Só proprietários e administradores publicam, alteram ou removem.
              </span>
            </span>
          </label>
        </div>
      </Panel>

      {!hasStaging && environment.name === 'production' && environment.permissions.createEnvironment ? (
        <Panel title="Homologação">
          <p className="mb-3 text-muted">
            Um segundo ambiente, com endereço, variáveis e histórico próprios, para testar antes da produção.
          </p>
          <button type="button" className="btn" onClick={createStaging}>
            Criar ambiente de homologação
          </button>
        </Panel>
      ) : null}

      {environment.permissions.delete ? (
        <Panel title="Remover aplicação" className="border-danger">
          <p className="mb-3">
            Encerra os contêineres e retira os endereços de todos os ambientes. O histórico de auditoria é
            mantido.
          </p>
          <button type="button" className="btn btn-danger" onClick={() => setDeleting(true)}>
            Remover aplicação
          </button>
        </Panel>
      ) : null}

      <Modal title={`Remover ${environment.app.name}`} open={deleting} onClose={() => setDeleting(false)}>
        <ErrorNotice error={error} />
        <Field label={`Digite “${environment.app.name}” para confirmar`}>
          {(props) => (
            <input
              {...props}
              className="input"
              value={confirmName}
              onChange={(event) => setConfirmName(event.target.value)}
            />
          )}
        </Field>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={removeVolumes}
            onChange={(event) => setRemoveVolumes(event.target.checked)}
          />
          Apagar também os arquivos guardados em volumes. Não há como recuperar.
        </label>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setDeleting(false)}>
            Manter
          </button>
          <button
            type="button"
            className="btn btn-danger"
            disabled={confirmName !== environment.app.name}
            onClick={removeApp}
          >
            Remover aplicação
          </button>
        </div>
      </Modal>
    </div>
  );
}
