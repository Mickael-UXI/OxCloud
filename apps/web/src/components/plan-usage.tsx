import type { Plan } from '@oxcloud/config/plans';
import { formatCpu, formatMemory } from '@/lib/format';

export interface Usage {
  services: number;
  cpuMillis: number;
  memoryMb: number;
  diskMb: number | null;
}

function Meter({
  label,
  used,
  limit,
  format,
  missing,
}: {
  label: string;
  used: number | null;
  limit: number;
  format: (value: number) => string;
  /** Why there is no value, shown when the measurement is unavailable. */
  missing?: string;
}) {
  const ratio = used === null ? 0 : Math.min(1, used / limit);
  const full = used !== null && used >= limit;
  return (
    <div>
      <div className="flex justify-between gap-2 text-sm">
        <span>{label}</span>
        <span className="font-mono">
          {used === null ? 'Indisponível' : format(used)} de {format(limit)}
        </span>
      </div>
      {/* biome-ignore lint/a11y/useSemanticElements: the native meter cannot follow the theme tokens. */}
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={limit}
        aria-valuenow={used ?? 0}
        className="mt-1 h-2 overflow-hidden rounded-full bg-surface-2"
      >
        <div className={`meter-fill ${full ? 'meter-full' : ''}`} style={{ width: `${ratio * 100}%` }} />
      </div>
      {full ? <p className="mt-1 text-[0.8125rem] text-warn">Limite do plano atingido.</p> : null}
      {used === null && missing ? <p className="mt-1 text-[0.8125rem] text-muted">{missing}</p> : null}
    </div>
  );
}

/** What the workspace holds against what its plan allows. */
export function PlanUsage({ plan, usage }: { plan: Plan; usage: Usage }) {
  return (
    <div className="flex flex-col gap-3">
      <Meter label="Serviços" used={usage.services} limit={plan.maxServices} format={String} />
      <Meter label="CPU" used={usage.cpuMillis} limit={plan.cpuMillis} format={formatCpu} />
      <Meter label="Memória" used={usage.memoryMb} limit={plan.memoryMb} format={formatMemory} />
      <Meter
        label="Disco medido"
        used={usage.diskMb}
        limit={plan.diskMb}
        format={formatMemory}
        missing="Sem medição do agente de execução nos últimos minutos."
      />
    </div>
  );
}
