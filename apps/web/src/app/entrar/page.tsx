'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { type FormEvent, useState } from 'react';
import { AuthLayout } from '@/components/auth-layout';
import { ErrorNotice, Field } from '@/components/ui';
import { API_URL, api } from '@/lib/api';

interface Setup {
  needsFirstAccount: boolean;
  signupOpen: boolean;
  githubLogin: boolean;
  localMailbox: boolean;
}

export default function SignIn() {
  const router = useRouter();
  const setup = useQuery({ queryKey: ['setup'], queryFn: () => api<Setup>('/v1/setup') });
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  /** Only paths inside the panel are accepted as a destination. */
  const destination = () => {
    const target = new URLSearchParams(location.search).get('voltar');
    return target && /^\/(?!\/)[\w\-/?=&]*$/.test(target) ? target : '/painel';
  };

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setBusy(true);
    setError(null);
    try {
      await api('/v1/auth/sign-in/email', {
        method: 'POST',
        body: { email: form.get('email'), password: form.get('password') },
      });
      router.push(destination());
    } catch (failure) {
      setError(failure);
      setBusy(false);
    }
  }

  async function withGitHub() {
    try {
      const result = await api<{ url: string }>('/v1/auth/sign-in/social', {
        method: 'POST',
        body: { provider: 'github', callbackURL: `${location.origin}/painel` },
      });
      location.assign(result.url);
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <AuthLayout
      title="Entrar"
      footer={
        setup.data?.needsFirstAccount ? (
          <Link href="/cadastro">Criar a primeira conta desta instalação</Link>
        ) : setup.data?.signupOpen ? (
          <Link href="/cadastro">Criar conta</Link>
        ) : (
          'O cadastro é por convite de quem administra o workspace.'
        )
      }
    >
      {setup.isError ? <ErrorNotice error={setup.error} onRetry={() => setup.refetch()} /> : null}
      <ErrorNotice error={error} />
      <form onSubmit={submit} className="flex flex-col gap-4" data-api={API_URL}>
        <Field label="E-mail">
          {(props) => (
            <input {...props} className="input" name="email" type="email" autoComplete="email" required />
          )}
        </Field>
        <Field label="Senha">
          {(props) => (
            <input
              {...props}
              className="input"
              name="password"
              type="password"
              autoComplete="current-password"
              required
            />
          )}
        </Field>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {busy ? 'Entrando…' : 'Entrar'}
        </button>
      </form>
      {setup.data?.githubLogin ? (
        <button type="button" className="btn" onClick={withGitHub}>
          Entrar com GitHub
        </button>
      ) : null}
      <Link href="/recuperar" className="text-sm">
        Esqueci minha senha
      </Link>
    </AuthLayout>
  );
}
