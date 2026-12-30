const HEARTBEAT = 'M0 34h40l8-4 8 4h16l8-24 10 44 9-20h34l8-6 10 6h18l7-18 9 30 8-12h47';
const FLAT = 'M0 34h240';

/** A heartbeat while the service answers; a flat line when it does not. */
export function PulseLine({ beating = true, color = 'var(--ok)' }: { beating?: boolean; color?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 240 60" className="h-14 w-full" fill="none">
      <path
        d={beating ? HEARTBEAT : FLAT}
        stroke={color}
        strokeOpacity="0.28"
        strokeWidth="2"
        strokeDasharray={beating ? undefined : '4 6'}
      />
      {beating ? (
        <path
          className="pulse-line"
          d={HEARTBEAT}
          stroke={color}
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : null}
    </svg>
  );
}
