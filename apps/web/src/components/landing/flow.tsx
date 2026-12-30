'use client';

import { motion, useScroll, useTransform } from 'motion/react';
import { useRef } from 'react';
import { useStill } from '@/lib/use-still';
import { PaperPlane } from '../fx/paper-plane';
import { Reveal } from '../fx/reveal';
import { Tilt } from '../fx/tilt';

const steps = [
  {
    title: 'Escolha a origem',
    text: 'Um repositório do GitHub, inclusive uma pasta dentro de um monorepo, ou um dos exemplos prontos.',
  },
  {
    title: 'Publique',
    text: 'A imagem é construída, o contêiner sobe e só assume o endereço depois de passar na verificação de saúde.',
  },
  {
    title: 'Acompanhe',
    text: 'Logs ao vivo, métricas e a versão no ar. Se algo falhar, a anterior continua respondendo.',
  },
];

/** Three ordered steps with a flight path that draws itself while scrolling. */
export function Flow() {
  const root = useRef<HTMLDivElement>(null);
  const still = useStill();
  const { scrollYProgress } = useScroll({ target: root, offset: ['start 85%', 'center 45%'] });
  const width = useTransform(scrollYProgress, [0, 1], [still ? '100%' : '0%', '100%']);

  return (
    <section className="mx-auto max-w-6xl px-4 pb-10 pt-20 md:px-8 md:pb-14 md:pt-28">
      <Reveal>
        <h2 className="section-title">Do repositório à URL em três passos</h2>
      </Reveal>
      <div ref={root} className="relative mt-14">
        <div aria-hidden className="relative mb-8 hidden h-px bg-border md:block">
          <motion.div style={{ width }} className="absolute inset-y-[-1px] left-0 h-[3px] flight-line" />
          <motion.span style={{ left: width }} className="absolute -top-6 -ml-10">
            <PaperPlane size={72} />
          </motion.span>
        </div>
        <ol className="grid gap-5 md:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.title}>
              <Reveal delay={index * 0.15} className="h-full">
                <Tilt className="step-card">
                  <span className="step-number">{index + 1}</span>
                  <h3 className="mt-4 text-xl">{step.title}</h3>
                  <p className="mt-2 text-muted">{step.text}</p>
                </Tilt>
              </Reveal>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}
