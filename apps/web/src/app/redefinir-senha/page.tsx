'use client';

import { LIMITS } from '@oxcloud/config/limits';
import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { AuthLayout } from '@/components/auth-layout';
import { ErrorNotice, Field } from '@/components/ui';
import { api } from '@/lib/api';

export default function ResetPassword() {
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    try {
      await api('/v1/auth/reset-password', {
        method: 'POST',
        body: { token: new URLSearchParams(location.search).get('token'), newPassword: form.get('password') },
      });
      setDone(true);
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <AuthLayout title="Definir nova senha" footer={<Link href="/entrar">Ir para entrar</Link>}>
      <ErrorNotice error={error} />
      {done ? (
        <p>Senha alterada. As outras sessões desta conta foram encerradas.</p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label="Nova senha" hint={`Pelo menos ${LIMITS.auth.minPasswordLength} caracteres.`}>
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
          <button type="submit" className="btn btn-primary">
            Salvar senha
          </button>
        </form>
      )}
    </AuthLayout>
  );
}
