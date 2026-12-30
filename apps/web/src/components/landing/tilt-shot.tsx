'use client';

import { motion, useScroll, useTransform } from 'motion/react';
import { useRef } from 'react';
import { useStill } from '@/lib/use-still';

/** A capture of the running panel that stands up as the page scrolls to it. */
export function TiltShot() {
  const root = useRef<HTMLDivElement>(null);
  const still = useStill();
  const { scrollYProgress } = useScroll({ target: root, offset: ['start end', 'center center'] });
  const rotate = useTransform(scrollYProgress, [0, 1], [still ? 0 : 24, 0]);
  const scale = useTransform(scrollYProgress, [0, 1], [still ? 1 : 0.88, 1]);
  const alt = 'Tela de um serviço no painel, com a versão no ar, a saúde e o histórico de publicações';

  return (
    <div ref={root} className="mx-auto max-w-6xl px-4 md:px-8" style={{ perspective: '1400px' }}>
      <motion.div style={{ rotateX: rotate, scale, transformOrigin: 'center top' }} className="shot-frame">
        {/* biome-ignore lint/performance/noImgElement: capture of the running panel */}
        <img src="/screens/painel-claro.webp" alt={alt} className="dark-hidden block w-full" />
        {/* biome-ignore lint/performance/noImgElement: capture of the running panel */}
        <img src="/screens/painel-escuro.webp" alt={alt} className="dark-only hidden w-full" />
      </motion.div>
    </div>
  );
}
