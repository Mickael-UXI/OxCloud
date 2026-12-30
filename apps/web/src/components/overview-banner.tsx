'use client';

import { animate } from 'motion/react';
import { type ReactNode, useEffect, useState } from 'react';
import { useStill } from '@/lib/use-still';
import { Sky } from './fx/sky';

const COUNT_DURATION_S = 0.9;

function CountUp({ value }: { value: number }) {
  const still = useStill();
  const [shown, setShown] = useState(0);
  useEffect(() => {
    if (still) {
      setShown(value);
      return;
    }
    const controls = animate(0, value, {
      duration: COUNT_DURATION_S,
      onUpdate: (current) => setShown(Math.round(current)),
    });
    return () => controls.stop();
  }, [value, still]);
  return <>{shown}</>;
}

/** The first thing seen after signing in: how many environments are fine. */
export function OverviewBanner({
  workspace,
  total,
  healthy,
  attention,
  action,
}: {
  workspace: string;
  total: number;
  healthy: number;
  attention: number;
  action: ReactNode;
}) {
  return (
    <Sky>
      <div className="min-w-0">
        <h1 className="page-title focus-in">Visão geral</h1>
        <p className="mt-2 text-muted">{workspace}</p>
        {total > 0 ? (
          <p className="mt-6 flex flex-wrap items-baseline gap-x-3">
            <span className="font-display text-7xl font-semibold leading-none">
              <CountUp value={healthy} />
            </span>
            <span className="text-lg">
              de {total} {total === 1 ? 'ambiente saudável' : 'ambientes saudáveis'}
            </span>
            {attention > 0 ? (
              <span className="w-full pt-2 text-warn">
                {attention} {attention === 1 ? 'pede atenção' : 'pedem atenção'}
              </span>
            ) : null}
          </p>
        ) : null}
      </div>
      {action}
    </Sky>
  );
}
