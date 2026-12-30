'use client';

import { useQuery } from '@tanstack/react-query';
import Link from 'next/link';
import { AuthLayout } from '@/components/auth-layout';
import { Empty, ErrorNotice, Loading } from '@/components/ui';
import { api } from '@/lib/api';
import { formatDateTime } from '@/lib/format';

interface Message {
  id: string;
  recipient: string;
  subject: string;
  body: string;
  createdAt: string;
}

export default function LocalMailbox() {
  const mail = useQuery({ queryKey: ['mail'], queryFn: () => api<{ items: Message[] }>('/v1/dev/emails') });
  return (
    <AuthLayout title="Caixa de e-mail local" footer={<Link href="/entrar">Voltar para entrar</Link>}>
      <p className="text-sm text-muted">
        Nesta instalação não há serviço de e-mail. As mensagens ficam guardadas aqui, só no modo local.
      </p>
      <ErrorNotice error={mail.error} onRetry={() => mail.refetch()} />
      {mail.isLoading ? <Loading /> : null}
      {mail.data?.items.length === 0 ? <Empty title="Nenhuma mensagem" /> : null}
      {mail.data?.items.map((message) => (
        <article key={message.id} className="panel p-3 text-sm">
          <h2 className="text-sm">{message.subject}</h2>
          <p className="text-muted">
            Para {message.recipient} em {formatDateTime(message.createdAt)}
          </p>
          <a href={message.body} className="mt-1 block break-all text-accent-text">
            {message.body}
          </a>
        </article>
      ))}
    </AuthLayout>
  );
}
