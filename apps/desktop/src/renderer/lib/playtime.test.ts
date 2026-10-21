import { describe, it, expect } from 'vitest';
import { formatPlaytime } from './playtime';

describe('formatPlaytime', () => {
  it('shows nothing when unknown, zero, negative or not finite', () => {
    for (const v of [undefined, 0, -5, NaN, Infinity]) expect(formatPlaytime(v)).toBeUndefined();
  });
  it('uses minutes under an hour and whole hours after', () => {
    expect(formatPlaytime(45)).toBe('45 min');
    expect(formatPlaytime(59)).toBe('59 min');
    expect(formatPlaytime(60)).toBe('1 h');
    expect(formatPlaytime(2460)).toBe('41 h');
  });
});
