'use client';

import { useQueryClient } from '@tanstack/react-query';
import { FolderKanban, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { GlowCard } from '@/components/fx/glow-card';
import { Tilt } from '@/components/fx/tilt';
import { useSession } from '@/components/shell';
import { Empty, ErrorNotice, Field, Loading, Modal, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { type Project, useProjects } from '@/lib/queries';

/** The first names, then how many more, so a card stays one glance tall. */
const SHOWN_PEOPLE = 3;

function responsible(people: Project['people']) {
  const names = people.slice(0, SHOWN_PEOPLE).map((person) => person.name);
  const rest = people.length - names.length;
  return `${names.join(', ')}${rest > 0 ? ` e mais ${rest}` : ''}`;
}

const plural = (total: number, one: string, many: string) => `${total} ${total === 1 ? one : many}`;

export default function Projects() {
  const router = useRouter();
  const queries = useQueryClient();
  const { workspace } = useSession();
  const projects = useProjects(workspace.id);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<'all' | 'with-apps' | 'empty'>('all');
  const term = search.trim().toLocaleLowerCase('pt-BR');
  const shown = (projects.data?.items ?? []).filter(
    (project) =>
      project.name.toLocaleLowerCase('pt-BR').includes(term) &&
      (filter === 'all' || (filter === 'empty') === (project.apps === 0)),
  );

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('name');
    setBusy(true);
    setError(null);
    try {
      const project = await api<{ id: string }>(`/v1/workspaces/${workspace.id}/projects`, {
        method: 'POST',
        body: { name },
      });
      await queries.invalidateQueries({ queryKey: ['projects'] });
      router.push(`/projetos/${project.id}`);
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  const newButton = projects.data?.canCreate ? (
    <button type="button" className="btn btn-primary" onClick={() => setOpen(true)}>
      <Plus size={16} aria-hidden /> Novo projeto
    </button>
  ) : null;

  return (
    <>
      <PageHeader title="Projetos" detail={workspace.name}>
        {newButton}
      </PageHeader>
      <ErrorNotice error={projects.error} onRetry={() => projects.refetch()} />
      {projects.isLoading ? <Loading /> : null}
      {projects.data?.items.length === 0 ? (
        <Empty title="Nenhum projeto ainda" action={newButton}>
          {projects.data.canCreate
            ? 'Um projeto agrupa as aplicações que andam juntas, como “Arcade”.'
            : 'Peça acesso a um projeto a quem administra o workspace.'}
        </Empty>
      ) : null}
      {projects.data && projects.data.items.length > 0 ? (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <input
            type="search"
            className="input max-w-72"
            placeholder="Buscar projeto"
            aria-label="Buscar projeto"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <select
            className="input w-auto"
            aria-label="Mostrar"
            value={filter}
            onChange={(event) => setFilter(event.target.value as typeof filter)}
          >
            <option value="all">Todos os projetos</option>
            <option value="with-apps">Com aplicações</option>
            <option value="empty">Sem aplicações</option>
          </select>
        </div>
      ) : null}
      {projects.data && projects.data.items.length > 0 && shown.length === 0 ? (
        <p role="status" className="text-muted">
          Nenhum projeto corresponde à busca.
        </p>
      ) : null}
      <ul className="page-enter grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {shown.map((project) => (
          <li key={project.id}>
            <Tilt className="h-full">
              <GlowCard className="lift h-full">
                <Link
                  href={`/projetos/${project.id}`}
                  className="flex h-full items-center gap-4 p-5 no-underline"
                >
                  <span className="icon-tile">
                    <FolderKanban size={20} aria-hidden />
                  </span>
                  <span className="min-w-0">
                    <span className="block truncate font-display text-lg">{project.name}</span>
                    <span className="block text-[0.8125rem] text-muted">
                      {plural(project.apps, 'aplicação', 'aplicações')},{' '}
                      {plural(project.environments, 'ambiente', 'ambientes')}
                    </span>
                    <span className="block truncate text-[0.8125rem] text-muted">
                      Responsáveis: {responsible(project.people)}
                    </span>
                  </span>
                </Link>
              </GlowCard>
            </Tilt>
          </li>
        ))}
      </ul>
      <Modal title="Novo projeto" open={open} onClose={() => setOpen(false)}>
        <ErrorNotice error={error} />
        <form onSubmit={create} className="flex flex-col gap-4">
          <Field label="Nome do projeto">
            {(props) => (
              <input {...props} className="input" name="name" required maxLength={60} placeholder="Arcade" />
            )}
          </Field>
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              Cancelar
            </button>
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Criar projeto
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
