'use client';

import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCommand } from '@/lib/actions';
import { api } from '@/lib/api';
import { sourceLabel } from '@/lib/format';
import type { RollbackPreview } from '@/lib/types';
import { ErrorNotice, Loading, Modal } from './ui';

export function RollbackDialog({
  environmentId,
  releaseId,
  onClose,
}: {
  environmentId: string;
  releaseId: string | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const { busy, run } = useCommand();
  const preview = useQuery({
    queryKey: ['rollback-preview', environmentId, releaseId],
    queryFn: () =>
      api<RollbackPreview>(`/v1/environments/${environmentId}/rollbacks/preview?releaseId=${releaseId}`),
    enabled: Boolean(releaseId),
    gcTime: 0,
  });
  const data = preview.data;

  async function confirm() {
    const created = await run<{ id: string }>('rollback', `/v1/environments/${environmentId}/rollbacks`, {
      body: { releaseId },
      accepted: 'Reversão iniciada.',
    });
    if (created) {
      onClose();
      router.push(`/deploys/${created.id}`);
    }
  }

  return (
    <Modal
      title={data ? `Reverter para #${data.to.deploymentNumber}` : 'Reverter'}
      open={Boolean(releaseId)}
      onClose={onClose}
    >
      <ErrorNotice error={preview.error} />
      {preview.isLoading ? <Loading rows={3} /> : null}
      {data ? (
        <>
          <dl className="grid gap-3 sm:grid-cols-2">
            <div>
              <dt className="text-[0.8125rem] text-muted">No ar agora</dt>
              <dd>
                {data.from ? `#${data.from.deploymentNumber}, ${sourceLabel(data.from.source)}` : 'Nada'}
              </dd>
            </div>
            <div>
              <dt className="text-[0.8125rem] text-muted">Passará a ser</dt>
              <dd>
                #{data.to.deploymentNumber}, {sourceLabel(data.to.source)}
              </dd>
            </div>
          </dl>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>A imagem guardada é reutilizada, sem construir de novo.</li>
            <li>Os segredos atuais continuam valendo.</li>
            <li>{data.impact}</li>
            <li>{data.dataRisk}</li>
          </ul>
          {data.settingsDiff.length > 0 ? (
            <div>
              <h3>Configuração que volta</h3>
              <ul className="mt-1 text-sm">
                {data.settingsDiff.map((change) => (
                  <li key={change.field} className="break-all font-mono">
                    {change.field}: {String(change.from ?? '—')} → {String(change.to ?? '—')}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {data.reason ? <p className="rounded-lg bg-warn-soft p-3 text-warn">{data.reason}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" className="btn" onClick={onClose}>
              Cancelar
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={!data.eligible || busy !== null}
              onClick={confirm}
            >
              Reverter para #{data.to.deploymentNumber}
            </button>
          </div>
        </>
      ) : null}
    </Modal>
  );
}
