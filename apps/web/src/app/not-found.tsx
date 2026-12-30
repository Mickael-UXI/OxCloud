import type { Metadata } from 'next';
import Link from 'next/link';
import { Lost } from '@/components/lost';

export const metadata: Metadata = { title: 'Página não encontrada' };

export default function NotFound() {
  return (
    <Lost
      code="404"
      title="Este endereço não existe"
      detail="O link pode estar incompleto, ou o que ficava aqui foi removido."
    >
      <Link href="/painel" className="btn-launch">
        Ir para o painel
      </Link>
      <Link href="/" className="btn-ghost">
        Voltar ao início
      </Link>
    </Lost>
  );
}
