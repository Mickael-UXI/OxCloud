import type { ReactNode } from 'react';

const WORD_STAGGER_S = 0.09;

/** Each piece of the headline comes into focus in turn, without waiting for scripts. */
export function Headline({
  label,
  pieces,
  className,
}: {
  label: string;
  pieces: { key: string; node: ReactNode }[];
  className?: string;
}) {
  return (
    <h1 aria-label={label} className={className}>
      {pieces.map((piece, index) => (
        <span key={piece.key} aria-hidden>
          <span className="focus-in" style={{ animationDelay: `${index * WORD_STAGGER_S}s` }}>
            {piece.node}
          </span>{' '}
        </span>
      ))}
    </h1>
  );
}
