import { useId } from 'react';

/** The folded paper plane of the brand, drawn as three facets. */
export function PaperPlane({ size = 64, className = '' }: { size?: number; className?: string }) {
  const id = useId();
  return (
    <svg
      aria-hidden="true"
      width={size}
      height={size * 0.62}
      viewBox="0 0 200 124"
      className={className}
      fill="none"
    >
      <defs>
        <linearGradient id={`${id}-wing`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#d9c8ff" />
          <stop offset="1" stopColor="#8b4dff" />
        </linearGradient>
        <linearGradient id={`${id}-keel`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#7c3bff" />
          <stop offset="1" stopColor="#3f10c9" />
        </linearGradient>
      </defs>
      <path d="M196 4 4 46l62 20Z" fill={`url(#${id}-wing)`} stroke="#efe7ff" strokeWidth="1.5" />
      <path d="M196 4 66 66l10 52 30-38Z" fill={`url(#${id}-keel)`} />
      <path d="M196 4 106 80l52 22Z" fill={`url(#${id}-wing)`} stroke="#efe7ff" strokeWidth="1.5" />
    </svg>
  );
}
