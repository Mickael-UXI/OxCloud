import { effectivePlan, slugify } from '@oxcloud/core';
import { describe, expect, it } from 'vitest';

const now = new Date('2026-03-10T00:00:00Z');
const later = new Date('2026-03-12T00:00:00Z');
const earlier = new Date('2026-03-08T00:00:00Z');

describe('effective plan', () => {
  it('falls back to the free plan without an active subscription', () => {
    expect(effectivePlan(undefined, now).id).toBe('free');
    for (const status of ['pending', 'canceled']) {
      expect(effectivePlan({ planId: 'pro', status, graceUntil: null }, now).id).toBe('free');
    }
  });

  it('keeps paid limits during the grace period only', () => {
    expect(effectivePlan({ planId: 'pro', status: 'past_due', graceUntil: later }, now).id).toBe('pro');
    expect(effectivePlan({ planId: 'pro', status: 'past_due', graceUntil: earlier }, now).id).toBe('free');
    expect(effectivePlan({ planId: 'team', status: 'active', graceUntil: null }, now).id).toBe('team');
  });
});

describe('address names', () => {
  it('turns a name into a safe host label', () => {
    expect(slugify('API de Placar')).toBe('api-de-placar');
    expect(slugify('  Ação!! 2  ')).toMatch(/^acao-2$/);
  });
});
