import { Check, X } from 'lucide-react';
import { formatDuration } from '@/lib/format';
import type { DeploymentDetail } from '@/lib/types';
import { Lattice } from './fx/lattice';
import { StatusBadge, stepLabel } from './status';

const STAGGER_S = 0.08;

/** The publication as a line that fills up: each step lights its own stretch. */
export function Pipeline({ steps }: { steps: DeploymentDetail['steps'] }) {
  return (
    <ol aria-live="polite" className="pipeline">
      {steps.map((step, index) => (
        <li
          key={step.name}
          className={`pipeline-step is-${step.status}`}
          style={{ animationDelay: `${index * STAGGER_S}s` }}
        >
          <span aria-hidden className="pipeline-node">
            {step.status === 'succeeded' ? <Check size={14} className="pop-in" /> : null}
            {step.status === 'failed' ? <X size={14} className="pop-in" /> : null}
            {step.status === 'running' ? <Lattice state="working" /> : null}
          </span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3">
            <span className="w-44 font-medium">{stepLabel[step.name] ?? step.name}</span>
            <StatusBadge state={step.status} label={step.status === 'succeeded' ? 'Concluída' : undefined} />
            <span className="ml-auto font-mono text-[0.8125rem]">{formatDuration(step.durationMs)}</span>
            {step.reason ? (
              <p className="w-full break-words text-[0.8125rem] text-muted">{step.reason}</p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
