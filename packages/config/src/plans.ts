/**
 * Versioned plan catalog. Values are fictitious development parameters; changing
 * any of them requires bumping PLAN_CATALOG_VERSION so subscriptions keep a trace.
 */
export const PLAN_CATALOG_VERSION = 1;
export const BILLING_CURRENCY = 'BRL';

const GIB = 1024;

export const PLAN_IDS = ['free', 'pro', 'team'] as const;
export type PlanId = (typeof PLAN_IDS)[number];

export interface Plan {
  id: PlanId;
  label: string;
  /** Monthly price in the smallest currency unit. */
  priceCents: number;
  maxServices: number;
  cpuMillis: number;
  memoryMb: number;
  diskMb: number;
  logRetentionHours: number;
  metricRetentionHours: number;
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: 'free',
    label: 'Gratuito',
    priceCents: 0,
    maxServices: 1,
    cpuMillis: 250,
    memoryMb: 512,
    diskMb: 1 * GIB,
    logRetentionHours: 24,
    metricRetentionHours: 24,
  },
  pro: {
    id: 'pro',
    label: 'Pro',
    priceCents: 2990,
    maxServices: 5,
    cpuMillis: 2000,
    memoryMb: 4 * GIB,
    diskMb: 10 * GIB,
    logRetentionHours: 24 * 7,
    metricRetentionHours: 24 * 7,
  },
  team: {
    id: 'team',
    label: 'Equipe',
    priceCents: 8990,
    maxServices: 15,
    cpuMillis: 6000,
    memoryMb: 12 * GIB,
    diskMb: 40 * GIB,
    logRetentionHours: 24 * 30,
    metricRetentionHours: 24 * 30,
  },
};

export function planById(id: string): Plan {
  return PLANS[(PLAN_IDS as readonly string[]).includes(id) ? (id as PlanId) : 'free'];
}

/** Days a workspace keeps paid limits after a failed renewal. */
export const PAST_DUE_GRACE_DAYS = 7;
