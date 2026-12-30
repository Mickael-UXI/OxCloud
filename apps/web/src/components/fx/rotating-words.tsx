'use client';

import { AnimatePresence, motion } from 'motion/react';
import { useEffect, useState } from 'react';
import { useStill } from '@/lib/use-still';

const INTERVAL_MS = 2600;
const LETTER_STAGGER_S = 0.035;

/** Cycles through a few phrases, letter by letter. Screen readers get all of them at once. */
export function RotatingWords({ words }: { words: string[] }) {
  const still = useStill();
  const [index, setIndex] = useState(0);

  useEffect(() => {
    if (still) return;
    const timer = setInterval(() => setIndex((current) => (current + 1) % words.length), INTERVAL_MS);
    return () => clearInterval(timer);
  }, [still, words.length]);

  const list = `${words.slice(0, -1).join(', ')} e ${words.at(-1)}`;
  if (still) return <span>{list}</span>;
  const word = words[index]!;
  const longest = words.reduce((a, b) => (b.length > a.length ? b : a));

  return (
    <>
      <span className="sr-only">{list}</span>
      <span aria-hidden className="inline-grid justify-items-start align-baseline">
        <span className="invisible col-start-1 row-start-1">{longest}</span>
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={word}
            className="rotating-word col-start-1 row-start-1 whitespace-pre"
            exit={{ opacity: 0, y: -18, filter: 'blur(10px)', scale: 1.15 }}
            transition={{ duration: 0.28 }}
          >
            {Array.from(word).map((letter, position) => (
              <motion.span
                // biome-ignore lint/suspicious/noArrayIndexKey: letters are identified by position.
                key={position}
                className="inline-block"
                initial={{ opacity: 0, y: 16, filter: 'blur(8px)' }}
                animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                transition={{ delay: position * LETTER_STAGGER_S, duration: 0.25 }}
              >
                {letter === ' ' ? '\u00a0' : letter}
              </motion.span>
            ))}
          </motion.span>
        </AnimatePresence>
      </span>
    </>
  );
}
