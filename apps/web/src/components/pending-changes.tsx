'use client';

import { TriangleAlert } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useCommand } from '@/lib/actions';
import type { EnvironmentDetail } from '@/lib/types';

/** Saved configuration that is not running yet. */
export function PendingChanges({ environment }: { environment: EnvironmentDetail }) {
  const router = useRouter();
  const { busy, run } = useCommand();
  const pending = environment.pendingChanges;
  if (!pending) return null;
  const { added, removed, changed } = pending.variables;
  const items = [
    ...pending.settings.map((change) => change.field),
    ...added.map((key) => `${key} (nova)`),
    ...changed.map((key) => `${key} (alterada)`),
    ...removed.map((key) => `${key} (removida)`),
  ];

  async function apply() {
    const created = await run<{ id: string }>('apply', `/v1/environments/${environment.id}/apply`, {
      accepted: 'Aplicando as alterações.',
    });
    if (created) router.push(`/deploys/${created.id}`);
  }

  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl bg-warn-soft p-4 text-warn">
      <TriangleAlert size={18} aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="font-medium">Alterações pendentes</p>
        <p className="break-words text-[0.8125rem]">{items.join(', ')}</p>
      </div>
      {environment.permissions.deploy ? (
        <button type="button" className="btn btn-small" disabled={busy !== null} onClick={apply}>
          {pending.requiresBuild ? 'Gerar novo build' : 'Aplicar e reiniciar'}
        </button>
      ) : null}
    </div>
  );
}
