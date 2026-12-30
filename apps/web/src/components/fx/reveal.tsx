'use client';

import { motion } from 'motion/react';
import type { ReactNode } from 'react';
import { useStill } from '@/lib/use-still';

const DURATION_S = 0.6;
const OFFSET_PX = 28;

/** Content settles into place the first time it is scrolled into view. */
export function Reveal({
  children,
  delay = 0,
  className,
}: {
  children: ReactNode;
  delay?: number;
  className?: string;
}) {
  if (useStill()) return <div className={className}>{children}</div>;
  return (
    <motion.div
      className={className}
      initial={{ opacity: 0, y: OFFSET_PX, filter: 'blur(8px)' }}
      whileInView={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
      viewport={{ once: true, amount: 0.2 }}
      transition={{ duration: DURATION_S, delay, ease: [0.16, 1, 0.3, 1] }}
    >
      {children}
    </motion.div>
  );
}
