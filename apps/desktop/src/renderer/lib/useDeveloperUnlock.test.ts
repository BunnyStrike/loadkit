import { describe, it, expect, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useDeveloperUnlock } from './useDeveloperUnlock';

function run(gaps: number[]) {
  let t = 10_000;
  const onUnlock = vi.fn();
  const { result } = renderHook(() => useDeveloperUnlock(onUnlock, () => t));
  gaps.forEach((g) => { t += g; result.current.press(); });
  return { onUnlock, result, advance: (g: number) => { t += g; result.current.press(); } };
}

describe('useDeveloperUnlock', () => {
  it('unlocks on the 7th press, each within 2 s', () => {
    expect(run(Array(7).fill(500)).onUnlock).toHaveBeenCalledTimes(1);
  });
  it('6 presses do not unlock', () => {
    expect(run(Array(6).fill(500)).onUnlock).not.toHaveBeenCalled();
  });
  it('a gap of 2001 ms restarts the count', () => {
    const { onUnlock } = run([500, 500, 500, 500, 500, 2001, 500]);
    expect(onUnlock).not.toHaveBeenCalled();
  });
  it('a gap of exactly 2000 ms still counts', () => {
    expect(run(Array(7).fill(2000)).onUnlock).toHaveBeenCalledTimes(1);
  });
  it('resets after unlocking so 7 more are needed', () => {
    const r = run(Array(7).fill(100));
    for (let i = 0; i < 6; i++) r.advance(100);
    expect(r.onUnlock).toHaveBeenCalledTimes(1);
    r.advance(100);
    expect(r.onUnlock).toHaveBeenCalledTimes(2);
  });
});
