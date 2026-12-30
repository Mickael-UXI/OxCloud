import { LIMITS } from '@oxcloud/config';
import { type RestartState, registerFailure, shouldResetFailures } from '@oxcloud/core';
import { describe, expect, it } from 'vitest';

const at = (seconds: number) => new Date(Date.UTC(2026, 0, 1, 12, 0, seconds));
const noJitter = () => 0.5;
const clean: RestartState = { failures: 0, windowStartedAt: null };

describe('restart policy', () => {
  it('waits 2, 5, 15, 30 and 60 seconds, then gives up', () => {
    let state = clean;
    const delays: number[] = [];
    for (let attempt = 0; attempt < LIMITS.recovery.maxAttempts; attempt += 1) {
      const decision = registerFailure(state, at(attempt * 10), noJitter);
      expect(decision.kind).toBe('retry');
      if (decision.kind === 'retry') delays.push(decision.delayMs);
      state = decision.state;
    }
    expect(delays).toEqual([2_000, 5_000, 15_000, 30_000, 60_000]);
    expect(registerFailure(state, at(120), noJitter).kind).toBe('crash_loop');
  });

  it('keeps jitter inside the configured ratio', () => {
    const low = registerFailure(clean, at(0), () => 0);
    const high = registerFailure(clean, at(0), () => 1);
    expect(low.kind === 'retry' && low.delayMs).toBe(2_000 * (1 - LIMITS.recovery.jitterRatio));
    expect(high.kind === 'retry' && high.delayMs).toBe(2_000 * (1 + LIMITS.recovery.jitterRatio));
  });

  it('starts counting again once the failure window has passed', () => {
    const later = new Date(at(0).getTime() + LIMITS.recovery.windowMs + 1);
    const decision = registerFailure({ failures: 5, windowStartedAt: at(0) }, later, noJitter);
    expect(decision.kind).toBe('retry');
    expect(decision.state.failures).toBe(1);
  });

  it('forgets failures only after a stable period', () => {
    const since = at(0);
    expect(shouldResetFailures(since, new Date(since.getTime() + LIMITS.recovery.stableMs - 1))).toBe(false);
    expect(shouldResetFailures(since, new Date(since.getTime() + LIMITS.recovery.stableMs))).toBe(true);
  });
});
