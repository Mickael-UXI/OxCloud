'use client';

import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useState } from 'react';
import { useSession } from '@/components/shell';
import { roleLabel } from '@/components/status';
import {
  CopyButton,
  Empty,
  ErrorNotice,
  Field,
  Loading,
  Modal,
  PageHeader,
  Panel,
  useToast,
} from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';
import { useProjects } from '@/lib/queries';

interface Grant {
  projectId: string;
  canDeployProduction: boolean;
  canViewLogs: boolean;
  canUseTerminal: boolean;
  canManageSecrets: boolean;
}

interface Member {
  userId: string;
  name: string;
  email: string | null;
  role: string;
  grants: Grant[];
}

interface Invitation {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  expired: boolean;
}

const grantLabels: [keyof Omit<Grant, 'projectId'>, string][] = [
  ['canDeployProduction', 'Publicar em produção'],
  ['canViewLogs', 'Ver logs'],
  ['canUseTerminal', 'Abrir terminal'],
  ['canManageSecrets', 'Gerenciar segredos'],
];

const defaultGrant = {
  canDeployProduction: true,
  canViewLogs: true,
  canUseTerminal: false,
  canManageSecrets: false,
};

function GrantsDialog({ member, onClose }: { member: Member | null; onClose: () => void }) {
  const toast = useToast();
  const queries = useQueryClient();
  const { workspace } = useSession();
  const projects = useProjects(workspace.id);
  const [error, setError] = useState<unknown>(null);

  async function save(projectId: string, grant: Omit<Grant, 'projectId'> | null) {
    setError(null);
    try {
      if (grant) {
        await api(`/v1/projects/${projectId}/grants`, {
          method: 'PUT',
          body: { userId: member!.userId, ...grant },
        });
      } else await api(`/v1/projects/${projectId}/grants/${member!.userId}`, { method: 'DELETE' });
      await queries.invalidateQueries({ queryKey: ['members'] });
      toast('Acesso atualizado.');
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <Modal title={`Projetos de ${member?.name ?? ''}`} open={member !== null} onClose={onClose}>
      <ErrorNotice error={error} />
      {projects.data?.items.length === 0 ? <p>Este workspace ainda não tem projetos.</p> : null}
      {projects.data?.items.map((project) => {
        const grant = member?.grants.find((item) => item.projectId === project.id);
        return (
          <fieldset key={project.id} className="rounded-lg border border-border p-3">
            <legend className="px-1 font-medium">{project.name}</legend>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={Boolean(grant)}
                onChange={(event) => save(project.id, event.target.checked ? defaultGrant : null)}
              />
              Participa deste projeto
            </label>
            {grant ? (
              <div className="mt-2 grid gap-1 pl-6 sm:grid-cols-2">
                {grantLabels.map(([key, label]) => (
                  <label key={key} className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={grant[key]}
                      onChange={(event) => {
                        const { projectId: _, ...rest } = grant;
                        save(project.id, {
                          canDeployProduction: rest.canDeployProduction,
                          canViewLogs: rest.canViewLogs,
                          canUseTerminal: rest.canUseTerminal,
                          canManageSecrets: rest.canManageSecrets,
                          [key]: event.target.checked,
                        });
                      }}
                    />
                    {label}
                  </label>
                ))}
              </div>
            ) : null}
          </fieldset>
        );
      })}
      <p className="text-[0.8125rem] text-muted">
        Proprietários e administradores têm acesso a todos os projetos. A função “Leitura” nunca publica nem
        abre terminal.
      </p>
    </Modal>
  );
}

function Members() {
  const toast = useToast();
  const queries = useQueryClient();
  const { me, workspace } = useSession();
  const manage = workspace.role === 'owner' || workspace.role === 'admin';
  const projects = useProjects(workspace.id);
  const [error, setError] = useState<unknown>(null);
  const [link, setLink] = useState('');
  const [grantsFor, setGrantsFor] = useState<string | null>(null);
  const [removing, setRemoving] = useState<Member | null>(null);

  const members = useQuery({
    queryKey: ['members', workspace.id],
    queryFn: () => api<{ items: Member[] }>(`/v1/workspaces/${workspace.id}/members`),
  });
  const invitations = useQuery({
    queryKey: ['invitations', workspace.id],
    queryFn: () => api<{ items: Invitation[] }>(`/v1/workspaces/${workspace.id}/invitations`),
    enabled: manage,
  });

  async function attempt(work: () => Promise<unknown>, done: string) {
    setError(null);
    try {
      await work();
      toast(done);
    } catch (failure) {
      setError(failure);
    }
    await queries.invalidateQueries();
  }

  function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    attempt(async () => {
      const result = await api<{ link: string }>(`/v1/workspaces/${workspace.id}/invitations`, {
        method: 'POST',
        body: { email: data.get('email'), role: data.get('role'), projectIds: data.getAll('projects') },
      });
      setLink(result.link);
      form.reset();
    }, 'Convite criado.');
  }

  const roles =
    workspace.role === 'owner' ? ['owner', 'admin', 'developer', 'viewer'] : ['developer', 'viewer'];
  const mayChange = (member: Member) =>
    manage && (workspace.role === 'owner' || ['developer', 'viewer'].includes(member.role));

  return (
    <>
      <Panel title="Pessoas">
        <ErrorNotice error={error ?? members.error} />
        {members.isLoading ? <Loading /> : null}
        <ul className="divide-y divide-border">
          {members.data?.items.map((member) => (
            <li key={member.userId} className="flex flex-wrap items-center gap-3 py-2.5">
              <div className="min-w-40 flex-1">
                <p className="font-medium">
                  {member.name}
                  {member.userId === me.user.id ? ' (você)' : ''}
                </p>
                <p className="text-[0.8125rem] text-muted">{member.email}</p>
              </div>
              {mayChange(member) ? (
                <select
                  className="input w-auto"
                  aria-label={`Função de ${member.name}`}
                  value={member.role}
                  onChange={(event) =>
                    attempt(
                      () =>
                        api(`/v1/workspaces/${workspace.id}/members/${member.userId}`, {
                          method: 'PATCH',
                          body: { role: event.target.value },
                        }),
                      'Função alterada.',
                    )
                  }
                >
                  {roles.map((role) => (
                    <option key={role} value={role}>
                      {roleLabel[role]}
                    </option>
                  ))}
                </select>
              ) : (
                <span>{roleLabel[member.role]}</span>
              )}
              {manage && ['developer', 'viewer'].includes(member.role) ? (
                <button type="button" className="btn btn-small" onClick={() => setGrantsFor(member.userId)}>
                  Projetos
                </button>
              ) : null}
              {mayChange(member) || member.userId === me.user.id ? (
                <button type="button" className="btn btn-quiet btn-small" onClick={() => setRemoving(member)}>
                  {member.userId === me.user.id ? 'Sair' : 'Remover'}
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      </Panel>

      {manage ? (
        <Panel title="Convidar">
          <form onSubmit={invite} className="flex flex-col gap-3">
            <div className="grid gap-3 sm:grid-cols-[2fr_1fr]">
              <Field label="E-mail">
                {(props) => <input {...props} className="input" type="email" name="email" required />}
              </Field>
              <Field label="Função">
                {(props) => (
                  <select {...props} className="input" name="role" defaultValue="developer">
                    {roles
                      .filter((role) => role !== 'owner')
                      .map((role) => (
                        <option key={role} value={role}>
                          {roleLabel[role]}
                        </option>
                      ))}
                  </select>
                )}
              </Field>
            </div>
            {projects.data?.items.length ? (
              <fieldset className="flex flex-wrap gap-3">
                <legend className="mb-1 text-sm font-medium">Projetos (para desenvolvedor e leitura)</legend>
                {projects.data.items.map((project) => (
                  <label key={project.id} className="flex items-center gap-2">
                    <input type="checkbox" name="projects" value={project.id} />
                    {project.name}
                  </label>
                ))}
              </fieldset>
            ) : null}
            <button type="submit" className="btn btn-primary self-start">
              Criar convite
            </button>
          </form>
          {link ? (
            <div className="mt-3 rounded-lg bg-accent-soft p-3">
              <p className="text-sm">Envie este link à pessoa convidada. Ele é mostrado só agora.</p>
              <p className="break-all font-mono text-[0.8125rem]">{link}</p>
              <CopyButton value={link} label="Copiar link" />
            </div>
          ) : null}
          <ul className="mt-3 divide-y divide-border">
            {invitations.data?.items.map((invitation) => (
              <li key={invitation.id} className="flex flex-wrap items-center gap-3 py-2">
                <span className="min-w-0 flex-1 break-all">{invitation.email}</span>
                <span className="text-[0.8125rem] text-muted">
                  {roleLabel[invitation.role]},{' '}
                  {invitation.expired ? 'expirado' : `expira em ${formatDateTime(invitation.expiresAt)}`}
                </span>
                <button
                  type="button"
                  className="btn btn-quiet btn-small"
                  onClick={() =>
                    attempt(
                      () =>
                        api(`/v1/workspaces/${workspace.id}/invitations/${invitation.id}`, {
                          method: 'DELETE',
                        }),
                      'Convite revogado.',
                    )
                  }
                >
                  Revogar
                </button>
              </li>
            ))}
          </ul>
        </Panel>
      ) : null}

      <GrantsDialog
        member={members.data?.items.find((member) => member.userId === grantsFor) ?? null}
        onClose={() => setGrantsFor(null)}
      />
      <Modal
        title={removing?.userId === me.user.id ? 'Sair do workspace' : 'Remover pessoa'}
        open={removing !== null}
        onClose={() => setRemoving(null)}
      >
        <p>{removing?.name} perde o acesso imediatamente, inclusive a logs e terminais abertos.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setRemoving(null)}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn btn-danger"
            onClick={() => {
              const target = removing!;
              setRemoving(null);
              attempt(
                () => api(`/v1/workspaces/${workspace.id}/members/${target.userId}`, { method: 'DELETE' }),
                'Acesso removido.',
              );
            }}
          >
            Confirmar
          </button>
        </div>
      </Modal>
    </>
  );
}

interface GitHubStatus {
  configured: boolean;
  missing: string[];
  canManage: boolean;
  installations: { id: string; accountLogin: string; suspended: boolean }[];
}

function GitHubConnection() {
  const toast = useToast();
  const queries = useQueryClient();
  const { workspace } = useSession();
  const [error, setError] = useState<unknown>(null);
  const github = useQuery({
    queryKey: ['github', workspace.id],
    queryFn: () => api<GitHubStatus>(`/v1/workspaces/${workspace.id}/github`),
  });

  useEffect(() => {
    const result = new URLSearchParams(location.search).get('github');
    if (result === 'conectado') toast('Conta do GitHub conectada.');
    if (result === 'em-uso') toast('Esta instalação do GitHub já pertence a outro workspace.', 'danger');
  }, [toast]);

  async function connect() {
    setError(null);
    try {
      const { url } = await api<{ url: string }>(`/v1/workspaces/${workspace.id}/github/connect`, {
        method: 'POST',
      });
      location.assign(url);
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <Panel title="GitHub">
      <ErrorNotice error={error ?? github.error} />
      {github.isLoading ? <Loading rows={1} /> : null}
      {github.data && !github.data.configured ? (
        <>
          <p className="mb-2">
            A integração ainda não está configurada nesta instalação. Faltam no arquivo .env:
          </p>
          <ul className="mb-3 list-disc pl-5 font-mono text-sm">
            {github.data.missing.map((name) => (
              <li key={name}>{name}</li>
            ))}
          </ul>
        </>
      ) : null}
      <ul className="divide-y divide-border">
        {github.data?.installations.map((installation) => (
          <li key={installation.id} className="flex items-center gap-3 py-2">
            <span className="flex-1">
              {installation.accountLogin}
              {installation.suspended ? ' (suspensa no GitHub)' : ''}
            </span>
            {github.data.canManage ? (
              <button
                type="button"
                className="btn btn-quiet btn-small"
                onClick={async () => {
                  try {
                    await api(`/v1/workspaces/${workspace.id}/github/${installation.id}`, {
                      method: 'DELETE',
                    });
                    toast('Conta desconectada.');
                    await queries.invalidateQueries({ queryKey: ['github'] });
                  } catch (failure) {
                    setError(failure);
                  }
                }}
              >
                Desconectar
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {github.data?.canManage ? (
        <button type="button" className="btn mt-2" disabled={!github.data.configured} onClick={connect}>
          Conectar GitHub
        </button>
      ) : null}
    </Panel>
  );
}

interface Session {
  id: string;
  current: boolean;
  userAgent: string | null;
  ipAddress: string | null;
  createdAt: string;
  expiresAt: string;
}

function Sessions() {
  const toast = useToast();
  const queries = useQueryClient();
  const sessions = useQuery({
    queryKey: ['sessions'],
    queryFn: () => api<{ items: Session[] }>('/v1/me/sessions'),
  });

  async function end(id: string) {
    try {
      await api(`/v1/me/sessions/${id}`, { method: 'DELETE' });
      toast('Sessão encerrada.');
      await queries.invalidateQueries({ queryKey: ['sessions'] });
    } catch {
      toast('Não foi possível encerrar a sessão.', 'danger');
    }
  }

  return (
    <Panel title="Suas sessões">
      <ErrorNotice error={sessions.error} />
      {sessions.isLoading ? <Loading rows={2} /> : null}
      <ul className="divide-y divide-border">
        {sessions.data?.items.map((session) => (
          <li key={session.id} className="flex flex-wrap items-center gap-3 py-2">
            <div className="min-w-0 flex-1">
              <p className="truncate">{session.userAgent ?? 'Cliente desconhecido'}</p>
              <p className="text-[0.8125rem] text-muted">
                {session.ipAddress ? `${session.ipAddress}, ` : ''}desde {formatDateTime(session.createdAt)}
              </p>
            </div>
            {session.current ? (
              <span className="text-[0.8125rem] text-muted">Esta sessão</span>
            ) : (
              <button type="button" className="btn btn-quiet btn-small" onClick={() => end(session.id)}>
                Encerrar
              </button>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

interface AuditEvent {
  id: string;
  action: string;
  targetType: string;
  actorName: string | null;
  createdAt: string;
}

function Audit() {
  const { workspace } = useSession();
  const audit = useInfiniteQuery({
    queryKey: ['audit', workspace.id],
    queryFn: ({ pageParam }) =>
      api<{ items: AuditEvent[]; nextCursor: string | null }>(
        `/v1/workspaces/${workspace.id}/audit?limit=20${pageParam ? `&cursor=${encodeURIComponent(pageParam)}` : ''}`,
      ),
    initialPageParam: '',
    getNextPageParam: (last) => last.nextCursor ?? undefined,
  });
  const items = audit.data?.pages.flatMap((page) => page.items) ?? [];
  return (
    <Panel title="Auditoria">
      <ErrorNotice error={audit.error} />
      {audit.isLoading ? <Loading rows={3} /> : null}
      {audit.data && items.length === 0 ? <Empty title="Nenhum registro ainda" /> : null}
      <div className="max-h-96 overflow-auto">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">Quando</th>
              <th scope="col">Quem</th>
              <th scope="col">Ação</th>
            </tr>
          </thead>
          <tbody>
            {items.map((event) => (
              <tr key={event.id}>
                <td className="whitespace-nowrap">{formatDateTime(event.createdAt)}</td>
                <td>{event.actorName ?? 'Plataforma'}</td>
                <td className="font-mono text-[0.8125rem]">{event.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {audit.hasNextPage ? (
        <button type="button" className="btn btn-small mt-2" onClick={() => audit.fetchNextPage()}>
          Carregar mais
        </button>
      ) : null}
    </Panel>
  );
}

function Workspace() {
  const toast = useToast();
  const queries = useQueryClient();
  const { workspace, setWorkspace } = useSession();
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>, create: boolean) {
    event.preventDefault();
    const form = event.currentTarget;
    const name = new FormData(form).get('name');
    setError(null);
    try {
      const result = await api<{ id: string }>(create ? '/v1/workspaces' : `/v1/workspaces/${workspace.id}`, {
        method: create ? 'POST' : 'PATCH',
        body: { name },
      });
      await queries.invalidateQueries({ queryKey: ['me'] });
      if (create) {
        setWorkspace(result.id);
        form.reset();
      }
      toast(create ? 'Workspace criado.' : 'Nome salvo.');
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <Panel title="Workspace">
      <ErrorNotice error={error} />
      {workspace.role === 'owner' || workspace.role === 'admin' ? (
        <form
          key={workspace.id}
          onSubmit={(event) => submit(event, false)}
          className="mb-4 flex flex-wrap items-end gap-2"
        >
          <Field label="Nome">
            {(props) => (
              <input
                {...props}
                className="input"
                name="name"
                defaultValue={workspace.name}
                required
                maxLength={60}
              />
            )}
          </Field>
          <button type="submit" className="btn">
            Salvar nome
          </button>
        </form>
      ) : null}
      <form onSubmit={(event) => submit(event, true)} className="flex flex-wrap items-end gap-2">
        <Field label="Novo workspace">
          {(props) => <input {...props} className="input" name="name" required maxLength={60} />}
        </Field>
        <button type="submit" className="btn">
          Criar workspace
        </button>
      </form>
    </Panel>
  );
}

export default function Team() {
  const { workspace } = useSession();
  const manage = workspace.role === 'owner' || workspace.role === 'admin';
  return (
    <>
      <PageHeader
        title="Equipe e conta"
        detail={`${workspace.name}, sua função: ${roleLabel[workspace.role]}`}
      />
      <div key={workspace.id} className="grid gap-4 xl:grid-cols-2">
        <div className="flex min-w-0 flex-col gap-4">
          <Members />
          <GitHubConnection />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <Workspace />
          <Sessions />
          {manage ? <Audit /> : null}
        </div>
      </div>
    </>
  );
}
