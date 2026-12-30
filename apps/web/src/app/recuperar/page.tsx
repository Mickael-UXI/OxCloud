'use client';

import Link from 'next/link';
import { type FormEvent, useState } from 'react';
import { AuthLayout } from '@/components/auth-layout';
import { ErrorNotice, Field } from '@/components/ui';
import { api } from '@/lib/api';

export default function Recover() {
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<unknown>(null);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    try {
      await api('/v1/auth/request-password-reset', {
        method: 'POST',
        body: { email: form.get('email'), redirectTo: `${location.origin}/redefinir-senha` },
      });
      setSent(true);
    } catch (failure) {
      setError(failure);
    }
  }

  return (
    <AuthLayout title="Recuperar senha" footer={<Link href="/entrar">Voltar para entrar</Link>}>
      <ErrorNotice error={error} />
      {sent ? (
        <p>
          Se houver uma conta com esse e-mail, a mensagem com o link foi registrada. Nesta instalação local,
          abra a <Link href="/caixa-local">caixa de e-mail local</Link>.
        </p>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-4">
          <Field label="E-mail">
            {(props) => (
              <input {...props} className="input" name="email" type="email" autoComplete="email" required />
            )}
          </Field>
          <button type="submit" className="btn btn-primary">
            Enviar link
          </button>
        </form>
      )}
    </AuthLayout>
  );
}
