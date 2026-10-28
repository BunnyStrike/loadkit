import type { RunContext } from '../context';
import type { CheckResult } from '../results';

export interface Scenario {
  id: string;
  title: string;
  run(ctx: RunContext): Promise<CheckResult[]>;
}

/** Every scenario the suite runs, in order. Later tasks add theirs here. */
export const scenarios: Scenario[] = [];
