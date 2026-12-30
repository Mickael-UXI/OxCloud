'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Plus, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { useState } from 'react';
import { AppList } from '@/components/app-list';
import { Empty, ErrorNotice, Loading, Modal, PageHeader } from '@/components/ui';
import { api } from '@/lib/api';
import { useProjectApps } from '@/lib/queries';

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const queries = useQueryClient();
  const apps = useProjectApps(id);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function remove() {
    setError(null);
    try {
      await api(`/v1/projects/${id}`, { method: 'DELETE' });
      await queries.invalidateQueries({ queryKey: ['projects'] });
      router.push('/projetos');
    } catch (failure) {
      setError(failure);
    }
  }

  const create = apps.data?.canCreate ? (
    <Link href={`/projetos/${id}/novo`} className="btn btn-primary">
      <Plus size={16} aria-hidden /> Nova aplicação
    </Link>
  ) : null;

  return (
    <>
      <PageHeader title={apps.data?.project.name ?? 'Projeto'} detail="Aplicações deste projeto">
        {apps.data?.items.length === 0 ? (
          <button type="button" className="btn btn-quiet" onClick={() => setConfirming(true)}>
            <Trash2 size={16} aria-hidden /> Remover projeto
          </button>
        ) : null}
        {create}
      </PageHeader>
      <ErrorNotice error={apps.error} onRetry={() => apps.refetch()} />
      {apps.isLoading ? <Loading /> : null}
      {apps.data?.items.length === 0 ? (
        <Empty title="Nenhuma aplicação neste projeto" action={create}>
          Publique um bot, uma API ou um site, a partir de um exemplo ou de um repositório.
        </Empty>
      ) : null}
      {apps.data && apps.data.items.length > 0 ? <AppList apps={apps.data.items} /> : null}
      <Modal title="Remover projeto" open={confirming} onClose={() => setConfirming(false)}>
        <ErrorNotice error={error} />
        <p>O projeto “{apps.data?.project.name}” está vazio e deixará de aparecer no workspace.</p>
        <div className="flex justify-end gap-2">
          <button type="button" className="btn" onClick={() => setConfirming(false)}>
            Manter
          </button>
          <button type="button" className="btn btn-danger" onClick={remove}>
            Remover projeto
          </button>
        </div>
      </Modal>
    </>
  );
}
