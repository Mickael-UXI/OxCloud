import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Closing } from '@/components/landing/closing';
import { Features } from '@/components/landing/features';
import { Flow } from '@/components/landing/flow';
import { Hero } from '@/components/landing/hero';
import { Plans } from '@/components/landing/plans';
import { TiltShot } from '@/components/landing/tilt-shot';
import { PublicHeader } from '@/components/public-header';

export default function Home() {
  // Shown only when real captures of the panel have been generated.
  const screenshot = ['claro', 'escuro'].every((theme) =>
    existsSync(join(process.cwd(), `public/screens/painel-${theme}.webp`)),
  );
  return (
    <>
      <PublicHeader overSky />
      <main>
        <Hero />
        <div className="sheet">
          {screenshot ? (
            <div className="pt-16 md:pt-24">
              <TiltShot />
            </div>
          ) : null}
          <Flow />
          <Features />
          <Plans />
        </div>
      </main>
      <Closing />
    </>
  );
}
