'use client';

import Link from 'next/link';
import { Lost } from '@/components/lost';

export default function UnexpectedError({ reset }: { error: Error; reset: () => void }) {
  return (
    <Lost
      title="Algo deu errado nesta tela"
      detail="Seus serviços continuam como estavam. Tente carregar a tela de novo."
    >
      <button type="button" className="btn-launch" onClick={reset}>
        Tentar de novo
      </button>
      <Link href="/" className="btn-ghost">
        Voltar ao início
      </Link>
    </Lost>
  );
}
