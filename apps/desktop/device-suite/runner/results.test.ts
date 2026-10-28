// @vitest-environment node
import { expect, it } from 'vitest';
import { blocking, classify, type CheckResult, type KnownFailure } from './results';

const known: KnownFailure[] = [{ check: 'a.known', reason: 'bug', ticket: 'LOAD-1' }];
const result = (id: string, status: CheckResult['status']): CheckResult => ({
  id,
  scenario: 's',
  status,
  detail: '',
});

it('classify: pass, flaky, fail, known-fail and fixed', () => {
  expect(classify(true, null, known, 'a.new')).toBe('pass');
  expect(classify(false, true, known, 'a.new')).toBe('flaky');
  expect(classify(false, false, known, 'a.new')).toBe('fail');
  expect(classify(false, false, known, 'a.known')).toBe('known-fail');
  expect(classify(true, null, known, 'a.known')).toBe('fixed');
});

it('classify: a failure that was never rerun is still a failure', () => {
  expect(classify(false, null, known, 'a.new')).toBe('fail');
  expect(classify(false, null, known, 'a.known')).toBe('known-fail');
});

it('blocking: every fail blocks', () => {
  expect(blocking([result('a', 'fail'), result('b', 'pass')], [])).toEqual(['a']);
});

it('blocking: flaky twice in a row blocks', () => {
  const now = [result('a', 'flaky'), result('b', 'flaky')];
  expect(blocking(now, ['a'])).toEqual(['a']);
  expect(blocking(now, [])).toEqual([]);
});

it("blocking: a listed check that passes is fixed and doesn't block", () => {
  const status = classify(true, null, known, 'a.known');
  expect(blocking([result('a.known', status), result('k', 'known-fail'), result('s', 'skipped')], [])).toEqual([]);
});
