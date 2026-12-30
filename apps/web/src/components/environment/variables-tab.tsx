'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useState } from 'react';
import { PendingChanges } from '@/components/pending-changes';
import { Empty, ErrorNotice, Field, Loading, Modal, Panel, useToast } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import type { EnvironmentDetail } from '@/lib/types';

type Scope = 'runtime' | 'build' | 'both';

interface Variable {
  key: string;
  scope: Scope;
  secret: boolean;
  updatedAt: string;
  value: string | null;
}

interface Preview {
  entries: { key: string; line: number; empty: boolean; conflict: boolean }[];
  problems: { line: number; message: string }[];
  duplicates: string[];
}

const scopeLabel: Record<Scope, string> = {
  runtime: 'Execução',
  build: 'Construção',
  both: 'Construção e execução',
};

function ScopeSelect({ value, onChange }: { value: Scope; onChange: (scope: Scope) => void }) {
  return (
    <Field label="Disponível em">
      {(props) => (
        <select
          {...props}
          className="input"
          value={value}
          onChange={(event) => onChange(event.target.value as Scope)}
        >
          {Object.entries(scopeLabel).map(([option, label]) => (
            <option key={option} value={option}>
              {label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}

export function VariablesTab({ environment }: { environment: EnvironmentDetail }) {
  const toast = useToast();
  const queries = useQueryClient();
  const base = `/v1/environments/${environment.id}/variables`;
  const variables = useQuery({
    queryKey: ['variables', environment.id],
    queryFn: () => api<{ items: Variable[] }>(base),
  });

  const [editing, setEditing] = useState<{
    key: string;
    secret: boolean;
    scope: Scope;
    value: string;
  } | null>(null);
  const [isNew, setIsNew] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [content, setContent] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [secret, setSecret] = useState(true);
  const [scope, setScope] = useState<Scope>('runtime');
  const [overwrite, setOverwrite] = useState<string[]>([]);
  const [error, setError] = useState<unknown>(null);

  const canEdit = environment.permissions.secrets;
  const refresh = () => queries.invalidateQueries();

  async function attempt(work: () => Promise<void>) {
    setError(null);
    try {
      await work();
    } catch (failure) {
      setError(failure);
    }
  }

  const save = (event: FormEvent) => {
    event.preventDefault();
    return attempt(async () => {
      await api(base, { method: 'PATCH', body: { set: [editing], remove: [] } });
      setEditing(null);
      toast('Variável salva.');
      await refresh();
    });
  };

  const remove = () =>
    attempt(async () => {
      await api(base, { method: 'PATCH', body: { set: [], remove: [removing] } });
      setRemoving(null);
      toast('Variável removida.');
      await refresh();
    });

  const review = () =>
    attempt(async () => {
      setPreview(await api<Preview>(`${base}/preview`, { method: 'POST', body: { content } }));
      setOverwrite([]);
    });

  const runImport = () =>
    attempt(async () => {
      await api(`${base}/import`, { method: 'POST', body: { content, secret, scope, overwrite } });
      closeImport();
      toast('Variáveis importadas.');
      await refresh();
    });

  function closeImport() {
    setImporting(false);
    setContent('');
    setPreview(null);
    setError(null);
  }

  const edit = (variable: Variable | null) => {
    setError(null);
    setIsNew(!variable);
    setEditing(
      variable
        ? { key: variable.key, secret: variable.secret, scope: variable.scope, value: variable.value ?? '' }
        : { key: '', secret: true, scope: 'runtime', value: '' },
    );
  };

  return (
    <div className="flex flex-col gap-4">
      <PendingChanges environment={environment} />
      <Panel
        title="Variáveis"
        actions={
          canEdit ? (
            <div className="flex gap-2">
              <button type="button" className="btn btn-small" onClick={() => setImporting(true)}>
                Importar .env
              </button>
              <button type="button" className="btn btn-primary btn-small" onClick={() => edit(null)}>
                Adicionar
              </button>
            </div>
          ) : null
        }
      >
        <p className="mb-3 text-[0.8125rem] text-muted">
          Segredos não podem ser lidos depois de salvos. A plataforma define{' '}
          <code className="font-mono">PORT</code> e as variáveis que começam com{' '}
          <code className="font-mono">OXCLOUD_</code>.
        </p>
        <ErrorNotice error={variables.error} onRetry={() => variables.refetch()} />
        {variables.isLoading ? <Loading /> : null}
        {variables.data?.items.length === 0 ? <Empty title="Nenhuma variável neste ambiente" /> : null}
        <ul className="divide-y divide-border">
          {variables.data?.items.map((variable) => (
            <li key={variable.key} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-0 flex-1">
                <p className="break-all font-mono font-semibold">{variable.key}</p>
                <p className="text-[0.8125rem] text-muted">
                  {scopeLabel[variable.scope]}, alterada em {formatDateTime(variable.updatedAt)}
                </p>
              </div>
              <span className="max-w-72 truncate font-mono text-[0.8125rem]">
                {variable.secret ? '•••••••• (segredo)' : variable.value}
              </span>
              {canEdit ? (
                <div className="flex gap-1">
                  <button type="button" className="btn btn-small" onClick={() => edit(variable)}>
                    {variable.secret ? 'Substituir' : 'Editar'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-quiet btn-small"
                    onClick={() => setRemoving(variable.key)}
                  >
                    Remover
                  </button>
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>

      <Modal
        title={isNew ? 'Adicionar variável' : `Alterar ${editing?.key}`}
        open={editing !== null}
        onClose={() => setEditing(null)}
      >
        <ErrorNotice error={error} />
        {editing ? (
          <form onSubmit={save} className="flex flex-col gap-4">
            {isNew ? (
              <Field label="Nome">
                {(props) => (
                  <input
                    {...props}
                    className="input font-mono"
                    value={editing.key}
                    pattern="[A-Za-z_][A-Za-z0-9_]*"
                    required
                    onChange={(event) => setEditing({ ...editing, key: event.target.value })}
                  />
                )}
              </Field>
            ) : null}
            <Field label="Valor">
              {(props) => (
                <textarea
                  {...props}
                  className="input font-mono"
                  rows={3}
                  autoComplete="off"
                  spellCheck={false}
                  value={editing.value}
                  onChange={(event) => setEditing({ ...editing, value: event.target.value })}
                />
              )}
            </Field>
            <ScopeSelect
              value={editing.scope}
              onChange={(value) => setEditing({ ...editing, scope: value })}
            />
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={editing.secret}
                onChange={(event) => setEditing({ ...editing, secret: event.target.checked })}
              />
              Tratar como segredo
            </label>
            {editing.secret && editing.scope !== 'runtime' ? (
              <p className="rounded-lg bg-warn-soft p-3 text-[0.8125rem] text-warn">
                Um segredo usado na construção pode ficar gravado no resultado, como nos arquivos de um site.
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <button type="button" className="btn" onClick={() => setEditing(null)}>
                Cancelar
              </button>
              <button type="submit" className="btn btn-primary">
                Salvar variável
              </button>
            </div>
          </form>
        ) : null}
      </Modal>

      <Modal title="Remover variável" open={removing !== null} onClose={() => setRemoving(null)}>
        <ErrorNotice error={error} />
        <p>
          <code className="font-mono">{removing}</code> deixa de existir neste ambiente. A versão no ar
          continua com o valor atual até a próxima aplicação.
        </p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setRemoving(null)}>
            Manter
          </button>
          <button type="button" className="btn btn-danger" onClick={remove}>
            Remover variável
          </button>
        </div>
      </Modal>

      <Modal title="Importar .env" open={importing} onClose={closeImport}>
        <ErrorNotice error={error} />
        <Field label="Cole o conteúdo do arquivo">
          {(props) => (
            <textarea
              {...props}
              className="input font-mono"
              rows={7}
              spellCheck={false}
              autoComplete="off"
              value={content}
              onChange={(event) => {
                setContent(event.target.value);
                setPreview(null);
              }}
            />
          )}
        </Field>
        <ScopeSelect value={scope} onChange={setScope} />
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={secret} onChange={(event) => setSecret(event.target.checked)} />
          Tratar como segredos
        </label>
        {preview ? (
          <div className="max-h-56 overflow-y-auto rounded-lg border border-border p-3 text-sm">
            {preview.problems.map((problem) => (
              <p key={`${problem.line}-${problem.message}`} className="text-danger">
                Linha {problem.line}: {problem.message}
              </p>
            ))}
            {preview.duplicates.length > 0 ? (
              <p className="text-warn">Repetidas, vale a última: {preview.duplicates.join(', ')}</p>
            ) : null}
            <ul>
              {preview.entries.map((entry) => (
                <li key={`${entry.key}-${entry.line}`} className="flex flex-wrap items-center gap-2">
                  <code className="break-all font-mono">{entry.key}</code>
                  {entry.empty ? <span className="text-muted">vazia</span> : null}
                  {entry.conflict ? (
                    <label className="flex items-center gap-1 text-warn">
                      <input
                        type="checkbox"
                        checked={overwrite.includes(entry.key)}
                        onChange={(event) =>
                          setOverwrite(
                            event.target.checked
                              ? [...overwrite, entry.key]
                              : overwrite.filter((key) => key !== entry.key),
                          )
                        }
                      />
                      já existe, substituir
                    </label>
                  ) : (
                    <span className="text-ok">nova</span>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={closeImport}>
            Cancelar
          </button>
          {preview ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={preview.problems.length > 0 || preview.entries.length === 0}
              onClick={runImport}
            >
              Importar
            </button>
          ) : (
            <button type="button" className="btn btn-primary" disabled={!content.trim()} onClick={review}>
              Conferir
            </button>
          )}
        </div>
      </Modal>
    </div>
  );
}
