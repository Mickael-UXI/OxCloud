'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { AuthLayout } from '@/components/auth-layout';
import { roleLabel } from '@/components/status';
import { ErrorNotice, Loading } from '@/components/ui';
import { ApiError, api } from '@/lib/api';
import type { Me } from '@/lib/types';

interface Invitation {
  workspace: string;
  email: string;
  role: string;
}

export default function Invitation() {
  const router = useRouter();
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => setToken(new URLSearchParams(location.search).get('token') ?? ''), []);

  const invitation = useQuery({
    queryKey: ['invitation', token],
    queryFn: () => api<Invitation>('/v1/invitations/preview', { method: 'POST', body: { token } }),
    enabled: Boolean(token),
  });
  const me = useQuery({ queryKey: ['me'], queryFn: () => api<Me>('/v1/me'), retry: false });

  async function accept() {
    setError(null);
    try {
      const result = await api<{ workspaceId: string }>('/v1/invitations/accept', {
        method: 'POST',
        body: { token },
      });
      localStorage.setItem('oxc-workspace', result.workspaceId);
      router.push('/painel');
    } catch (failure) {
      setError(failure);
    }
  }

  // A link that was cut or typed wrong fails the shape check before anything is looked up.
  const malformed = invitation.error instanceof ApiError && invitation.error.status === 422;
  if (token === '' || malformed) {
    return (
      <AuthLayout title="Convite">
        <p>O link do convite está incompleto. Peça um novo a quem convidou você.</p>
      </AuthLayout>
    );
  }
  return (
    <AuthLayout title="Convite">
      <ErrorNotice error={invitation.error ?? error} />
      {invitation.isLoading || me.isLoading ? <Loading rows={2} /> : null}
      {invitation.data ? (
        <>
          <p>
            Você foi convidado para <strong>{invitation.data.workspace}</strong> com a função{' '}
            <strong>{roleLabel[invitation.data.role]}</strong>, no endereço {invitation.data.email}.
          </p>
          {me.data ? (
            <button type="button" className="btn btn-primary" onClick={accept}>
              Aceitar como {me.data.user.email}
            </button>
          ) : (
            <div className="flex flex-col gap-2">
              <Link
                className="btn btn-primary"
                href={`/cadastro?convite=${encodeURIComponent(token ?? '')}&email=${encodeURIComponent(invitation.data.email)}`}
              >
                Criar conta
              </Link>
              <Link className="btn" href={`/entrar?voltar=${encodeURIComponent(`/convite?token=${token}`)}`}>
                Já tenho conta
              </Link>
            </div>
          )}
        </>
      ) : null}
    </AuthLayout>
  );
}
