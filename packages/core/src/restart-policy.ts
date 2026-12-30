import { LIMITS } from '@oxcloud/config';

export interface RestartState {
  failures: number;
  windowStartedAt: Date | null;
}

export type RestartDecision =
  | { kind: 'retry'; attempt: number; delayMs: number; state: RestartState }
  | { kind: 'crash_loop'; state: RestartState };

/** Decides what to do after one more failure. Time and randomness are injected for tests. */
export function registerFailure(state: RestartState, now: Date, random = Math.random): RestartDecision {
  const { delaysSec, jitterRatio, maxAttempts, windowMs } = LIMITS.recovery;
  const expired = !state.windowStartedAt || now.getTime() - state.windowStartedAt.getTime() > windowMs;
  const next: RestartState = {
    failures: expired ? 1 : state.failures + 1,
    windowStartedAt: expired ? now : state.windowStartedAt,
  };
  if (next.failures > maxAttempts) return { kind: 'crash_loop', state: next };
  const base = delaysSec[Math.min(next.failures, delaysSec.length) - 1]! * 1000;
  const jitter = 1 + (random() * 2 - 1) * jitterRatio;
  return { kind: 'retry', attempt: next.failures, delayMs: Math.round(base * jitter), state: next };
}

/** The counter is forgotten only after the instance proves it can stay up. */
export function shouldResetFailures(healthySince: Date, now: Date): boolean {
  return now.getTime() - healthySince.getTime() >= LIMITS.recovery.stableMs;
}
