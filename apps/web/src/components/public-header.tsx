'use client';

import { motion, useMotionValueEvent, useScroll } from 'motion/react';
import Link from 'next/link';
import { type ReactNode, useState } from 'react';
import { Wordmark } from './brand';
import { SoundToggle } from './sound-toggle';
import { ThemeToggle } from './theme-toggle';

const CONDENSE_AFTER_PX = 40;

/** Spans the page at the top and draws into a floating night pill once the reader scrolls. */
export function PublicHeader({
  overSky = false,
  plans = true,
  action = (
    <Link href="/entrar" className="btn">
      Entrar
    </Link>
  ),
}: {
  overSky?: boolean;
  plans?: boolean;
  action?: ReactNode;
}) {
  const { scrollY, scrollYProgress } = useScroll();
  const [condensed, setCondensed] = useState(false);
  useMotionValueEvent(scrollY, 'change', (value) => setCondensed(value > CONDENSE_AFTER_PX));
  const atSky = overSky && !condensed;
  const night = overSky || condensed;

  return (
    <>
      <SoundToggle className="sound-floating" />
      <header className={`site-header ${condensed ? 'condensed' : ''} ${night ? 'night dark-wordmark' : ''}`}>
        <div className="site-header-bar">
          <Link href="/" className="flex min-h-10 items-center">
            <Wordmark height={26} />
          </Link>
          <nav aria-label="Site" className="flex items-center gap-1">
            {plans ? (
              <Link href="/#planos" className="btn btn-quiet hidden sm:inline-flex">
                Planos
              </Link>
            ) : null}
            <Link href="/docs" className="btn btn-quiet hidden min-[420px]:inline-flex">
              Documentação
            </Link>
            {atSky ? null : <ThemeToggle compact />}
            {action}
          </nav>
          <motion.span aria-hidden className="read-progress" style={{ scaleX: scrollYProgress }} />
        </div>
      </header>
    </>
  );
}
