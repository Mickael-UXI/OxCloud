'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { PaperPlane } from '@/components/fx/paper-plane';
import { useSession } from '@/components/shell';
import { ErrorNotice, PageHeader, Panel } from '@/components/ui';
import { api } from '@/lib/api';

/** Stands in for the hosted checkout when no payment keys exist. It collects no payment data. */
export default function SimulatedCheckout() {
  const router = useRouter();
  const { workspace } = useSession();
  // null until the address has been read, so the empty message never flashes on a real checkout.
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setSessionId(new URLSearchParams(location.search).get('sessao') ?? ''), []);

  async function finish(action: 'confirm_payment' | 'fail_payment') {
    setError(null);
    try {
      await api(`/v1/workspaces/${workspace.id}/billing/simulation`, {
        method: 'POST',
        body: { action, sessionId },
      });
      router.push('/uso');
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <>
      <PageHeader title="Simulação de cobrança" detail={workspace.name} />
      <ErrorNotice error={error} />
      <Panel className="mx-auto max-w-xl text-center">
        <span aria-hidden className="float-slow mb-4 inline-block">
          <PaperPlane size={96} />
        </span>
        {sessionId === '' ? (
          <>
            <p className="mb-5">
              Nenhum pagamento em andamento. Escolha um plano em Uso e cobrança para começar uma simulação.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => router.push('/uso')}>
              Ver planos
            </button>
          </>
        ) : (
          <>
            <p className="mb-5">
              Esta tela substitui a página de pagamento enquanto não há chaves configuradas. Nenhum cartão é
              pedido e nada é cobrado. Escolha o resultado a testar.
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <button
                type="button"
                className="btn btn-primary"
                disabled={!sessionId}
                onClick={() => finish('confirm_payment')}
              >
                Simular pagamento aprovado
              </button>
              <button
                type="button"
                className="btn"
                disabled={!sessionId}
                onClick={() => finish('fail_payment')}
              >
                Simular pagamento recusado
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => router.push('/uso')}>
                Desistir
              </button>
            </div>
          </>
        )}
      </Panel>
    </>
  );
}
