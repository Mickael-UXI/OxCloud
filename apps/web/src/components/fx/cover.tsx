import type { ReactNode } from 'react';

// Fixed positions, so the server and the browser draw the same thing.
const BEAMS = [
  { top: '18%', duration: 2.6, delay: 0.2 },
  { top: '46%', duration: 1.9, delay: 1.1 },
  { top: '74%', duration: 3.1, delay: 0.6 },
  { top: '92%', duration: 2.3, delay: 1.7 },
];
const SPARKS = [
  [6, 22],
  [14, 68],
  [22, 40],
  [29, 84],
  [37, 14],
  [44, 56],
  [52, 30],
  [58, 76],
  [66, 18],
  [72, 62],
  [79, 36],
  [86, 80],
  [92, 26],
  [96, 58],
  [33, 50],
  [63, 44],
] as const;

/** Wraps the words that carry the promise: it speeds up and sparkles under the pointer. */
export function Cover({ children }: { children: ReactNode }) {
  return (
    <span className="cover">
      {BEAMS.map((beam) => (
        <span
          key={beam.top}
          aria-hidden
          className="cover-beam"
          style={{ top: beam.top, animationDuration: `${beam.duration}s`, animationDelay: `${beam.delay}s` }}
        />
      ))}
      {SPARKS.map(([left, top], index) => (
        <span
          key={`${left}-${top}`}
          aria-hidden
          className="cover-spark"
          style={{ left: `${left}%`, top: `${top}%`, animationDelay: `${(index % 7) * 0.09}s` }}
        />
      ))}
      <span className="cover-text">{children}</span>
    </span>
  );
}
