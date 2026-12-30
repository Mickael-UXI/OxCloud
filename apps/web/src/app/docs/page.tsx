import type { Metadata } from 'next';
import { DocsContent } from '@/components/docs-content';
import { PublicHeader } from '@/components/public-header';

export const metadata: Metadata = { title: 'Documentação' };

export default function Docs() {
  return (
    <>
      <PublicHeader overSky />
      <DocsContent />
    </>
  );
}
