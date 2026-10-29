import type { RunContext } from '../context';
import type { CheckResult } from '../results';
import { handoffs } from './handoffs';

export interface Scenario {
  id: string;
  title: string;
  /** How long `run` may take before the runner gives up on it (default 10 minutes). */
  timeoutMs?: number;
  run(ctx: RunContext): Promise<CheckResult[]>;
}

/** Every scenario the suite runs, in order. Later tasks add theirs here. */
export const scenarios: Scenario[] = [handoffs];
