import Link from 'next/link';
import { Closing } from '@/components/landing/closing';
import { Features } from '@/components/landing/features';
import { Flow } from '@/components/landing/flow';
import { Hero } from '@/components/landing/hero';
import { TiltShot } from '@/components/landing/tilt-shot';
import { PublicHeader } from '@/components/public-header';
import { Interest } from './interest';

const DOCS = (
  <Link href="/docs" className="btn-ghost">
    Ler a documentação
  </Link>
);

export default function Home() {
  return (
    <>
      <PublicHeader overSky plans={false} action={<Interest className="btn" />} />
      <main>
        <Hero
          note="Em desenvolvimento, ainda sem cadastro aberto."
          actions={
            <>
              <Interest className="btn-launch" />
              {DOCS}
            </>
          }
        />
        <div className="sheet">
          <div className="pt-16 md:pt-24">
            <TiltShot />
          </div>
          <Flow />
          <Features />
        </div>
      </main>
      <Closing
        title="Quer usar a OxCloud?"
        text="A plataforma ainda não está aberta. Conte o que você quer publicar: um bot, uma API ou um site."
        actions={
          <>
            <Interest className="btn-launch" />
            {DOCS}
          </>
        }
        footer={<Link href="/docs">Documentação</Link>}
      />
    </>
  );
}
