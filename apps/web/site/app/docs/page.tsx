import type { Metadata } from 'next';
import { DocsContent } from '@/components/docs-content';
import { PublicHeader } from '@/components/public-header';
import { Interest } from '../interest';

export const metadata: Metadata = { title: 'Documentação' };

export default function Docs() {
  return (
    <>
      <PublicHeader overSky plans={false} action={<Interest className="btn" />} />
      {/* The local-mode limits concern whoever installs the platform, not a visitor. */}
      <DocsContent
        note="O painel ainda não está aberto ao público. Esta página descreve como ele funciona."
        omit={['limites']}
      />
    </>
  );
}
