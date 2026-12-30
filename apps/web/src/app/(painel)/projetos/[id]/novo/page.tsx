'use client';

import type { AppType } from '@oxcloud/contracts/states';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { defaultSettings, runtimeLabel, SettingsFields } from '@/components/settings-fields';
import { appTypeLabel } from '@/components/status';
import { Empty, ErrorNotice, Field, Loading, PageHeader, useToast } from '@/components/ui';
import { api, idempotencyKey } from '@/lib/api';
import { formatCpu, formatMemory } from '@/lib/format';
import { useProjectApps } from '@/lib/queries';
import type { ServiceSettings } from '@/lib/types';
import { useSettled } from '@/lib/use-settled';

interface Example {
  id: string;
  label: string;
  description: string;
  type: AppType;
  defaultVariant: string;
  variants: { id: string; label: string; description: string }[];
  settings: Partial<ServiceSettings>;
}

interface GitHubStatus {
  configured: boolean;
  missing: string[];
  canManage: boolean;
  installations: { id: string; accountLogin: string; suspended: boolean }[];
}

interface Variable {
  id: string;
  key: string;
  value: string;
  secret: boolean;
  scope: 'runtime' | 'build' | 'both';
}

const STEPS = ['Origem', 'Serviço', 'Variáveis', 'Revisar'];

interface Detection {
  runtime: ServiceSettings['runtime'] | null;
  packageManager: string | null;
  buildCommand: string | null;
  startCommand: string | null;
  outputDir: string | null;
}

