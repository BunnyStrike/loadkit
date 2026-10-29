import type { RunContext } from '../context';
import type { CheckResult } from '../results';
import { crash } from './crash';
import { feel } from './feel';
import { handoffs } from './handoffs';
import { models } from './models';

export interface Scenario {
  id: string;
  title: string;
  /** How long `run` may take before the runner gives up on it (default 10 minutes). */
  timeoutMs?: number;
  run(ctx: RunContext): Promise<CheckResult[]>;
}

/** Every scenario the suite runs, in spec order. */
export const scenarios: Scenario[] = [handoffs, crash, models, feel];
