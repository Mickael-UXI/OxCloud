'use client';

import { BRAND } from '@oxcloud/config/brand';
import { motion, useScroll, useTransform } from 'motion/react';
import Link from 'next/link';
import { type ReactNode, useRef } from 'react';
import { useStill } from '@/lib/use-still';
import { Cover } from '../fx/cover';
import { Headline } from '../fx/headline';
import { NightSky } from '../fx/night-sky';
import { RotatingWords } from '../fx/rotating-words';
import { SceneCanvas } from '../three/scene-canvas';
import { LaunchConsole } from './launch-console';

const words = (text: string) => text.split(' ').map((word) => ({ key: word, node: word }));

const PANEL_ACTIONS = (
  <>
    <Link href="/painel" className="btn-launch">
      Publicar um projeto
    </Link>
    <Link href="/docs" className="btn-ghost">
      Ler a documentação
    </Link>
  </>
);

export function Hero({ actions = PANEL_ACTIONS, note }: { actions?: ReactNode; note?: string }) {
  const root = useRef<HTMLElement>(null);
  const still = useStill();
  const { scrollYProgress } = useScroll({ target: root, offset: ['start start', 'end start'] });
  const clouds = useTransform(scrollYProgress, [0, 1], ['0%', still ? '0%' : '-22%']);
  const sun = useTransform(scrollYProgress, [0, 1], [1, still ? 1 : 1.5]);

  return (
    <section ref={root} id="ceu" className="night relative isolate overflow-hidden pt-28 md:pt-28">
      <NightSky className="-z-20" />
      <motion.div aria-hidden style={{ scale: sun }} className="horizon-glow -z-10" />
      <motion.div aria-hidden style={{ y: clouds }} className="cloud-floor -z-10" />
      <div className="hero-split mx-auto grid max-w-7xl items-center gap-x-6 px-4 md:px-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)]">
        <div className="text-center lg:text-left">
          <Headline
            label={BRAND.tagline}
            className="hero-title mx-auto max-w-4xl lg:mx-0"
            pieces={[
              ...words('Do GitHub'),
              { key: 'cover', node: <Cover>ao ar,</Cover> },
              ...words('com os logs à vista'),
            ]}
          />
          <p className="mx-auto mt-5 text-xl text-white/80 md:text-2xl">
            Publique <RotatingWords words={['seu bot', 'sua API', 'seu site']} />
          </p>
          <p className="mx-auto mt-3 max-w-[52ch] text-white/65 lg:mx-0">
            Veja o que está rodando, se está saudável e o que mudou por último, sem adivinhar.
          </p>
          <div className="mt-7 flex flex-wrap items-center justify-center gap-3 lg:justify-start">
            {actions}
          </div>
          {note ? <p className="mt-4 text-sm text-white/65">{note}</p> : null}
        </div>
        <SceneCanvas controls className="hero-scene" />
      </div>

      <div className="mx-auto max-w-4xl px-4 pb-28 pt-10 md:pb-36">
        <div className="console-enter">
          <LaunchConsole />
        </div>
      </div>
    </section>
  );
}
