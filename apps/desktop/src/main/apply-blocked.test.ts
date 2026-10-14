// @vitest-environment node
import { expect, it } from 'vitest';
import { applyBlockedReason } from './signed-catalog';

const status = (over: Record<string, unknown>) => ({ source: 'signed-cache', policyFresh: false, freshnessReason: 'policy-expired', ...over }) as Parameters<typeof applyBlockedReason>[0];

it('a verified, current catalog does not block apply', () => {
  expect(applyBlockedReason(status({ policyFresh: true, freshnessReason: 'fresh' }))).toBeNull();
});

it('a clock that is behind the signed policy is blamed on the system clock, not the network', () => {
  const message = applyBlockedReason(status({ freshnessReason: 'clock-behind' }))!;
  expect(message).toMatch(/date or time/i);
  expect(message).toMatch(/clock/i);
  expect(message).not.toMatch(/internet/i);
});

it.each([
  ['an expired policy', status({ freshnessReason: 'policy-expired' })],
  ['an unavailable catalog', status({ source: 'unavailable', freshnessReason: 'unavailable' })],
  ['a read failure', null],
])('%s asks the user to connect and try again', (_name, s) => {
  expect(applyBlockedReason(s)).toMatch(/Connect to the internet/);
});
