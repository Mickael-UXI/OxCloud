'use client';

import { LIMITS } from '@oxcloud/config/limits';
import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useEffect, useState } from 'react';
import { AuthLayout } from '@/components/auth-layout';
import { ErrorNotice, Field, Loading } from '@/components/ui';
import { api } from '@/lib/api';

export default function SignUp() {
  const router = useRouter();
  const [invitation, setInvitation] = useState<string | null>(null);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const setup = useQuery({
    queryKey: ['setup'],
    queryFn: () => api<{ needsFirstAccount: boolean; signupOpen: boolean }>('/v1/setup'),
  });

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    setInvitation(params.get('convite'));
    setEmail(params.get('email') ?? '');
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const code = String(form.get('code') ?? '').trim();
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/sign-up/email', {
        method: 'POST',
        headers: {
          ...(code ? { 'x-setup-token': code } : {}),
          ...(invitation ? { 'x-invitation-token': invitation } : {}),
        },
        body: { name: form.get('name'), email: form.get('email'), password: form.get('password') },
      });
      router.push(invitation ? `/convite?token=${encodeURIComponent(invitation)}` : '/painel');
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  if (setup.isLoading) {
    return (
      <AuthLayout title="Criar conta">
        <Loading />
      </AuthLayout>
    );
  }
  const first = setup.data?.needsFirstAccount;
  const allowed = first || invitation || setup.data?.signupOpen;

  return (
    <AuthLayout
      title={first ? 'Criar a primeira conta' : 'Criar conta'}
      footer={<Link href="/entrar">Já tenho conta</Link>}
    >
      <ErrorNotice error={setup.error ?? error} />
      {!allowed ? (
        <p>O cadastro público está desativado. Peça um convite a quem administra o workspace.</p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          {first && !setup.data?.signupOpen ? (
            <Field label="Código de configuração" hint="Variável OXCLOUD_SETUP_TOKEN do arquivo .env.">
              {(props) => (
                <input {...props} className="input font-mono" name="code" autoComplete="off" required />
              )}
            </Field>
          ) : null}
          <Field label="Nome">
            {(props) => (
              <input {...props} className="input" name="name" autoComplete="name" required maxLength={80} />
            )}
          </Field>
          <Field label="E-mail">
            {(props) => (
              <input
                {...props}
                className="input"
                name="email"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(event) => setEmail(event.target.value)}
              />
            )}
          </Field>
          <Field label="Senha" hint={`Pelo menos ${LIMITS.auth.minPasswordLength} caracteres.`}>
            {(props) => (
              <input
                {...props}
                className="input"
                name="password"
                type="password"
                autoComplete="new-password"
                minLength={LIMITS.auth.minPasswordLength}
                required
              />
            )}
          </Field>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? 'Criando…' : 'Criar conta'}
          </button>
        </form>
      )}
    </AuthLayout>
  );
}
