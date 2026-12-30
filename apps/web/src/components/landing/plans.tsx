import { BILLING_CURRENCY, PLAN_IDS, PLANS } from '@oxcloud/config/plans';
import { Check } from 'lucide-react';
import Link from 'next/link';
import { formatCpu, formatMemory, formatMoney } from '@/lib/format';
import { GlowCard } from '../fx/glow-card';
import { Reveal } from '../fx/reveal';
import { Tilt } from '../fx/tilt';

const FEATURED = 'pro';

export function Plans() {
  return (
    <section id="planos" className="mx-auto max-w-6xl scroll-mt-24 px-4 py-20 md:px-8">
      <Reveal>
        <h2 className="section-title">Planos</h2>
        <p className="mt-3 text-muted">Valores de desenvolvimento desta instalação, em reais, por mês.</p>
      </Reveal>
      <ul className="mt-12 grid gap-5 md:grid-cols-3">
        {PLAN_IDS.map((id, index) => {
          const plan = PLANS[id];
          const retention = plan.logRetentionHours <= 24 ? '24 horas' : `${plan.logRetentionHours / 24} dias`;
          return (
            <li key={id}>
              <Reveal delay={index * 0.12} className="h-full">
                <Tilt className="h-full">
                  <GlowCard className={`flex h-full flex-col gap-5 p-6 ${id === FEATURED ? 'featured' : ''}`}>
                    <div>
                      <h3 className="text-xl">{plan.label}</h3>
                      <p className="mt-3 font-display text-4xl font-semibold">
                        {formatMoney(plan.priceCents, BILLING_CURRENCY)}
                      </p>
                      <p className="text-muted">por mês</p>
                    </div>
                    <ul className="flex flex-col gap-2 border-t border-border pt-4">
                      {[
                        `${plan.maxServices} ${plan.maxServices === 1 ? 'serviço ativo' : 'serviços ativos'}`,
                        `${formatCpu(plan.cpuMillis)} somada`,
                        `${formatMemory(plan.memoryMb)} de memória`,
                        `${formatMemory(plan.diskMb)} de disco`,
                        `Logs guardados por ${retention}`,
                      ].map((item) => (
                        <li key={item} className="flex items-start gap-2">
                          <Check size={16} aria-hidden className="mt-1 shrink-0 text-accent-text" />
                          {item}
                        </li>
                      ))}
                    </ul>
                    <Link
                      href="/cadastro"
                      className={`btn mt-auto min-h-11 ${id === FEATURED ? 'btn-primary' : ''}`}
                    >
                      Começar no {plan.label}
                    </Link>
                  </GlowCard>
                </Tilt>
              </Reveal>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
