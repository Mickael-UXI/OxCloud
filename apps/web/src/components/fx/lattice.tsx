/** A small three by three grid: dim while waiting, with an orbiting light while working. */
const ORBIT = [0, 1, 2, 7, -1, 3, 6, 5, 4];

export type LatticeState = 'idle' | 'working';

export function Lattice({ state }: { state: LatticeState }) {
  return (
    <span aria-hidden className={`lattice lattice-${state}`}>
      {ORBIT.map((order, cell) => {
        const lit = state === 'working' && order >= 0;
        return (
          <span
            // biome-ignore lint/suspicious/noArrayIndexKey: the nine cells never move.
            key={cell}
            data-lit={lit || undefined}
            style={lit ? { animationDelay: `${order * 0.11}s` } : undefined}
          />
        );
      })}
    </span>
  );
}
