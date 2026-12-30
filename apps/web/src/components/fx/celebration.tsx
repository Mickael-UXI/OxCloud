'use client';

import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { useStill } from '@/lib/use-still';
import { PaperPlane } from './paper-plane';

const DURATION_S = 2.4;
const PIECES = Array.from({ length: 42 }, (_, index) => {
  const angle = (index / 42) * Math.PI * 2;
  const reach = 140 + ((index * 53) % 220);
  return {
    id: index,
    x: Math.cos(angle) * reach,
    y: Math.sin(angle) * reach * 0.7,
    color: ['#8b4dff', '#c79bff', '#ff9be8', '#4ade80'][index % 4],
    size: 5 + (index % 3) * 3,
  };
});

/**
 * Plays once when a publication goes live while someone is watching it. Opening
 * an old, finished publication stays quiet.
 */
export function Celebration({ subject, status }: { subject: string; status: string | undefined }) {
  const previous = useRef<{ subject: string; status: string } | null>(null);
  const [playing, setPlaying] = useState(false);
  const still = useStill();

  useEffect(() => {
    if (!status) return;
    const before = previous.current;
    previous.current = { subject, status };
    if (before?.subject === subject && before.status !== 'succeeded' && status === 'succeeded') {
      setPlaying(true);
    }
  }, [subject, status]);

  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setPlaying(false), DURATION_S * 1000);
    return () => clearTimeout(timer);
  }, [playing]);

  if (!playing || still) return null;
  return (
    <div aria-hidden className="pointer-events-none fixed inset-0 z-50 overflow-hidden">
      {PIECES.map((piece) => (
        <motion.span
          key={piece.id}
          className="absolute left-1/2 top-1/3 rounded-sm"
          style={{ width: piece.size, height: piece.size, background: piece.color }}
          initial={{ x: 0, y: 0, opacity: 1, rotate: 0 }}
          animate={{ x: piece.x, y: piece.y + 180, opacity: 0, rotate: piece.id * 37 }}
          transition={{ duration: DURATION_S * 0.75, ease: [0.1, 0.7, 0.4, 1] }}
        />
      ))}
      <motion.span
        className="absolute left-0 top-2/3"
        initial={{ x: -220, y: 60, rotate: 6 }}
        animate={{ x: '105vw', y: '-55vh', rotate: -14 }}
        transition={{ duration: DURATION_S, ease: [0.45, 0, 0.75, 0.6] }}
      >
        <PaperPlane size={190} />
      </motion.span>
    </div>
  );
}