export default function NewApplication() {
  const { id: projectId } = useParams<{ id: string }>();
  const router = useRouter();
  const queries = useQueryClient();
  const toast = useToast();
  const project = useProjectApps(projectId);
  const workspaceId = project.data?.project.workspaceId;

  // Everything lives here, so going back a step keeps what was typed.
  const [step, setStep] = useState(0);
  const [origin, setOrigin] = useState<'example' | 'github'>('example');
  const [exampleId, setExampleId] = useState('');
  const [variant, setVariant] = useState('');
  const [installationId, setInstallationId] = useState('');
  const [repo, setRepo] = useState('');
  const [repoQuery, setRepoQuery] = useState('');
  const [repoPage, setRepoPage] = useState(1);
  const [branch, setBranch] = useState('');
  const [branchQuery, setBranchQuery] = useState('');
  const [branchPage, setBranchPage] = useState(1);
  const [autoDeploy, setAutoDeploy] = useState(true);
  const [name, setName] = useState('');
  const [type, setType] = useState<AppType>('api');
  const [settings, setSettings] = useState<ServiceSettings>(defaultSettings('api'));
  const [variables, setVariables] = useState<Variable[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const request = useRef(idempotencyKey());

  const catalog = useQuery({
    queryKey: ['catalog'],
    queryFn: () => api<{ examples: Example[] }>('/v1/catalog'),
  });
  const github = useQuery({
    queryKey: ['github', workspaceId],
    queryFn: () => api<GitHubStatus>(`/v1/workspaces/${workspaceId}/github`),
    enabled: Boolean(workspaceId) && origin === 'github',
  });
  const installation = installationId || github.data?.installations.find((item) => !item.suspended)?.id || '';
  const repositories = useQuery({
    queryKey: ['repositories', installation, repoQuery, repoPage],
    queryFn: () =>
      api<{
        repositories: { fullName: string; defaultBranch: string; private: boolean }[];
        nextPage: number | null;
      }>(
        `/v1/workspaces/${workspaceId}/github/${installation}/repositories?page=${repoPage}&query=${encodeURIComponent(repoQuery)}`,
      ),
    enabled: Boolean(installation) && origin === 'github',
    placeholderData: keepPreviousData,
  });
  const branches = useQuery({
    queryKey: ['branches', installation, repo, branchQuery, branchPage],
    queryFn: () =>
      api<{ branches: string[]; nextPage: number | null; truncated: boolean }>(
        `/v1/workspaces/${workspaceId}/github/${installation}/branches?repo=${encodeURIComponent(repo)}&page=${branchPage}&query=${encodeURIComponent(branchQuery)}`,
      ),
    enabled: Boolean(installation && repo),
    placeholderData: keepPreviousData,
  });

  const rootDir = useSettled(settings.rootDir);
  const detectionKey = JSON.stringify([installation, repo, branch, rootDir, type]);
  const detection = useQuery({
    queryKey: ['detect', detectionKey],
    queryFn: () =>
      api<Detection>(
        `/v1/workspaces/${workspaceId}/github/${installation}/detect?${new URLSearchParams({ repo, branch, rootDir, type })}`,
      ),
    enabled: origin === 'github' && Boolean(installation && repo && branch),
    retry: false,
  });
  // Each choice of repository, folder and type is suggested once, so later edits stay.
  const suggested = useRef('');
  useEffect(() => {
    const found = detection.data;
    if (!found?.runtime || suggested.current === detectionKey) return;
    suggested.current = detectionKey;
    const { runtime, buildCommand, startCommand, outputDir } = found;
    setSettings((current) => ({ ...current, runtime, buildCommand, startCommand, outputDir }));
  }, [detection.data, detectionKey]);

  const example = catalog.data?.examples.find((item) => item.id === exampleId);

  function chooseExample(next: Example) {
    setExampleId(next.id);
    setVariant(next.defaultVariant);
    setType(next.type);
    setSettings({ ...defaultSettings(next.type), buildCommand: null, ...next.settings });
    if (!name || catalog.data?.examples.some((item) => item.label === name)) setName(next.label);
  }

  function chooseType(next: AppType) {
    setType(next);
    setSettings(defaultSettings(next));
  }

  const originReady = origin === 'example' ? Boolean(example) : Boolean(installation && repo && branch);

  async function publish() {
    setBusy(true);
    setError(null);
    try {
      const created = await api<{
        environmentId: string;
        deploymentId: string | null;
        blocked: string | null;
      }>(`/v1/projects/${projectId}/apps`, {
        method: 'POST',
        headers: request.current,
        body: {
          name,
          type,
          source:
            origin === 'example'
              ? { kind: 'example', exampleId, variant }
              : {
                  kind: 'github',
                  installationId: installation,
                  repoFullName: repo,
                  branch,
                  rootDir: settings.rootDir,
                  autoDeploy,
                },
          settings,
          variables: variables.filter((variable) => variable.key).map(({ id: _, ...variable }) => variable),
        },
      });
      await queries.invalidateQueries({ queryKey: ['project-apps', projectId] });
      if (created.blocked) toast(`Aplicação criada, mas não publicada: ${created.blocked}`, 'danger');
      router.push(
        created.deploymentId ? `/deploys/${created.deploymentId}` : `/ambientes/${created.environmentId}`,
      );
    } catch (failure) {
      request.current = idempotencyKey();
      setError(failure);
      setBusy(false);
    }
  }

  function next(event: FormEvent) {
    event.preventDefault();
    setError(null);
    if (step < STEPS.length - 1) setStep(step + 1);
    else publish();
  }

  if (project.isLoading) return <Loading />;
  if (project.data && !project.data.canCreate) {
    return <Empty title="Sua função não permite criar aplicações neste projeto" />;
  }

  return (
    <>
      <PageHeader title="Nova aplicação" detail={project.data?.project.name}>
        <Link href={`/projetos/${projectId}`} className="btn btn-quiet">
          Cancelar
        </Link>
      </PageHeader>
      <ol aria-label="Etapas" className="mb-5 flex flex-wrap gap-2">
        {STEPS.map((label, index) => (
          <li key={label}>
            <button
              type="button"
              className={`btn btn-small ${index === step ? 'btn-primary' : 'btn-quiet'}`}
              aria-current={index === step ? 'step' : undefined}
              disabled={index > step}
              onClick={() => setStep(index)}
            >
              {index < step ? <Check size={14} aria-hidden /> : <span>{index + 1}.</span>} {label}
            </button>
          </li>
        ))}
      </ol>
      <ErrorNotice error={project.error ?? error} />
      <form onSubmit={next} className="panel flex flex-col gap-5 p-5">
        {step === 0 ? (
          <>
            <div role="radiogroup" aria-label="Origem do código" className="flex flex-wrap gap-2">
              {(['example', 'github'] as const).map((option) => (
                <label
                  key={option}
                  className={`btn ${origin === option ? 'border-accent bg-accent-soft' : ''}`}
                >
                  <input
                    type="radio"
                    name="origin"
                    checked={origin === option}
                    onChange={() => setOrigin(option)}
                  />
                  {option === 'example' ? 'Exemplo pronto' : 'Repositório do GitHub'}
                </label>
              ))}
            </div>
            {origin === 'example' ? (
              <>
                <ErrorNotice error={catalog.error} onRetry={() => catalog.refetch()} />
                {catalog.isLoading ? <Loading /> : null}
                <div role="radiogroup" aria-label="Exemplo" className="grid gap-3 md:grid-cols-3">
                  {catalog.data?.examples.map((item) => (
                    <label
                      key={item.id}
                      className={`panel flex cursor-pointer flex-col gap-1 p-4 ${exampleId === item.id ? 'border-accent bg-accent-soft' : ''}`}
                    >
                      <span className="flex items-center gap-2 font-medium">
                        <input
                          type="radio"
                          name="example"
                          checked={exampleId === item.id}
                          onChange={() => chooseExample(item)}
                        />
                        {item.label}
                      </span>
                      <span className="text-[0.8125rem] text-muted">{item.description}</span>
                    </label>
                  ))}
                </div>
                {example && example.variants.length > 1 ? (
                  <Field
                    label="Versão do exemplo"
                    hint={example.variants.find((item) => item.id === variant)?.description}
                  >
                    {(props) => (
                      <select
                        {...props}
                        className="input"
                        value={variant}
                        onChange={(event) => setVariant(event.target.value)}
                      >
                        {example.variants.map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.label}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                ) : null}
              </>
            ) : github.isLoading ? (
              <Loading />
            ) : github.data && !github.data.configured ? (
              <Empty title="A integração com o GitHub não está configurada">
                Quem administra a instalação precisa definir no .env: {github.data.missing.join(', ')}.
                Enquanto isso, publique um dos exemplos.
              </Empty>
            ) : github.data && github.data.installations.length === 0 ? (
              <Empty
                title="Nenhuma conta do GitHub conectada"
                action={
                  github.data.canManage ? (
                    <Link href="/equipe" className="btn btn-primary">
                      Conectar GitHub
                    </Link>
                  ) : null
                }
              >
                A conexão é feita por quem administra o workspace.
              </Empty>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2">
                <ErrorNotice error={github.error ?? repositories.error ?? branches.error} />
                <Field label="Conta">
                  {(props) => (
                    <select
                      {...props}
                      className="input"
                      value={installation}
                      onChange={(event) => {
                        setInstallationId(event.target.value);
                        setRepo('');
                        setBranch('');
                        setRepoPage(1);
                      }}
                    >
                      {github.data?.installations.map((item) => (
                        <option key={item.id} value={item.id} disabled={item.suspended}>
                          {item.accountLogin}
                          {item.suspended ? ' (suspensa)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <Field label="Buscar repositório">
                  {(props) => (
                    <input
                      {...props}
                      className="input"
                      value={repoQuery}
                      onChange={(event) => {
                        setRepoQuery(event.target.value);
                        setRepoPage(1);
                      }}
                    />
                  )}
                </Field>
                <Field label="Repositório">
                  {(props) => (
                    <select
                      {...props}
                      className="input"
                      value={repo}
                      required
                      onChange={(event) => {
                        const chosen = repositories.data?.repositories.find(
                          (item) => item.fullName === event.target.value,
                        );
                        setRepo(event.target.value);
                        setBranch(chosen?.defaultBranch ?? '');
                        setBranchQuery('');
                        setBranchPage(1);
                        if (chosen && !name) setName(chosen.fullName.split('/')[1]!);
                      }}
                    >
                      <option value="">Escolha</option>
                      {repo && !repositories.data?.repositories.some((item) => item.fullName === repo) ? (
                        <option value={repo}>{repo}</option>
                      ) : null}
                      {repositories.data?.repositories.map((item) => (
                        <option key={item.fullName} value={item.fullName}>
                          {item.fullName}
                          {item.private ? ' (privado)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <div className="flex items-end gap-2">
                  <button
                    type="button"
                    className="btn"
                    disabled={repoPage <= 1}
                    onClick={() => setRepoPage(repoPage - 1)}
                  >
                    Anteriores
                  </button>
                  <button
                    type="button"
                    className="btn"
                    disabled={!repositories.data?.nextPage}
                    onClick={() => setRepoPage(repoPage + 1)}
                  >
                    Próximos
                  </button>
                </div>
                <Field
                  label="Buscar branch"
                  hint={
                    branches.data?.truncated
                      ? 'A busca parou antes do fim da lista. Digite um nome mais específico.'
                      : null
                  }
                >
                  {(props) => (
                    <input
                      {...props}
                      className="input"
                      value={branchQuery}
                      disabled={!repo}
                      onChange={(event) => {
                        setBranchQuery(event.target.value);
                        setBranchPage(1);
                      }}
                    />
                  )}
                </Field>
                <Field label="Branch">
                  {(props) => (
                    <select
                      {...props}
                      className="input"
                      value={branch}
                      required
                      onChange={(event) => setBranch(event.target.value)}
                    >
                      {branch && !branches.data?.branches.includes(branch) ? (
                        <option value={branch}>{branch}</option>
                      ) : null}
                      {branches.data?.branches.map((item) => (
                        <option key={item} value={item}>
                          {item}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                {branchPage > 1 || branches.data?.nextPage ? (
                  <div className="flex items-end gap-2">
                    <button
                      type="button"
                      className="btn"
                      disabled={branchPage <= 1}
                      onClick={() => setBranchPage(branchPage - 1)}
                    >
                      Branches anteriores
                    </button>
                    <button
                      type="button"
                      className="btn"
                      disabled={!branches.data?.nextPage}
                      onClick={() => setBranchPage(branchPage + 1)}
                    >
                      Mais branches
                    </button>
                  </div>
                ) : null}
                <label className="flex items-center gap-2 self-end pb-2">
                  <input
                    type="checkbox"
                    checked={autoDeploy}
                    onChange={(event) => setAutoDeploy(event.target.checked)}
                  />
                  Publicar a cada push nesta branch
                </label>
              </div>
            )}
          </>
        ) : null}

        {step === 1 ? (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Nome da aplicação">
                {(props) => (
                  <input
                    {...props}
                    className="input"
                    value={name}
                    required
                    maxLength={60}
                    onChange={(event) => setName(event.target.value)}
                  />
                )}
              </Field>
              <Field label="Tipo" hint={origin === 'example' ? 'Definido pelo exemplo.' : undefined}>
                {(props) => (
                  <select
                    {...props}
                    className="input"
                    value={type}
                    disabled={origin === 'example'}
                    onChange={(event) => chooseType(event.target.value as AppType)}
                  >
                    {Object.entries(appTypeLabel).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                )}
              </Field>
            </div>
            {origin === 'github' ? (
              <p role="status" className="text-[0.875rem] text-muted">
                {detection.isFetching
                  ? 'Lendo os arquivos do repositório…'
                  : detection.isError
                    ? 'Não foi possível ler os arquivos do repositório. Preencha os campos à mão.'
                    : detection.data?.runtime
                      ? `Sugerido pelos arquivos: ${runtimeLabel[detection.data.runtime]}.${
                          detection.data.packageManager
                            ? ` Gerenciador detectado: ${detection.data.packageManager}.`
                            : ''
                        } Você pode mudar qualquer campo.`
                      : 'Não reconhecemos o projeto nesta pasta. Escolha a receita e os comandos.'}
              </p>
            ) : null}
            <SettingsFields
              type={type}
              value={settings}
              onChange={setSettings}
              showRootDir={origin === 'github'}
            />
          </>
        ) : null}

        {step === 2 ? (
          <>
            <p className="text-muted">
              Opcional. Segredos são cifrados e não poderão ser lidos depois.{' '}
              <code className="font-mono">PORT</code> é definida pela plataforma.
            </p>
            {variables.map((variable, index) => {
              const change = (patch: Partial<Variable>) =>
                setVariables(
                  variables.map((item, position) => (position === index ? { ...item, ...patch } : item)),
                );
              return (
                <div key={variable.id} className="grid gap-2 sm:grid-cols-[1fr_1.4fr_auto_auto] sm:items-end">
                  <Field label="Nome">
                    {(props) => (
                      <input
                        {...props}
                        className="input font-mono"
                        value={variable.key}
                        pattern="[A-Za-z_][A-Za-z0-9_]*"
                        required
                        onChange={(event) => change({ key: event.target.value })}
                      />
                    )}
                  </Field>
                  <Field label="Valor">
                    {(props) => (
                      <input
                        {...props}
                        className="input font-mono"
                        type={variable.secret ? 'password' : 'text'}
                        autoComplete="off"
                        value={variable.value}
                        onChange={(event) => change({ value: event.target.value })}
                      />
                    )}
                  </Field>
                  <label className="flex min-h-10 items-center gap-2">
                    <input
                      type="checkbox"
                      checked={variable.secret}
                      onChange={(event) => change({ secret: event.target.checked })}
                    />
                    Segredo
                  </label>
                  <button
                    type="button"
                    className="btn btn-quiet"
                    aria-label={`Remover ${variable.key || 'variável'}`}
                    onClick={() => setVariables(variables.filter((_, position) => position !== index))}
                  >
                    <Trash2 size={16} aria-hidden />
                  </button>
                </div>
              );
            })}
            <button
              type="button"
              className="btn self-start"
              onClick={() =>
                setVariables([
                  ...variables,
                  { id: crypto.randomUUID(), key: '', value: '', secret: true, scope: 'runtime' },
                ])
              }
            >
              <Plus size={16} aria-hidden /> Adicionar variável
            </button>
          </>
        ) : null}

        {step === 3 ? (
          <dl className="grid gap-3 sm:grid-cols-2">
            {[
              ['Nome', name],
              [
                'Origem',
                origin === 'example' ? `${example?.label} (${variant})` : `${repo} na branch ${branch}`,
              ],
              ['Tipo', appTypeLabel[type]],
              ['Receita', runtimeLabel[settings.runtime]],
              ['Início', settings.startCommand ?? 'Definido pela imagem'],
              [
                'Porta e saúde',
                type === 'bot' ? 'Sem porta pública' : `${settings.port} ${settings.healthPath}`,
              ],
              ['Recursos', `${formatCpu(settings.cpuMillis)} e ${formatMemory(settings.memoryMb)}`],
              ['Variáveis', variables.length ? variables.map((item) => item.key).join(', ') : 'Nenhuma'],
            ].map(([term, detail]) => (
              <div key={term}>
                <dt className="text-[0.8125rem] text-muted">{term}</dt>
                <dd className="break-words">{detail}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        <div className="flex justify-between gap-2 border-t border-border pt-4">
          <button
            type="button"
            className="btn"
            disabled={step === 0 || busy}
            onClick={() => setStep(step - 1)}
          >
            Voltar
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy || (step === 0 && !originReady)}>
            {step === STEPS.length - 1 ? (busy ? 'Publicando…' : 'Publicar') : 'Continuar'}
          </button>
        </div>
      </form>
    </>
  );
}
